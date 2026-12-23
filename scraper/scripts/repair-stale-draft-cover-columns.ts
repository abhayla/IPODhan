/**
 * Row A13: stored registrar / lead managers / objectives that a later document of the same IPO has
 * replaced. The live path is `filing-persister` (`cover-column-supersede`); this is its follow-up for
 * rows already stored.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-stale-draft-cover-columns.ts
 * Only registrar rows are applied; list candidates are printed for a reader to check.
 * Exit codes: 0 done or dry run complete; 1 a write failed or rows remain; 2 usage or guard refusal.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { REPAIR_TOOL, applyRegistrarRepair, findCoverRepairRows, planCoverRepair } from '../src/services/cover-column-repair.js';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { guardCacheInvalidation, openRepairDb, readExpectDbFlag } from './lib/repair-tool.js';

configureUtcTimestampParsing();

async function plan() {
  const rows = await findCoverRepairRows(db);
  const todo = rows.flatMap((row) => {
    const next = planCoverRepair(row);
    if (!next) return [];
    console.log(`${row.slug} ipos.${row.column} ${JSON.stringify(row.stored)} -> ${JSON.stringify(next.value)} (${next.document.docType})`);
    return [{ row, next }];
  });
  return { examined: rows.length, todo };
}

async function main(): Promise<number> {
  const apply = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${REPAIR_TOOL} ${apply ? 'APPLY' : 'DRY-RUN'}`);
  if (apply && !expectDb) {
    console.error(`${REPAIR_TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 2;
  }
  const { dbName } = await openRepairDb(db, { apply, allowProd: process.argv.includes('--allow-prod'), toolName: REPAIR_TOOL, expectDb });
  const { examined, todo } = await plan();
  const registrar = todo.filter((t) => t.row.column === 'registrar');
  console.log(`db=${dbName} document-sourced rows=${examined} registrar_to_change=${registrar.length} list_rows_to_check=${todo.length - registrar.length}`);
  if (!apply) return 0;

  const guard = guardCacheInvalidation({ dbName, toolName: REPAIR_TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] });
  if (guard.blocked) return 2;
  const redis = getRedisClient();
  let failed = 0;
  for (const { row, next } of registrar) {
    try {
      const out = await applyRegistrarRepair(db, redis, row, next);
      console.log(`${row.slug}: ${out}`);
      if (out === 'WRITTEN') await invalidateIPOCaches(redis, row.ipoId, row.slug);
    } catch (e) {
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      console.error(`${row.slug}: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    }
  }
  const after = (await plan()).todo.filter((t) => t.row.column === 'registrar').length;
  console.log(`failed=${failed} registrar rows still to change after=${after}`);
  return failed > 0 || after > 0 ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
    console.error(`${REPAIR_TOOL} crashed: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    process.exit(2);
  });
