/**
 * Row E-legacy-bse-defaults (from E-l2-backfill-placeholders): blank lot, segment and issue-size values that the
 * retired BSE list/backfill path stored as defaults and nothing has corroborated since (AAA Technologies on prod:
 * MAINBOARD, lot 100, 10.00 Cr, while Chittorgarh says NSE SME, lot 3,000, 10.23 Cr). Blank beats wrong; the plan
 * rows reopen so the normal consolidator (Chittorgarh, NSE, documents) decides the value.
 *
 * THE DECISION is scraper/src/services/legacy-bse-default-decision.ts (pure, shared with any live check). The live
 * path already writes no such default (bse-scraper.ts leaves lotSize undefined), so Fix kind: REPAIR; the retired
 * writer is the BSE list/backfill path.
 *
 * NEVER touched: an ADMIN provenance row, a field under an admin hold, a hidden or write-locked IPO, a value with any
 * other source, witness, lineage or verdict. Each IPO is blanked in one transaction under the field-hold lock; the
 * retired BSE provenance rows are kept in field_sources_retired. Idempotent. Dry run by default.
 *
 * `--expect-db <name>` is mandatory with `--apply`; `openRepairDb` refuses a prod apply without `--allow-prod`.
 * Exit codes: 0 done or dry run complete; 1 a write failed or rows remain; 2 usage or guard refusal.
 */
import { db } from '@ipodhan/shared';
import { getRedisClient } from '@ipodhan/shared/cache/redis-client';
import { sql } from 'drizzle-orm';
import {
  decideLegacyIssueSize, decideLegacyLot, decideLegacySegment, type LegacyField, type Provenance,
} from '../src/services/legacy-bse-default-decision.js';
import { lockAndReadFieldHolds } from '@ipodhan/shared/services/field-hold';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { guardCacheInvalidation, openRepairDb } from './lib/repair-tool.js';

export interface LegacyPlan {
  ipoId: string;
  slug: string;
  status: string | null;
  segment: string | null;
  lotSize: number | null;
  issueSize: string | null;
  fields: LegacyField[];
}

type Db = { execute(q: ReturnType<typeof sql>): Promise<{ rows: unknown[] }> };
type TxDb = { transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> };

/** Stop-and-ask limit (coordinator, 17 Dec 2026): a bigger share than this is read by a person before any apply. */
export const MAX_SHARE_PCT = 5;
const SAMPLE_SIZE = 10;
const COLUMN: Record<LegacyField, string> = { lotSize: 'lot_size', segment: 'segment', issueSize: 'issue_size' };
const PLAN_FIELD: Record<LegacyField, string> = { lotSize: 'lot_size', segment: 'segment', issueSize: 'issue_size' };

export async function findLegacyBseDefaults(conn: Db): Promise<{ checked: number; total: number; plans: LegacyPlan[] }> {
  const res = await conn.execute(sql`
    SELECT i.id::text AS id, i.slug, i.status::text AS status, i.segment::text AS segment, i.lot_size AS "lotSize",
           i.issue_size::text AS "issueSize", ${scraperWriteBlockSqlColumns()},
           (SELECT jsonb_object_agg(f.field_name, jsonb_build_object('source', f.source::text,
                    'lineage', f.data_lineage IS NOT NULL, 'witnesses', f.witnesses IS NOT NULL AND f.witnesses::text NOT IN ('null', '[]'),
                    'verdict', f.verdict))
              FROM field_sources f WHERE f.ipo_id = i.id AND f.table_name = 'ipos' AND f.row_key = ''
               AND f.field_name IN ('lotSize', 'segment', 'issueSize', 'priceRangeMin', 'priceRangeMax')) AS prov,
           (SELECT count(*) FROM ipos) AS total
      FROM ipos i
     WHERE i.hidden_at IS NULL AND (i.lot_size = 100 OR i.segment = 'MAINBOARD')
     ORDER BY i.status, i.slug`);
  const rows = res.rows as Array<Record<string, unknown>>;
  const plans: LegacyPlan[] = [];
  for (const r of rows) {
    if (scraperWriteBlockedRaw(r as never).blocked) continue;
    const prov = (r.prov ?? {}) as Record<string, { source: string; lineage: boolean; witnesses: boolean; verdict: string | null }>;
    const p = (f: LegacyField): Provenance => {
      const x = prov[f];
      return x ? { source: x.source, hasLineage: x.lineage, hasWitnesses: x.witnesses, verdict: x.verdict } : { source: null, hasLineage: false, hasWitnesses: false, verdict: null };
    };
    if (Object.values(prov).some((x) => x.source === 'ADMIN')) continue;
    const fields: LegacyField[] = [];
    const otherSource = Object.values(prov).some((x) => x.source !== 'BSE');
    if (decideLegacyLot(r.lotSize as number | null, p('lotSize'), otherSource) === 'BLANK') fields.push('lotSize');
    if (decideLegacySegment(r.segment as string | null, r.issueSize as string | null, p('segment'), fields.includes('lotSize')) === 'BLANK') fields.push('segment');
    if (decideLegacyIssueSize(r.issueSize as string | null, p('issueSize'), fields.length > 0) === 'BLANK') fields.push('issueSize');
    if (fields.length === 0) continue;
    plans.push({
      ipoId: String(r.id), slug: String(r.slug), status: (r.status as string) ?? null, segment: (r.segment as string) ?? null,
      lotSize: (r.lotSize as number) ?? null, issueSize: (r.issueSize as string) ?? null, fields,
    });
  }
  const total = rows.length > 0 ? Number((rows[0] as { total: unknown }).total) : 0;
  return { checked: rows.length, total, plans };
}

