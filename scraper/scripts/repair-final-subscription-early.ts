/**
 * Row E-final-subscription-early: every closed IPO (400 days) whose newest stored subscription was read before
 * bidding closed. Asks the exchange again, else takes Chittorgarh's report 21, and writes one whole new reading.
 * The rule is `decideEarlyReadingRepair` (src/services/final-subscription-repair.ts).
 *
 * DRY-RUN by default: lists the old and the new figures per IPO. `--apply` needs `--expect-db <name>`;
 * production also needs `--allow-prod`.
 *   npx tsx scripts/repair-final-subscription-early.ts
 *   npx tsx scripts/repair-final-subscription-early.ts --apply --expect-db ipodhan_staging
 * Exit codes: 0 done or dry run complete; 1 a write failed or rows remain; 2 usage or guard refusal.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { sql } from 'drizzle-orm';
import { db, getRedisClient, configureUtcTimestampParsing, SubscriptionRepository, FieldSourcesRepository, createFieldProtectionService } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { SUBSCRIPTION_CONFIRMED_METHOD } from '@ipodhan/shared/utils/subscription-finality';
import { buildFinalSubscriptionPassDeps, isSubscriptionWriteProtected, istDayMinus, type FinalPassCandidate } from '../src/scheduler/final-subscription-pass.js';
import { decideEarlyReadingRepair, isReadBeforeClose, parseReport21Row, type CgSubscription, type RepairDecision } from '../src/services/final-subscription-repair.js';
import { createSubscriptionSnapshot } from '../src/services/data-persister.js';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { fetchConsolidatedSubscription } from '../src/scrapers/nse-api-client.js';
import { fetchBSESubscription } from '../src/scrapers/bse-api-scraper.js';
import { validateSubscriptionData, type ScrapedSubscription } from '../src/utils/validators.js';
import { guardCacheInvalidation, openRepairDb, readExpectDbFlag } from './lib/repair-tool.js';
import { chittorgarhPageIdOf } from './lib/issue-size-report82-catch-up.js';

const TOOL = 'repair-final-subscription-early';
const CHITTORGARH_REPLACEMENT_METHOD = 'final-subscription-chittorgarh';
const LOOKBACK_DAYS = 400;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Report 21 for the given years, every page, both categories. An empty answer refuses the run. */
async function fetchReport21(years: Set<number>): Promise<CgSubscription[]> {
  const out = new Map<string, CgSubscription>();
  for (const year of years) {
    for (const category of ['mainboard', 'sme']) {
      const range = `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
      const before = out.size;
      for (let page = 1; page <= 100; page++) {
        const res = await fetch(`https://webnodejs.chittorgarh.com/cloud/report/data-read/21/${page}/10/${year}/${range}/0/${category}/0?search=&v=15-11`, {
          headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.chittorgarh.com/' },
          signal: AbortSignal.timeout(40_000),
        });
        if (!res.ok) throw new Error(`report 21 ${year} ${category} page ${page}: HTTP ${res.status}`);
        const body = (await res.json()) as { reportTableData?: Array<Record<string, unknown>> };
        let added = 0;
        for (const row of body.reportTableData ?? []) {
          const parsed = parseReport21Row(row);
          if (parsed && !out.has(parsed.pageId)) {
            out.set(parsed.pageId, parsed);
            added++;
          }
        }
        if (added === 0) break;
        await sleep(400);
      }
      if (out.size === before) throw new Error(`report 21 ${year} ${category} returned no rows; refusing a partial list`);
    }
  }
  return [...out.values()];
}

const figures = (r: object | null | undefined) => {
  const v = (r ?? {}) as Record<string, unknown>;
  return ([['total', 'totalSubscription'], ['qib', 'qibSubscription'], ['nii', 'niiSubscription'], ['sNII', 'sNIISubscription'], ['bNII', 'bNIISubscription'], ['retail', 'retailSubscription'], ['emp', 'employeeSubscription']] as const)
    .map(([label, key]) => `${label}=${v[key] === null || v[key] === undefined ? '-' : Number(v[key])}`)
    .join(' ');
};

