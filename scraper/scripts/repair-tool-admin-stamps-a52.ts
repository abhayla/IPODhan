/**
 * A52b (REPAIR; root fix PR 1705, 49d73b8a). Removes the ADMIN field_sources rows the stuck-closed reconcile wrote on
 * fields it never claimed, before PR 1705 stopped it. Selection is the pure decideToolStamp (scraper/src/services),
 * shared with the nightly floor check d_tool_admin_stamps. The ipos VALUE is never touched: without the row it is
 * untracked, so BSE, NSE or the IPO's own documents may replace it (13 Dec 10:40 IST rule). Failure class:
 * docs/reviews/failure-classes/tool-admin-stamp-on-unclaimed-field.json (known entities on r_published_without_provenance
 * and d_segment_provenance after this run carry that class).
 *
 * Dry run by default; --apply needs --expect-db <name>; a prod apply also needs --allow-prod (openRepairDb).
 * The LEDGER lines printed on apply (stdout of the run) are the restore record; assert-repair-held invariant: the
 * d_tool_admin_stamps count (0 after this run).
 * Idempotent. Every KEPT candidate is printed with its reason; every removed row is printed as a ledger line.
 */
import { db } from '@ipodhan/shared';
import { getRedisClient } from '@ipodhan/shared/cache/redis-client';
import { FieldSourcesRepository } from '@ipodhan/shared/repositories';
import { sql } from 'drizzle-orm';
import { decideToolStamp, type ToolStampCandidate } from '../src/services/tool-admin-stamp-selection.js';
import { openRepairDb, guardCacheInvalidation, createNoopRedisClient } from './lib/repair-tool.js';

const TOOL = 'repair-tool-admin-stamps-a52';
const APPLY = process.argv.includes('--apply');
const ALLOW_PROD = process.argv.includes('--allow-prod');
const expectIdx = process.argv.indexOf('--expect-db');
const EXPECT_DB = expectIdx >= 0 ? process.argv[expectIdx + 1] : undefined;

async function loadCandidates(): Promise<ToolStampCandidate[]> {
  const res = await db.execute(sql`
    SELECT fs.ipo_id, i.slug, fs.field_name, fs.source::text AS source, fs.updated_by, (fs.data_lineage IS NOT NULL AND jsonb_typeof(fs.data_lineage) = 'object' AND (fs.data_lineage - 'policyOrigin' - 'sourceKeyIds') <> '{}'::jsonb) AS has_lineage,
           fs.previous_source::text AS previous_source, fs.previous_value,
           (extract(epoch FROM fs.updated_at) * 1000)::float8 AS updated_ms,
           COALESCE((SELECT array_agg(extract(epoch FROM a.timestamp) * 1000) FROM audit_logs a
                      WHERE a.ipo_id = fs.ipo_id AND a.action_type = 'IPO Listing Reconciled' AND a.details->>'tool' = 'reconcile-stuck-closed'),
                    '{}'::float8[]) AS tool_audit_ms,
           COALESCE((SELECT array_agg(DISTINCT a.field_name) FROM audit_logs a
                      WHERE a.ipo_id = fs.ipo_id AND a.action_type = 'Field Updated' AND a.field_name IS NOT NULL), '{}'::text[])
           || COALESCE((SELECT array_agg(p.field_name) FROM field_protection_metadata p
                      WHERE p.ipo_id = fs.ipo_id AND (p.manually_edited_at IS NOT NULL OR p.is_protected)), '{}'::text[]) AS human_fields
      FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id
     WHERE fs.table_name = 'ipos' AND fs.row_key = '' AND fs.source = 'ADMIN'
       AND EXISTS (SELECT 1 FROM audit_logs a WHERE a.ipo_id = fs.ipo_id AND a.action_type = 'IPO Listing Reconciled'
                    AND a.details->>'tool' = 'reconcile-stuck-closed')
     ORDER BY i.slug, fs.field_name`);
  return (res.rows as Array<Record<string, unknown>>).map((r) => ({
    ipoId: String(r.ipo_id), slug: String(r.slug), fieldName: String(r.field_name), source: String(r.source),
    updatedBy: (r.updated_by as string | null) ?? null, hasLineage: Boolean(r.has_lineage),
    previousSource: (r.previous_source as string | null) ?? null, previousValue: (r.previous_value as string | null) ?? null,
    updatedAtMs: Number(r.updated_ms), toolAuditMs: (r.tool_audit_ms as unknown[] ?? []).map(Number),
    humanEditedFields: (r.human_fields as string[] | null) ?? [],
  }));
}

async function main(): Promise<void> {
  if (APPLY && !EXPECT_DB) { console.error('REFUSED: --apply requires --expect-db <name>.'); process.exit(2); }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: ALLOW_PROD, toolName: TOOL });
  if (EXPECT_DB && EXPECT_DB !== dbName) { console.error(`REFUSED: connected to "${dbName}", --expect-db said "${EXPECT_DB}".`); process.exit(2); }
  console.log(`${TOOL} database=${dbName} mode=${APPLY ? 'APPLY' : 'DRY RUN'} class=tool-admin-stamp-on-unclaimed-field`);

  const all = await loadCandidates();
  const selected = all.filter((c) => decideToolStamp(c).select);
  console.log(`BEFORE: ${all.length} ADMIN row(s) on ${new Set(all.map((c) => c.slug)).size} reconciled IPO(s); ${selected.length} selected`);
  for (const c of all) {
    const v = decideToolStamp(c);
    console.log(`  ${v.select ? 'REMOVE' : 'KEEP  '} ${c.slug} ${c.fieldName} updated_by=${c.updatedBy} previous_source=${c.previousSource} previous_value=${c.previousValue}${'reason' in v ? ` -- ${v.reason}` : ''}`);
  }
  if (!APPLY) { console.log(`DRY RUN: nothing written. Re-run with --apply --expect-db ${dbName}.`); process.exit(0); }

  // #715: the repository invalidates caches inside delete(); the guard swaps in a no-op client where this box's Redis is not the slot's.
  const guard = guardCacheInvalidation({ dbName, toolName: TOOL, keys: ['field-source*'] });
  const redis = guard.blocked ? createNoopRedisClient() : getRedisClient();
  const repo = new FieldSourcesRepository(db as never, redis as never);
  let deleted = 0, failed = 0;
  for (const c of selected) {
    try {
      if (await repo.delete(c.ipoId, 'ipos', c.fieldName, '')) { deleted++; console.log(`LEDGER ${JSON.stringify({ ipoId: c.ipoId, slug: c.slug, field: c.fieldName, source: 'ADMIN', updatedBy: c.updatedBy, previousSource: c.previousSource, previousValue: c.previousValue, updatedAtMs: c.updatedAtMs })}`); }
      else console.error(`  no-op: ${c.slug} ${c.fieldName}`);
    } catch (err) { failed++; const e = err as Error & { code?: string; cause?: { message?: string; code?: string } }; console.error(`  FAILED: ${c.slug} ${c.fieldName}: ${e.message} code=${e.code ?? e.cause?.code ?? 'none'} cause=${e.cause?.message ?? 'none'}`); }
  }
  const after = (await loadCandidates()).filter((c) => decideToolStamp(c).select);
  console.log(`DELETED ${deleted}; ${failed} failure(s); AFTER: ${after.length} selected remain`);
  process.exit(failed > 0 || after.length > 0 ? 1 : 0);
}
void main();
