/**
 * Repair for row E-nii-includes-market-maker-stored: a BSE SME reading stored before the write rule took
 * the market maker out of NII (PR 2121) still shows it inside (Neptune Holidays 2.98, should be 3.66).
 * The decision is `planStoredSmeNii`, beside the live write door's own `excludeMarketMaker`; what the
 * stored share counts cannot give is blanked. An admin lock or hold skips the whole IPO.
 *
 * Looks at BSE SME IPOs that closed in the last 7 days (D177); `--closed-since YYYY-MM-DD` widens it for a
 * value already known to be wrong.
 *
 * Usage (from scraper/):
 *   npx tsx scripts/repair-sme-market-maker-nii.ts --expect-db ipodhan_staging            # dry run
 *   npx tsx scripts/repair-sme-market-maker-nii.ts --expect-db ipodhan_staging --apply
 * Prod is refused without --allow-prod (openRepairDb).
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { and, asc, eq, gte, lt, sql } from 'drizzle-orm';
import { db, getRedisClient, configureUtcTimestampParsing, createFieldProtectionService } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { filterPatchUnderHold } from '@ipodhan/shared/services/field-hold';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { SUBSCRIPTION_CATEGORY_FILL_METHOD } from '@ipodhan/shared/utils/subscription-finality';
import { planStoredSmeNii, type StoredNiiColumns } from '../src/services/subscription-reading-rules.js';
import { isSubscriptionWriteProtected, istDayMinus } from '../src/scheduler/final-subscription-pass.js';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { guardCacheInvalidation, openRepairDb, queryCurrentDatabase, readExpectDbFlag, writeLedgerFile, type ExecuteLike } from './lib/repair-tool.js';

const TOOL = 'repair-sme-market-maker-nii';
const DEFAULT_DAYS = 7;
const SCRAPER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const expectDb = readExpectDbFlag(argv);
  if (!expectDb) {
    console.error(`${TOOL}: --expect-db <name> is required on every run.`);
    return 2;
  }
  const sinceAt = argv.indexOf('--closed-since');
  const since = sinceAt >= 0 ? argv[sinceAt + 1] : istDayMinus(new Date(), DEFAULT_DAYS);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since ?? '')) {
    console.error(`${TOOL}: --closed-since needs a date, YYYY-MM-DD.`);
    return 2;
  }
  const actual = await queryCurrentDatabase(db as ExecuteLike);
  if (actual.toLowerCase() !== expectDb.toLowerCase()) {
    console.error(`${TOOL}: --expect-db said "${expectDb}" but the pool is on "${actual}". Nothing read or written.`);
    return 2;
  }
  await openRepairDb(db as ExecuteLike, { apply, allowProd: argv.includes('--allow-prod'), toolName: TOOL });

  const { subscriptions, ipos, ipoDetails, fieldSources } = schema;
  const rows = await db
    .select({ s: subscriptions, ipoId: ipos.id, slug: ipos.slug, closeDate: ipos.closeDate, marketMakerShares: ipoDetails.marketMakerShares })
    .from(subscriptions)
    .innerJoin(ipos, eq(ipos.id, subscriptions.ipoId))
    .leftJoin(ipoDetails, eq(ipoDetails.ipoId, ipos.id))
    .where(and(eq(ipos.segment, 'SME'), eq(ipos.offeringType, 'IPO'), eq(subscriptions.scope, 'BSE_ONLY'), gte(ipos.closeDate, since), lt(ipos.closeDate, istDayIso(new Date()))))
    .orderBy(asc(ipos.slug), asc(subscriptions.timestamp));

  // A category the Chittorgarh fill wrote already leaves the market maker out (OD-319).
  const filled = await db
    .select({ lineage: fieldSources.dataLineage })
    .from(fieldSources)
    .where(and(eq(fieldSources.tableName, 'subscriptions'), eq(fieldSources.fieldName, 'niiSubscription'), eq(fieldSources.source, 'CHITTORGARH')));
  const chittorgarhRows = new Set(
    filled.map((f) => f.lineage as { method?: string; snapshotId?: string } | null)
      .filter((l) => l?.method === SUBSCRIPTION_CATEGORY_FILL_METHOD)
      .map((l) => l!.snapshotId)
  );

  const changes: Array<{ rowId: string; ipoId: string; slug: string; before: Record<string, unknown>; set: StoredNiiColumns }> = [];
  const counts: Record<string, number> = {};
  for (const { s, ipoId, slug, closeDate, marketMakerShares } of rows) {
    const plan = chittorgarhRows.has(s.id)
      ? { verdict: 'OK' as const }
      : planStoredSmeNii({ ...s, timestamp: s.timestamp.toISOString() }, { marketMakerShares: marketMakerShares == null ? null : Number(marketMakerShares), closeDate: closeDate! });
    counts[plan.verdict] = (counts[plan.verdict] ?? 0) + 1;
    if (plan.verdict === 'OK') continue;
    const at = `${slug} closed ${closeDate}, row ${s.id} read ${s.timestamp.toISOString()}`;
    if (plan.verdict === 'UNRESOLVED') {
      console.log(`  NOT CHANGED, needs a person: ${at}: NII ${s.niiSubscription}; ${plan.reason}`);
      continue;
    }
    const before = Object.fromEntries(Object.keys(plan.set).map((k) => [k, (s as Record<string, unknown>)[k]]));
    console.log(`  ${plan.verdict}: ${at}: NII ${s.niiSubscription} (${s.niiSharesBid}/${s.niiSharesOffered}) -> ${plan.set.niiSubscription ?? 'blank'} (${plan.set.niiSharesBid ?? 'blank'}/${plan.set.niiSharesOffered ?? 'blank'}); ${plan.reason}`);
    changes.push({ rowId: s.id, ipoId, slug, before, set: plan.set });
  }
  console.log(`${TOOL}: "${actual}", closed since ${since}: ${rows.length} BSE SME reading(s) read, ${JSON.stringify(counts)}; ${changes.length} to change on ${new Set(changes.map((c) => c.ipoId)).size} IPO(s).`);

  const applied: typeof changes = [];
  let skipped = 0;
  let failed = 0;
  if (apply && changes.length > 0) {
    const guard = guardCacheInvalidation({ dbName: actual, toolName: TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'subscription:*'] });
    const redis = getRedisClient();
    const protection = createFieldProtectionService(db, redis);
    for (const c of changes) {
      try {
        const wrote = !(await isSubscriptionWriteProtected(protection, c.ipoId)) && (await db.transaction(async (tx) => {
          const patch = { ...c.set };
          const held = await filterPatchUnderHold(tx as never, c.ipoId, 'subscriptions', patch, { honourScraperLock: true });
          // A part of the set would leave times and shares that disagree.
          if (Object.keys(held.patch).length !== Object.keys(patch).length) return false;
          const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === null ? null : k.endsWith('Subscription') ? String(v) : v]));
          await tx.update(subscriptions).set(set as never).where(sql`${subscriptions.id} = ${c.rowId}::uuid`);
          return true;
        }));
        if (!wrote) {
          skipped++;
          console.log(`  LOCKED, not changed: ${c.slug} row ${c.rowId}`);
          continue;
        }
        applied.push(c);
        if (guard.blocked) continue;
        await invalidateIPOCaches(redis, c.ipoId, c.slug);
        await redis.del(...['BSE_ONLY', 'NSE_ONLY', 'CONSOLIDATED', 'ALL'].map((scope) => `subscription:latest:${c.ipoId}:scope:${scope}`));
      } catch (err) {
        failed++;
        const cause = (err as { cause?: { message?: string; code?: string } }).cause;
        console.error(`${c.slug} row ${c.rowId}: ${err instanceof Error ? err.message : String(err)} cause=${cause?.message} code=${cause?.code}`);
      }
    }
    console.log(`${TOOL}: APPLIED ${applied.length} row(s), ${skipped} locked, ${failed} failed.`);
  } else if (!apply) console.log(`${TOOL}: DRY RUN - re-run with --apply to write.`);

  writeLedgerFile(path.join(SCRAPER_ROOT, 'evidence', `${TOOL}-${apply ? 'applied' : 'dryrun'}-${Date.now()}.json`), {
    tool: TOOL,
    mode: apply ? 'apply' : 'dry-run',
    generatedAt: new Date().toISOString(),
    database: actual,
    changes: (apply ? applied : changes).flatMap((c) =>
      Object.entries(c.set)
        .filter(([field, after]) => c.before[field] !== null || after !== null)
        .map(([field, after]) => ({ table: 'subscriptions', rowKey: c.rowId, field, before: c.before[field], after }))
    ),
  });
  return failed > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  configureUtcTimestampParsing();
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      console.error(`${TOOL}: failed: ${error instanceof Error ? error.message : String(error)} cause=${cause?.message} code=${cause?.code}`);
      process.exit(2);
    });
}