async function main(): Promise<number> {
  const apply = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${TOOL} ${apply ? 'APPLY' : 'DRY-RUN'}`);
  if (apply && !expectDb) {
    console.error(`${TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 2;
  }
  const { dbName } = await openRepairDb(db, { apply, allowProd: process.argv.includes('--allow-prod'), toolName: TOOL, expectDb });
  const redis = getRedisClient();
  const subscriptionRepository = new SubscriptionRepository(db, redis);
  const fieldSources = new FieldSourcesRepository(db, redis);
  const protection = createFieldProtectionService(db, redis);

  const now = new Date();
  const from = istDayMinus(now, LOOKBACK_DAYS);
  const to = istDayMinus(now, 1);
  const ipos = (
    await db.execute(sql`
      select id::text as id, slug, company_name as "companyName", segment::text as segment,
             close_date::text as "closeDate", verifier_url as "verifierUrl", listing_exchanges as "listingExchanges"
        from ${schema.ipos}
       where offering_type::text = 'IPO' and hidden_at is null and status::text in ('OPEN','CLOSED','LISTED')
         and close_date between ${from}::date and ${to}::date
       order by close_date`)
  ).rows as Array<{ id: string; slug: string; companyName: string; segment: string; closeDate: string; verifierUrl: string | null; listingExchanges: string[] | null }>;
  // The pass's own candidate builder says which exchange and number can be asked.
  const askable = new Map<string, FinalPassCandidate>(
    (await buildFinalSubscriptionPassDeps({ db: db as never, redis: {} as never } as never).loadCandidates(from, istDayIso(now))).map((c) => [c.id, c])
  );

  const early: Array<{ ipo: (typeof ipos)[number]; total: number; at: Date; stored: object }> = [];
  for (const ipo of ipos) {
    const oneBook = askable.get(ipo.id)?.unproven ?? ipo.segment === 'SME';
    const latest = await subscriptionRepository.findLatest(ipo.id, oneBook ? { scope: 'ALL' } : undefined);
    const total = latest?.totalSubscription == null ? NaN : Number(latest.totalSubscription);
    if (!latest || !Number.isFinite(total)) continue;
    const at = new Date(latest.timestamp);
    if (isReadBeforeClose({ closeDate: ipo.closeDate, total, at })) early.push({ ipo, total, at, stored: latest });
  }
  console.log(`db=${dbName} closed IPOs in ${LOOKBACK_DAYS} days=${ipos.length} read before close=${early.length}`);
  if (early.length === 0) return 0;

  const report = await fetchReport21(new Set(early.map((e) => Number(e.ipo.closeDate.slice(0, 4)))));
  const byPage = new Map(report.map((r) => [r.pageId, r]));
  const cgFor = (ipo: (typeof ipos)[number]): CgSubscription | null => {
    const pageId = chittorgarhPageIdOf(ipo.verifierUrl ?? null);
    if (pageId) return byPage.get(pageId) ?? null;
    // No stored page link: the same name words and the same close date, and only one such page.
    const name = normalizeCompanyNameForMatching(ipo.companyName);
    const same = report.filter((r) => r.closeDate === ipo.closeDate && normalizeCompanyNameForMatching(r.url.split('/ipo/')[1].split('/')[0].replace(/-ipo$/, '').replace(/-/g, ' ')) === name);
    return same.length === 1 ? same[0] : null;
  };

  const plan: Array<{ ipo: (typeof ipos)[number]; candidate: FinalPassCandidate | undefined; decision: RepairDecision }> = [];
  const counts: Record<string, number> = {};
  for (const e of early) {
    const candidate = askable.get(e.ipo.id);
    let exchange: ScrapedSubscription | null = null;
    let exchangeError = '';
    if (candidate) {
      try {
        exchange = candidate.bseIpoNo
          ? await fetchBSESubscription(candidate.bseIpoNo, candidate.companyName)
          : await fetchConsolidatedSubscription(candidate.symbol, candidate.companyName);
      } catch (err) {
        const cause = (err as { cause?: { message?: string } }).cause;
        exchangeError = ` exchange read failed: ${err instanceof Error ? err.message : String(err)} ${cause?.message ?? ''}`;
      }
      await sleep(1000);
    }
    const decision = decideEarlyReadingRepair({ closeDate: e.ipo.closeDate, total: e.total, at: e.at }, exchange, cgFor(e.ipo));
    plan.push({ ipo: e.ipo, candidate, decision });
    counts[decision.action] = (counts[decision.action] ?? 0) + 1;
    console.log(`${e.ipo.slug} [${e.ipo.segment}] closed ${e.ipo.closeDate}`);
    console.log(`  old (read ${e.at.toISOString()}): ${figures(e.stored)}`);
    console.log(
      decision.action === 'KEEP'
        ? `  kept: ${decision.note}${exchangeError}`
        : `  new (${decision.action}, as on ${decision.reading.timestamp}${decision.action === 'CHITTORGARH' ? `, ${decision.url}` : ''}): ${figures(decision.reading)} | ${decision.note}${exchangeError}${decision.action === 'CHITTORGARH' && e.ipo.segment === 'SME' ? ' | leaves out the market maker' : ''}`
    );
  }
  console.log(`plan=${JSON.stringify(counts)}`);
  if (!apply) return 0;

  const guard = guardCacheInvalidation({ dbName, toolName: TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'subscription:*'] });
  if (guard.blocked) return 2;
  const done: Record<string, number> = {};
  let failed = 0;
  for (const { ipo, candidate, decision } of plan) {
    if (decision.action === 'KEEP') continue;
    try {
      if (await isSubscriptionWriteProtected(protection, ipo.id)) {
        done.PROTECTED = (done.PROTECTED ?? 0) + 1;
        continue;
      }
      const fromCg = decision.action === 'CHITTORGARH';
      const validated = validateSubscriptionData({ ...decision.reading, ipoCompanyName: ipo.companyName });
      if (!validated.success) throw new Error(`failed validation: ${JSON.stringify(validated.error?.issues ?? [])}`);
      const source = fromCg ? 'CHITTORGARH' : candidate?.bseIpoNo ? 'BSE' : 'NSE';
      const snapshotId = await createSubscriptionSnapshot(subscriptionRepository, ipo.id, validated.data!, { source, redis, replacesEarlyReading: true });
      if (!snapshotId) {
        done.REFUSED = (done.REFUSED ?? 0) + 1;
        console.error(`${ipo.slug}: the writer refused the reading`);
        continue;
      }
      if (fromCg || decision.confirmed) {
        await fieldSources.trackFieldUpdate({
          ipoId: ipo.id, tableName: 'subscriptions', rowKey: '', fieldName: 'totalSubscription', source, confidence: fromCg ? 60 : 100,
          dataLineage: fromCg
            ? { method: CHITTORGARH_REPLACEMENT_METHOD, snapshotId, url: decision.url, asOn: decision.reading.timestamp }
            : { method: SUBSCRIPTION_CONFIRMED_METHOD, snapshotId },
          updatedBy: 'FINAL_SUBSCRIPTION_REPAIR',
        } as never);
      }
      done[decision.action] = (done[decision.action] ?? 0) + 1;
      await invalidateIPOCaches(redis, ipo.id, ipo.slug);
    } catch (err) {
      failed++;
      const cause = (err as { cause?: { message?: string; code?: string } }).cause;
      console.error(`${ipo.slug}: ${err instanceof Error ? err.message : String(err)} cause=${cause?.message} code=${cause?.code}`);
    }
  }
  console.log(`done=${JSON.stringify(done)} failed=${failed}`);
  return failed > 0 || (done.REFUSED ?? 0) > 0 ? 1 : 0;
}

configureUtcTimestampParsing();
main()
  .then((code) => process.exit(code))
  .catch((e) => {
    const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
    console.error(`${TOOL} crashed: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    process.exit(2);
  });
