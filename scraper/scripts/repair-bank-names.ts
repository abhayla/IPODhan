/**
 * A31b: remove stored sponsor / escrow / public-issue bank names the old advertisement reader joined
 * (PR 1714 fixed the reader; these rows were written before it and their sources are gone).
 *
 * Root fix: PR 1714 (merged, live on prod). This is the REPAIR follow-up, scan-all, and it only DELETES: a
 * joined name cannot be attributed to one role with certainty, so the role shows blank until a later read.
 * The decision is scraper/src/services/bank-name-shape.ts, the same rule as the nightly floor check
 * d_intermediary_bank_names. The full deleted name is kept in the ledger and in field_sources_retired.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 * `--ipo <uuid[,uuid]>` limits the run to those IPOs (tests use it; the default is scan-all).
 * An IPO whose intermediary list an admin holds (OD-107) is left alone and listed as HELD, in dry run and apply alike.
 *
 *   npx tsx scripts/repair-bank-names.ts
 *   npx tsx scripts/repair-bank-names.ts --apply --expect-db ipodhan_staging
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import { lockAndReadListOwnership } from '@ipodhan/shared/services/admin-list-hold';
import { rowKeyForName } from '@ipodhan/shared/utils/company-name-normalizer';
import logger from '../src/utils/logger.js';
import { CacheInvalidator } from '../src/scheduler/cache-invalidator.js';
import { planBankNameRepair, type BankNameRow } from '../src/services/bank-name-shape.js';
import {
  openRepairDb,
  assertNoSchemaDrift,
  guardCacheInvalidation,
  readExpectDbFlag,
  resolveIpoScope,
  describeIpoScope,
  buildIpoScopeCondition,
  writeLedgerFile,
  type RepairLedgerFieldChange,
} from './lib/repair-tool.js';

configureUtcTimestampParsing();

const TOOL_NAME = 'repair-bank-names';
const REASON = 'A31b: bank name joined by the advertisement reader before PR 1714 (name holds a label or separator glyph); row removed, shows blank until a later read';

async function main() {
  const APPLY = process.argv.includes('--apply');
  const ALLOW_PROD = process.argv.includes('--allow-prod');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${TOOL_NAME} - ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
  const scope = resolveIpoScope(process.argv);
  if (scope.invalid.length > 0 || scope.unusable) {
    console.error(`${TOOL_NAME}: --ipo needs one or more uuids (bad: ${scope.invalid.join(', ') || 'empty'}) - refusing to run unscoped by accident.`);
    process.exitCode = 2;
    return;
  }
  console.log(`scope: ${describeIpoScope(scope.ipoIds)}`);
  if (APPLY && !expectDb) {
    console.error(`${TOOL_NAME}: --apply needs --expect-db <name> - refusing to apply.`);
    process.exitCode = 1;
    return;
  }
  const { dbName } = await openRepairDb(db as never, { apply: APPLY, allowProd: ALLOW_PROD, toolName: TOOL_NAME, expectDb });
  await assertNoSchemaDrift(db as never, { apply: APPLY, toolName: TOOL_NAME });

  // Same population as the floor check: visible rows of real IPOs (scripts/audit-detection-floor.mjs checkD_intermediaryBankNames).
  const scopeCond = buildIpoScopeCondition(scope.ipoIds, 'm.ipo_id');
  const found = await db.execute(sql`
    SELECT m.id::text AS id, m.ipo_id::text AS "ipoId", i.slug, m.role::text AS role, m.name, m.normalized_name AS "normalizedName"
      FROM ipo_intermediaries m JOIN ipos i ON i.id = m.ipo_id
     WHERE m.role::text IN ('SPONSOR_BANK','ESCROW_BANK','PUBLIC_ISSUE_BANK') AND i.hidden_at IS NULL AND i.offering_type = 'IPO'
       ${scopeCond ? sql`AND ${scopeCond}` : sql``}
     ORDER BY i.slug, m.role, m.name`);
  const rows = found.rows as unknown as Array<BankNameRow & { normalizedName: string | null }>;
  const plan = planBankNameRepair(rows);
  const normalizedById = new Map(rows.map((r) => [r.id, r.normalizedName ?? '']));
  console.log(`db=${dbName} bank rows read: ${rows.length}, offending: ${plan.delete.length}`);

  const changes: RepairLedgerFieldChange[] = [];
  const touchedSlugs = new Set<string>();
  const touchedIpoIds = new Set<string>();
  let held = 0;
  let deleted = 0;
  let failed = 0;
  let vanished = 0;
  for (const r of plan.delete) {
    try {
      // Dry run and apply read the admin hold the same way, so a held IPO is listed as HELD, never as "would delete".
      await db.transaction(async (tx) => {
        if ((await lockAndReadListOwnership(tx as never, r.ipoId, 'ipo_intermediaries')).owned) {
          held++;
          console.log(`  ${r.slug} ${r.role} "${r.name}" -> HELD (admin-owned list, OD-107): left alone`);
          return;
        }
        console.log(`  ${r.slug} ${r.role} "${r.name}" -> ${APPLY ? 'delete' : 'would delete'} (${r.reason})`);
        if (!APPLY) return;
        const gone = await tx.execute(sql`DELETE FROM ipo_intermediaries WHERE id = ${r.id}::uuid AND name = ${r.name} RETURNING id`);
        if (gone.rows.length !== 1) {
          vanished++;
          console.log(`    row no longer there or renamed since the read: skipped`);
          return;
        }
        // Provenance is filed under role:rowKeyForName(name) (filing-persister.ts); an older row may be keyed by its stored normalized_name.
        const keys = [...new Set([rowKeyForName(r.name), normalizedById.get(r.id) || null].filter((k): k is string => !!k).map((k) => `${r.role}:${k}`))];
        if (keys.length > 0) {
          await tx.execute(sql`
            WITH gone AS (
              DELETE FROM field_sources
               WHERE ipo_id = ${r.ipoId}::uuid AND table_name = 'ipo_intermediaries' AND row_key = ANY(${sql.param(keys)}::text[])
              RETURNING *)
            INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
            SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${REASON} FROM gone g`);
        }
        deleted++;
        if (r.slug) touchedSlugs.add(r.slug);
        touchedIpoIds.add(r.ipoId);
        changes.push({ table: 'ipo_intermediaries', rowKey: r.id, field: '(row)', before: { role: r.role, name: r.name, slug: r.slug }, after: null });
      });
    } catch (e) {
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ slug: r.slug, id: r.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL_NAME} row failed`);
    }
  }

  // The ledger is written before the cache step, so a Redis failure after the deletes cannot lose the before-image.
  const stamp = new Date();
  const ledger = writeLedgerFile(`logs/${TOOL_NAME}-${stamp.getTime()}.json`, {
    tool: TOOL_NAME,
    mode: APPLY ? 'apply' : 'dry-run',
    generatedAt: stamp.toISOString(),
    changes,
    wouldDelete: plan.delete.map((r) => ({ slug: r.slug, role: r.role, name: r.name })),
  });
  console.log(`ledger: ${ledger}`);
  console.log(`RESULT read=${rows.length} offending=${plan.delete.length} deleted=${deleted} held=${held} vanished=${vanished} failed=${failed}${APPLY ? '' : ' (dry run, nothing written)'}`);

  if (touchedSlugs.size > 0) {
    const keys = [...touchedSlugs].flatMap((s) => [`ipo:detail:${s}`, `ipo:slug:${s}`]).concat([...touchedIpoIds].map((id) => `ipo-intermediaries:ipo:${id}`));
    const guard = guardCacheInvalidation({ dbName, toolName: TOOL_NAME, keys });
    if (!guard.blocked) {
      const redis = getRedisClient();
      for (const id of touchedIpoIds) await redis.del(`ipo-intermediaries:ipo:${id}`);
      await new CacheInvalidator(redis).invalidateAfterScrape('ALL', [...touchedSlugs]);
    }
  }
  process.exitCode = failed > 0 ? 2 : held > 0 || vanished > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
    .catch((e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL_NAME} crashed`);
      process.exitCode = 2;
    })
    .finally(() => setTimeout(() => process.exit(), 200).unref());
}