/** Blanks one IPO's planned fields atomically; re-checks every value under the lock so a changed row is left alone. */
export async function blankLegacyDefaults(database: TxDb, r: LegacyPlan): Promise<'BLANKED' | 'HELD' | 'CHANGED'> {
  const cause = `Legacy BSE default (${r.fields.join(', ')}): stored by the retired BSE list/backfill path, never corroborated; blanked, the next source is asked.`;
  return database.transaction(async (tx) => {
    const hold = (await lockAndReadFieldHolds(tx as never, [r.ipoId], 'ipos')).get(r.ipoId);
    if (!hold || hold.hidden || hold.writeBlocked || r.fields.some((f) => hold.protectedFields.has(f))) return 'HELD';
    const admin = await tx.execute(sql`
      SELECT 1 FROM field_sources WHERE ipo_id = ${r.ipoId}::uuid AND table_name = 'ipos' AND row_key = ''
         AND field_name IN ('lotSize', 'segment', 'issueSize') AND source = 'ADMIN'`);
    if ((admin.rows as unknown[]).length > 0) return 'HELD';
    const set: string[] = [];
    if (r.fields.includes('lotSize')) set.push(`${COLUMN.lotSize} = NULL`);
    if (r.fields.includes('segment')) set.push(`${COLUMN.segment} = NULL`);
    if (r.fields.includes('issueSize')) set.push(`${COLUMN.issueSize} = NULL`);
    const upd = await tx.execute(sql`
      UPDATE ipos SET ${sql.raw(set.join(', '))}, updated_at = now()
       WHERE id = ${r.ipoId}::uuid
         AND lot_size IS NOT DISTINCT FROM ${r.lotSize}::int
         AND segment::text IS NOT DISTINCT FROM ${r.segment}
         AND issue_size::text IS NOT DISTINCT FROM ${r.issueSize}
       RETURNING id`);
    if ((upd.rows as unknown[]).length === 0) return 'CHANGED';
    const names = r.fields.filter((f) => f !== 'segment');
    if (names.length > 0) {
      await tx.execute(sql`
        WITH gone AS (
          DELETE FROM field_sources
           WHERE ipo_id = ${r.ipoId}::uuid AND table_name = 'ipos' AND row_key = '' AND source = 'BSE'
             AND field_name IN (${sql.join(names.map((n) => sql`${n}`), sql`, `)})
          RETURNING *)
        INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
        SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
    }
    await tx.execute(sql`
      UPDATE ipo_field_plan SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
       WHERE ipo_id = ${r.ipoId}::uuid AND table_name = 'ipos' AND row_key = ''
         AND field_name IN (${sql.join(r.fields.map((f) => sql`${PLAN_FIELD[f]}`), sql`, `)}) AND state <> 'PENDING'`);
    return 'BLANKED';
  });
}

/** A held IPO is left on purpose; only a failure or more remaining than held is a failed run. */
export function repairOutcomeOk(o: { failed: number; held: number; stillListed: number }): boolean {
  return o.failed === 0 && o.stillListed <= o.held;
}

async function main(): Promise<void> {
  const APPLY = process.argv.includes('--apply');
  const expectIdx = process.argv.indexOf('--expect-db');
  const EXPECT_DB: string | undefined = expectIdx >= 0 ? process.argv[expectIdx + 1] : undefined;
  if (APPLY && !EXPECT_DB) {
    console.error('REFUSED: --apply requires --expect-db <name>. No write attempted.');
    process.exit(2);
  }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: process.argv.includes('--allow-prod'), toolName: 'repair-legacy-bse-defaults' });
  console.log(`database: ${dbName}  mode: ${APPLY ? 'APPLY' : 'DRY RUN'}`);
  if (EXPECT_DB && EXPECT_DB !== dbName) {
    console.error(`REFUSED: connected to "${dbName}" but --expect-db said "${EXPECT_DB}". No write attempted.`);
    process.exit(2);
  }
  const conn = db as unknown as Db;
  const before = await findLegacyBseDefaults(conn);
  const byField: Record<string, number> = {};
  for (const p of before.plans) for (const f of p.fields) byField[f] = (byField[f] ?? 0) + 1;
  console.log(`\nBEFORE: ${before.checked} candidate IPO(s) read, ${before.plans.length} with legacy defaults`, JSON.stringify(byField));
  const pct = before.total > 0 ? (100 * before.plans.length) / before.total : 0;
  console.log(`  share of all IPOs: ${before.plans.length} / ${before.total} = ${pct.toFixed(1)}% (apply refuses above ${MAX_SHARE_PCT}% without --allow-over-share)`);
  console.log(`  sample (first ${SAMPLE_SIZE}), full list follows only up to the sample:`);
  for (const p of before.plans.slice(0, SAMPLE_SIZE)) {
    console.log(`  ${(p.status ?? '?').padEnd(9)} ${p.slug} blank=[${p.fields.join(',')}] segment=${p.segment ?? 'null'} lot=${p.lotSize ?? 'null'} issueSize=${p.issueSize ?? 'null'}`);
  }
  if (!APPLY) {
    console.log(`\nDRY RUN — nothing written. Re-run with --apply --expect-db ${dbName} to blank these values.`);
    process.exit(0);
  }
  if (pct > MAX_SHARE_PCT && !process.argv.includes('--allow-over-share')) {
    console.error(`REFUSED: ${pct.toFixed(1)}% of IPOs would be blanked (limit ${MAX_SHARE_PCT}%). Tell the coordinator; re-run with --allow-over-share only on their word. No write attempted.`);
    process.exit(2);
  }
  let blanked = 0, failed = 0, held = 0;
  for (const r of before.plans) {
    try {
      const out = await blankLegacyDefaults(db as never, r);
      if (out !== 'BLANKED') { if (out === 'HELD') held++; console.error(`  ${out}: ${r.slug}`); continue; }
      blanked++;
      try {
        const guard = guardCacheInvalidation({ dbName, toolName: 'repair-legacy-bse-defaults', keys: [`ipo:detail:${r.slug}`, `ipo:slug:${r.slug}`, `ipo:id:${r.ipoId}`, 'ipo:list:*'] });
        if (!guard.blocked) await invalidateIPOCaches(getRedisClient(), r.ipoId, r.slug);
      } catch (cacheErr) {
        console.error(`  cache invalidation failed for ${r.slug} (non-fatal): ${(cacheErr as Error).message}`);
      }
    } catch (err) {
      failed++;
      console.error(`  FAILED: ${r.slug} - ${(err as Error).message}`);
    }
  }
  const after = await findLegacyBseDefaults(conn);
  console.log(`\nBLANKED ${blanked} IPO(s); ${held} held (admin/protected/hidden, left on purpose); ${failed} failure(s)`);
  console.log(`AFTER: ${after.plans.length} IPO(s) still carry legacy defaults`);
  if (!repairOutcomeOk({ failed, held, stillListed: after.plans.length })) {
    console.error('\nFAILED: re-run, this tool is idempotent.');
    process.exit(1);
  }
  console.log(`\nOK: ${before.plans.length} -> ${after.plans.length} (${held} held on purpose)`);
  process.exit(0);
}

if (process.argv[1] && /repair-legacy-bse-defaults\.(ts|js)$/.test(process.argv[1])) void main();
