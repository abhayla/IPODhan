/**
 * Row E-final-subscription-early: every closed IPO (400 days) with a stored subscription not yet recorded as final.
 * A reading Chittorgarh's final table agrees with is recorded as confirmed. One read before the close, or before
 * the exchange finished, or of one exchange only, is asked again from the exchange, else taken from report 21.
 * The rules are `chittorgarhAgreement`, `repairReason` and `decideEarlyReadingRepair`
 * (src/services/final-subscription-repair.ts).
 *
 * A Chittorgarh total replaces ours only when report 21 and the IPO page's total row agree within 1%.
 * `--only slug-a,slug-b` limits the run (and every write) to those IPOs.
 *
 * DRY-RUN by default: lists the old and the new figures per IPO and every reading it would mark confirmed. `--apply` needs `--expect-db <name>`;
 * production also needs `--allow-prod`.
 *   npx tsx scripts/repair-final-subscription-early.ts
 *   npx tsx scripts/repair-final-subscription-early.ts --apply --expect-db ipodhan_staging
 * Exit codes: 0 done or dry run complete; 1 a write failed or rows remain; 2 usage or guard refusal.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { sql } from 'drizzle-orm';
import { db, getRedisClient, configureUtcTimestampParsing, SubscriptionRepository, FieldSourcesRepository, createFieldProtectionService } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { biddingCutoffMs } from '@ipodhan/shared/utils/bidding-cutoff';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { SUBSCRIPTION_CONFIRMED_METHOD, SUBSCRIPTION_REPLACED_METHOD, subscriptionFinality } from '@ipodhan/shared/utils/subscription-finality';
import { buildFinalSubscriptionPassDeps, isSubscriptionWriteProtected, istDayMinus, type FinalPassCandidate } from '../src/scheduler/final-subscription-pass.js';
import { chittorgarhAgreement, decideEarlyReadingRepair, isReadBeforeClose, parseReport21Row, publicSharesOffered, readChittorgarhPageTotal, crossCheckChittorgarhTotal, storedReadingTime, parseOnlySlugs, type CgPageTotal, repairReason, type CgFinal, type ChittorgarhBasis, type CgSubscription, type RepairDecision, type RepairReason } from '../src/services/final-subscription-repair.js';
import { createSubscriptionSnapshot } from '../src/services/data-persister.js';
import { earlyTableDiffers, isLaterIstDay, isTimedAfterExchangeClose, isUntimedReading, ownReadingLineage } from '../src/services/final-subscription-marks.js';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { fetchConsolidatedSubscription } from '../src/scrapers/nse-api-client.js';
import { fetchBSESubscription } from '../src/scrapers/bse-api-scraper.js';
import { readChittorgarhFinalSubscription } from '../src/scrapers/chittorgarh-detail-offer.js';
import { readChittorgarhIssueStructure } from '../src/scrapers/chittorgarh-detail-issue-structure.js';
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
  const only = parseOnlySlugs(process.argv);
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
  const unknown = (only ?? []).filter((slug) => !ipos.some((i) => i.slug === slug));
  if (unknown.length > 0) {
    console.error(`${TOOL}: --only names no closed IPO of the last ${LOOKBACK_DAYS} days: ${unknown.join(', ')}; refusing.`);
    return 2;
  }
  const inScope = only ? ipos.filter((i) => only.includes(i.slug)) : ipos;
  // The pass's own candidate builder says which exchange and number can be asked.
  const askable = new Map<string, FinalPassCandidate>(
    (await buildFinalSubscriptionPassDeps({ db: db as never, redis: {} as never } as never).loadCandidates(from, istDayIso(now))).map((c) => [c.id, c])
  );

  const pending: Array<{ ipo: (typeof ipos)[number]; total: number; at: Date; untimed: boolean; stored: any }> = [];
  let alreadyFinal = 0;
  let noReading = 0;
  for (const ipo of inScope) {
    const oneBook = askable.get(ipo.id)?.unproven ?? ipo.segment === 'SME';
    const latest = await subscriptionRepository.findLatest(ipo.id, oneBook ? { scope: 'ALL' } : undefined);
    const total = latest?.totalSubscription == null ? NaN : Number(latest.totalSubscription);
    if (!latest || !Number.isFinite(total)) {
      noReading++;
      continue;
    }
    const marker = await fieldSources.findByField(ipo.id, 'subscriptions', 'totalSubscription');
    const finality = subscriptionFinality(marker, latest.id);
    if (finality.state !== 'unconfirmed') alreadyFinal++;
    else pending.push({ ipo, total, at: storedReadingTime(latest.timestamp, finality.readAt), untimed: isUntimedReading(marker, latest.id), stored: latest });
  }
  console.log(`db=${dbName} closed IPOs in ${LOOKBACK_DAYS} days=${inScope.length}${only ? ' (--only)' : ''} no reading=${noReading} already final=${alreadyFinal} to check=${pending.length}`);
  if (pending.length === 0) return 0;

  const report = await fetchReport21(new Set(pending.map((e) => Number(e.ipo.closeDate.slice(0, 4)))));
  const byPage = new Map(report.map((r) => [r.pageId, r]));
  const cgFor = (ipo: (typeof ipos)[number]): CgSubscription | null => {
    const pageId = chittorgarhPageIdOf(ipo.verifierUrl ?? null);
    if (pageId) return byPage.get(pageId) ?? null;
    // No stored page link: the same name words and the same close date, and only one such page.
    const name = normalizeCompanyNameForMatching(ipo.companyName);
    const same = report.filter((r) => r.closeDate === ipo.closeDate && normalizeCompanyNameForMatching(r.url.split('/ipo/')[1].split('/')[0].replace(/-ipo$/, '').replace(/-/g, ' ')) === name);
    return same.length === 1 ? same[0] : null;
  };
  /** The page's share counts and market maker portion; needed only where an SME total differs. */
  const pages = new Map<string, { offered: number | null; bid: number | null; mm: number | null; totalRow: CgPageTotal | null }>();
  const pageCounts = async (url: string) => {
    const held = pages.get(url);
    if (held) return held;
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.chittorgarh.com/' }, signal: AbortSignal.timeout(40_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    const html = await res.text();
    const book = readChittorgarhFinalSubscription(html);
    const issue = readChittorgarhIssueStructure(html);
    await sleep(700);
    // Older pages keep no bid book; the reservation table still gives the public shares.
    const counts = { offered: book?.sharesOffered ?? publicSharesOffered(issue.reservation), bid: book?.totalSharesBid ?? null, mm: issue.marketMakerShares, totalRow: readChittorgarhPageTotal(html) };
    pages.set(url, counts);
    return counts;
  };

  const agreed: Array<{ ipo: (typeof ipos)[number]; snapshotId: string; basis: ChittorgarhBasis; cg: CgSubscription; total: number; readAt: Date }> = [];
  const early: Array<(typeof pending)[number] & { reason: RepairReason }> = [];
  const unconfirmed: string[] = [];
  for (const e of pending) {
    const { ipo } = e;
    const cg = cgFor(ipo);
    const sme = ipo.segment === 'SME';
    const usable = !!cg && (!cg.closeDate || cg.closeDate === ipo.closeDate) && Date.parse(cg.reading.timestamp) >= biddingCutoffMs(ipo.closeDate);
    let figuresCg: CgFinal | null = usable ? { total: cg!.reading.totalSubscription } : null;
    const stored = { total: e.total, sharesOffered: e.stored.sharesOffered, sharesBid: e.stored.totalSharesBid };
    let basis: ChittorgarhBasis | null = null;
    const beforeClose = isReadBeforeClose({ closeDate: ipo.closeDate, total: e.total, at: e.at });
    if (figuresCg && !beforeClose && !e.untimed && isTimedAfterExchangeClose(ipo.closeDate, e.at)) {
      basis = chittorgarhAgreement(stored, figuresCg, sme, null);
      if (!basis) {
        try {
          const page = await pageCounts(cg!.url);
          figuresCg = { ...figuresCg, offered: page.offered, bid: page.bid };
          const [row] = (await db.execute(sql`select market_maker_shares::bigint as mm from ipo_details where ipo_id = ${ipo.id}::uuid`)).rows as Array<{ mm: string | null }>;
          basis = chittorgarhAgreement(stored, figuresCg, sme, row?.mm ? Number(row.mm) : page.mm);
        } catch (err) {
          console.log(`${ipo.slug}: Chittorgarh page not read: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    if (basis && earlyTableDiffers(ipo.closeDate, cg!.reading.timestamp, e.total, cg!.reading.totalSubscription)) {
      unconfirmed.push(`${ipo.slug} [${ipo.segment}] closed ${ipo.closeDate}: ours ${e.total}, Chittorgarh ${cg!.reading.totalSubscription} from a table timed before 19:00`);
      continue;
    }
    if (basis) {
      agreed.push({ ipo, snapshotId: e.stored.id, basis, cg: cg!, total: e.total, readAt: e.at });
      continue;
    }
    const twoExchanges = (ipo.listingExchanges ?? []).includes('NSE') && (ipo.listingExchanges ?? []).includes('BSE');
    const reason = repairReason({ closeDate: ipo.closeDate, at: e.at, ...stored, combinedBook: e.stored.scope === 'CONSOLIDATED', twoExchanges }, figuresCg);
    if (reason) early.push({ ...e, reason });
    else unconfirmed.push(`${ipo.slug} [${ipo.segment}] closed ${ipo.closeDate}: ours ${e.total}, Chittorgarh ${figuresCg?.total ?? 'none'}${e.stored.sharesOffered ? `, our shares offered ${e.stored.sharesOffered}` : ''}${figuresCg?.offered ? `, theirs ${figuresCg.offered}` : ''}`);
  }
  const by = (basis: string) => agreed.filter((a) => a.basis === basis).length;
  console.log(`confirmed by Chittorgarh: same=${by('SAME')} market maker=${by('MARKET_MAKER')} same bids=${by('SAME_BIDS')}; to replace=${early.length}; left unconfirmed=${unconfirmed.length}`);
  for (const line of unconfirmed) console.log(`unconfirmed ${line}`);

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
    const cg = cgFor(e.ipo);
    let cgCheck = crossCheckChittorgarhTotal(cg?.reading.totalSubscription ?? 0, null);
    if (cg) {
      try {
        cgCheck = crossCheckChittorgarhTotal(cg.reading.totalSubscription, (await pageCounts(cg.url)).totalRow);
      } catch (err) {
        const cause = (err as { cause?: { message?: string } }).cause;
        cgCheck = { ok: false, why: `total cannot be checked: page not read: ${err instanceof Error ? err.message : String(err)} ${cause?.message ?? ''}` };
      }
    }
    const decision = decideEarlyReadingRepair({ closeDate: e.ipo.closeDate, total: e.total, at: e.at }, e.reason, exchange, cg, cgCheck);
    plan.push({ ipo: e.ipo, candidate, decision });
    counts[decision.action] = (counts[decision.action] ?? 0) + 1;
    console.log(`${e.ipo.slug} [${e.ipo.segment}] closed ${e.ipo.closeDate} (${e.reason})`);
    console.log(`  old (read ${e.at.toISOString()}): ${figures(e.stored)}`);
    console.log(
      decision.action === 'KEEP'
        ? `  kept: ${decision.note}${exchangeError}`
        : `  new (${decision.action}, as on ${decision.reading.timestamp}${decision.action === 'CHITTORGARH' ? `, ${decision.url}` : ''}): ${figures(decision.reading)} | ${decision.note}${exchangeError}${decision.action === 'CHITTORGARH' && e.ipo.segment === 'SME' ? ' | leaves out the market maker' : ''}`
    );
  }
  for (const a of agreed) {
    const waits = isLaterIstDay(a.ipo.closeDate, new Date()) ? '' : ' (not on its close day; a later run)';
    console.log(`confirm ${a.ipo.slug} [${a.ipo.segment}] closed ${a.ipo.closeDate} basis=${a.basis}: ours ${a.total} read ${a.readAt.toISOString()}, Chittorgarh ${a.cg.reading.totalSubscription} as on ${a.cg.reading.timestamp}${waits}`);
  }
  console.log(`plan=${JSON.stringify({ ...counts, confirm: agreed.length })}`);
  if (!apply) return 0;

  const guard = guardCacheInvalidation({ dbName, toolName: TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'subscription:*'] });
  if (guard.blocked) return 2;
  const done: Record<string, number> = {};
  let failed = 0;
  for (const a of agreed) {
    // Nothing is called final on its close day; a later run confirms it (R-PR2171 W2).
    if (!isLaterIstDay(a.ipo.closeDate, new Date())) continue;
    try {
      const prior = await fieldSources.findByField(a.ipo.id, 'subscriptions', 'totalSubscription');
      const { readAt: heldReadAt } = subscriptionFinality(prior, a.snapshotId);
      await fieldSources.trackFieldUpdate({
        ipoId: a.ipo.id, tableName: 'subscriptions', rowKey: '', fieldName: 'totalSubscription', source: 'CHITTORGARH', confidence: 100,
        dataLineage: ownReadingLineage(prior, a.snapshotId, { method: SUBSCRIPTION_CONFIRMED_METHOD, snapshotId: a.snapshotId, agreedWith: 'CHITTORGARH', basis: a.basis, url: a.cg.url, asOn: a.cg.reading.timestamp, ...(heldReadAt ? { readAt: heldReadAt } : {}) }),
        updatedBy: 'FINAL_SUBSCRIPTION_REPAIR',
      } as never);
      done.CONFIRMED = (done.CONFIRMED ?? 0) + 1;
      await invalidateIPOCaches(redis, a.ipo.id, a.ipo.slug);
    } catch (err) {
      failed++;
      const cause = (err as { cause?: { message?: string; code?: string } }).cause;
      console.error(`${a.ipo.slug}: confirm failed: ${err instanceof Error ? err.message : String(err)} cause=${cause?.message} code=${cause?.code}`);
    }
  }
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
      const shown = await subscriptionRepository.findShown(ipo.id);
      if (shown?.id !== snapshotId) {
        failed++;
        console.error(`${ipo.slug}: written, but the page would still show reading ${shown?.id} (total ${shown?.totalSubscription})`);
        continue;
      }
      // readAt: the source's own "as on" time, which the page prints.
      const readAt = decision.reading.timestamp;
      await fieldSources.trackFieldUpdate({
        ipoId: ipo.id, tableName: 'subscriptions', rowKey: '', fieldName: 'totalSubscription', source, confidence: fromCg ? 60 : 100,
        dataLineage: ownReadingLineage(await fieldSources.findByField(ipo.id, 'subscriptions', 'totalSubscription'), snapshotId, fromCg
          ? { method: CHITTORGARH_REPLACEMENT_METHOD, snapshotId, url: decision.url, asOn: readAt, readAt }
          : { method: decision.confirmed && isLaterIstDay(ipo.closeDate, new Date()) ? SUBSCRIPTION_CONFIRMED_METHOD : SUBSCRIPTION_REPLACED_METHOD, snapshotId, readAt }),
        updatedBy: 'FINAL_SUBSCRIPTION_REPAIR',
      } as never);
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
