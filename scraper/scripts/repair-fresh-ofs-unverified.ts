/**
 * OD-237 follow-up (row E-fresh-ofs-unverified, root fix PR 1859): blank the fresh/OFS pair the report-82 fill wrote
 * earlier when the stored issue size cannot verify it, and remove that pair's provenance rows.
 *
 * SCOPE: only the fill's OWN pair: both `freshIssue` and `ofsIssue` provenance rows are CHITTORGARH with lineage
 * method CHITTORGARH_REPORT_82. A value from a document, an exchange or an admin is never touched, and a row that
 * is admin-held, write-locked or has an ADMIN provenance row for either leg is skipped.
 *
 * THE DECISION is `decideSplitAgainstIssueSize` (scraper/src/services/fresh-ofs-issue-size-guard.ts), the same pure
 * function the live fill uses, so the repair cannot disagree with the live path. A pair the guard would WRITE is
 * kept (the ratio band keeps the correct SME splits at 0.95).
 *
 * The dry run also prints a READ-ONLY second class (no write): IPOs whose stored issue size is CHITTORGARH-owned
 * while an unresolved CRITICAL issue-size conflict exists. That is a reader-visible class with its own tracker row.
 *
 * `--expect-db <name>` is mandatory with `--apply`; `openRepairDb` refuses a prod apply without `--allow-prod`.
 * Each pair is blanked in one transaction under the field-hold lock (blankUnverifiedPair); provenance is retired to field_sources_retired and the plan rows reopen.
 * Idempotent. dry-run by default.
 *
 * Exit codes: 0 done or dry run complete; 1 a write failed or rows remain; 2 usage or guard refusal.
 */
import { db } from '@ipodhan/shared';
import { OWN_SPLIT_METHODS_SQL } from '../src/services/fresh-ofs-refresh-decision.js';
import { getRedisClient } from '@ipodhan/shared/cache/redis-client';
import { sql } from 'drizzle-orm';
import { decideSplitAgainstIssueSize, type SplitGuardVerdict } from '../src/services/fresh-ofs-issue-size-guard.js';
import { blankUnverifiedPair } from '../src/services/filing-persist-deps.js';
import { sharesOfferedReadingsSql } from '../src/services/exchange-shares-offered-reading.js';
import { openIssueSizeConflictsSql, statedIssueTotalsSql } from '../src/services/issue-size-conflict-readings.js';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { guardCacheInvalidation, openRepairDb } from './lib/repair-tool.js';

export interface UnverifiedSplit {
  ipoId: string;
  slug: string;
  status: string | null;
  fresh: string;
  ofs: string;
  issueSize: string | null;
  issueSizeSource: string | null;
  verdict: Exclude<SplitGuardVerdict, 'WRITE'>;
}

export { blankUnverifiedPair };

type Db = { execute(q: ReturnType<typeof sql>): Promise<{ rows: unknown[] }> };

/** Every own pair (both legs CHITTORGARH + CHITTORGARH_REPORT_82) the guard would refuse today. */
export async function findUnverifiedOwnSplits(conn: Db): Promise<{ checked: number; refused: UnverifiedSplit[] }> {
  const res = await conn.execute(sql`
    SELECT i.id::text AS id, i.slug, i.status::text AS status, d.fresh_issue::text AS fresh, d.ofs_issue::text AS ofs,
           i.issue_size::text AS "issueSize", ${scraperWriteBlockSqlColumns()},
           (SELECT f.source::text FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipos'
              AND f.field_name = 'issueSize' AND f.row_key = '' LIMIT 1) AS "issueSizeSource",
           ${sharesOfferedReadingsSql()} AS "issueSizeWitnesses",
           EXISTS (SELECT 1 FROM data_conflicts c WHERE c.ipo_id = i.id AND c.table_name = 'ipos' AND c.field_name = 'issueSize'
              AND c.severity = 'CRITICAL' AND c.resolved_at IS NULL) AS "openCritical",
           ${openIssueSizeConflictsSql()} AS "openConflicts", ${statedIssueTotalsSql()} AS "statedTotals"
      FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
     WHERE d.fresh_issue IS NOT NULL AND d.ofs_issue IS NOT NULL
       AND (SELECT count(*) FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipo_details' AND f.row_key = ''
              AND f.field_name IN ('freshIssue', 'ofsIssue') AND f.source = 'CHITTORGARH'
              AND f.data_lineage->>'method' IN (${sql.raw(OWN_SPLIT_METHODS_SQL)})) = 2
       AND NOT EXISTS (SELECT 1 FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipo_details'
              AND f.field_name IN ('freshIssue', 'ofsIssue') AND f.source = 'ADMIN')
     ORDER BY i.status, i.slug`);
  const rows = res.rows as Array<Record<string, unknown>>;
  const refused: UnverifiedSplit[] = [];
  for (const r of rows) {
    if (scraperWriteBlockedRaw(r as never).blocked) continue;
    const verdict = decideSplitAgainstIssueSize({
      issueSize: r.issueSize as string | null, issueSizeSource: r.issueSizeSource as string | null,
      openCriticalIssueSizeConflict: r.openCritical === true,
      openIssueSizeConflicts: Array.isArray(r.openConflicts) ? (r.openConflicts as never) : null,
      statedIssueTotals: Array.isArray(r.statedTotals) ? (r.statedTotals as never) : null,
      issueSizeWitnesses: Array.isArray(r.issueSizeWitnesses) ? (r.issueSizeWitnesses as never) : null, fresh: r.fresh as string, ofs: r.ofs as string,
    });
    if (verdict === 'WRITE') continue;
    refused.push({
      ipoId: String(r.id), slug: String(r.slug), status: (r.status as string) ?? null, fresh: String(r.fresh), ofs: String(r.ofs),
      issueSize: (r.issueSize as string) ?? null, issueSizeSource: (r.issueSizeSource as string) ?? null, verdict,
    });
  }
  return { checked: rows.length, refused };
}

/** READ ONLY: a Chittorgarh-owned issue size with an unresolved CRITICAL conflict (reader-visible class, own row). */
export async function findChittorgarhSizeWithOpenCritical(conn: Db): Promise<Array<{ slug: string; status: string; issueSize: string }>> {
  const res = await conn.execute(sql`
    SELECT i.slug, i.status::text AS status, i.issue_size::text AS "issueSize"
      FROM ipos i
     WHERE EXISTS (SELECT 1 FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipos' AND f.field_name = 'issueSize'
                     AND f.row_key = '' AND f.source = 'CHITTORGARH')
       AND EXISTS (SELECT 1 FROM data_conflicts c WHERE c.ipo_id = i.id AND c.table_name = 'ipos' AND c.field_name = 'issueSize'
                     AND c.severity = 'CRITICAL' AND c.resolved_at IS NULL)
     ORDER BY i.status, i.slug`);
  return res.rows as Array<{ slug: string; status: string; issueSize: string }>;
}

async function main(): Promise<void> {
  const APPLY = process.argv.includes('--apply');
  const expectIdx = process.argv.indexOf('--expect-db');
  const EXPECT_DB: string | undefined = expectIdx >= 0 ? process.argv[expectIdx + 1] : undefined;
  if (APPLY && !EXPECT_DB) {
    console.error('REFUSED: --apply requires --expect-db <name>. No write attempted.');
    process.exit(2);
  }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: process.argv.includes('--allow-prod'), toolName: 'repair-fresh-ofs-unverified' });
  console.log(`database: ${dbName}  mode: ${APPLY ? 'APPLY' : 'DRY RUN'}`);
  if (EXPECT_DB && EXPECT_DB !== dbName) {
    console.error(`REFUSED: connected to "${dbName}" but --expect-db said "${EXPECT_DB}". No write attempted.`);
    process.exit(2);
  }

  const conn = db as unknown as Db;
  const before = await findUnverifiedOwnSplits(conn);
  const byVerdict: Record<string, number> = {};
  for (const r of before.refused) byVerdict[r.verdict] = (byVerdict[r.verdict] ?? 0) + 1;
  console.log(`\nBEFORE: ${before.checked} own pair(s) checked, ${before.refused.length} refused by the guard`, JSON.stringify(byVerdict));
  for (const r of before.refused) {
    console.log(`  ${(r.status ?? '?').padEnd(9)} ${r.slug} ${r.verdict} fresh=${r.fresh} ofs=${r.ofs} issueSize=${r.issueSize ?? 'null'} (${r.issueSizeSource ?? 'no provenance'})`);
  }
  const second = await findChittorgarhSizeWithOpenCritical(conn);
  console.log(`\nREAD ONLY: ${second.length} IPO(s) hold a Chittorgarh-owned issue size with an unresolved CRITICAL issue-size conflict`);
  for (const r of second) console.log(`  ${r.status.padEnd(9)} ${r.slug} issueSize=${r.issueSize}`);

  if (!APPLY) {
    console.log(`\nDRY RUN — nothing written. Re-run with --apply --expect-db ${dbName} to blank these pairs.`);
    process.exit(0);
  }

  let blanked = 0, failed = 0, held = 0;
  for (const r of before.refused) {
    try {
      const out = await blankUnverifiedPair(db as never, r);
      if (out !== 'BLANKED') { if (out === 'HELD') held++; console.error(`  ${out}: ${r.slug}`); continue; }
      blanked++;
      try {
        const guard = guardCacheInvalidation({
          dbName,
          toolName: 'repair-fresh-ofs-unverified',
          keys: [`ipo:detail:${r.slug}`, `ipo:slug:${r.slug}`, `ipo:id:${r.ipoId}`, 'ipo:list:*'],
        });
        if (!guard.blocked) await invalidateIPOCaches(getRedisClient(), r.ipoId, r.slug);
      } catch (cacheErr) {
        console.error(`  cache invalidation failed for ${r.slug} (non-fatal): ${(cacheErr as Error).message}`);
      }
    } catch (err) {
      failed++;
      console.error(`  FAILED: ${r.slug} - ${(err as Error).message}`);
    }
  }
  const after = await findUnverifiedOwnSplits(conn);
  console.log(`\nBLANKED ${blanked} pair(s); ${held} held (admin/protected/hidden, left as is on purpose); ${failed} failure(s)`);
  console.log(`AFTER: ${after.refused.length} own pair(s) still refused by the guard`);
  if (!repairOutcomeOk({ failed, held, stillRefused: after.refused.length })) {
    console.error('\nFAILED: re-run, this tool is idempotent.');
    process.exit(1);
  }
  console.log(`\nOK: ${before.refused.length} -> ${after.refused.length} (${held} held on purpose)`);
  process.exit(0);
}

/** A held pair is left refused on purpose (admin/protected/hidden); only a failure or a refused pair beyond the held ones is a failed run. */
export function repairOutcomeOk(o: { failed: number; held: number; stillRefused: number }): boolean {
  return o.failed === 0 && o.stillRefused <= o.held;
}

if (process.argv[1] && /repair-fresh-ofs-unverified\.(ts|js)$/.test(process.argv[1])) void main();
