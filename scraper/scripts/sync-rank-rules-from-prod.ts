/**
 * Nightly check and repair: write_path_rank_rules on staging must equal prod (row E-W5b-nightly-diff, D3/D31).
 *
 * Prod is the one writable home of the rank table (coordinator ruling D31-clarification-20261218-prod-home). This tool
 * reads prod through a read-only pool and writes STAGING ONLY. There is no flag that writes prod.
 *
 *   npx tsx scripts/sync-rank-rules-from-prod.ts            # report only
 *   npx tsx scripts/sync-rank-rules-from-prod.ts --repair   # copy prod's rows to staging, then read staging again
 *
 * Env: PROD_DATABASE_URL (read-only), STAGING_DATABASE_URL (the only write target).
 * Last line is RANK_SYNC_VERDICT=<SAME|DIFFERENT|REPAIRED|UNMEASURED ...>. Exit: 0 SAME or REPAIRED, 3 DIFFERENT
 * (report mode), 1 UNMEASURED (prod unusable, wrong database, read or write failed).
 */
// repair-tool-exempt: 2026-12-18 writes only write_path_rank_rules on a pool that must report current_database() = ipodhan_staging; prod pool is read-only; openRepairDb has one pool
import '../../scripts/lib/alias-preflight-auto.mjs';
import { Pool } from 'pg';
import { configureUtcTimestampParsing } from '@ipodhan/shared';
import { pathToFileURL } from 'node:url';
import type { RankRuleRow } from '@ipodhan/shared/write-path';
import { planRankRuleSync } from '../src/services/rank-rule-sync.js';

configureUtcTimestampParsing();

const SELECT_ROWS = 'SELECT rule_set AS "ruleSet", field_group AS "fieldGroup", tiers, updated_at AS "updatedAt" FROM write_path_rank_rules ORDER BY rule_set, field_group';

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export async function readRows(q: Queryable): Promise<RankRuleRow[]> {
  return (await q.query(SELECT_ROWS)).rows as RankRuleRow[];
}

export async function currentDatabase(q: Queryable): Promise<string> {
  return String(((await q.query('SELECT current_database() AS name')).rows[0] as { name: string }).name);
}

// Copies the planned rows into staging in one transaction. updated_at is prod's, so both tables carry one version stamp.
export async function applyToStaging(client: Queryable, plan: ReturnType<typeof planRankRuleSync>): Promise<void> {
  await client.query('BEGIN');
  try {
    for (const row of plan.upserts) {
      await client.query(
        `INSERT INTO write_path_rank_rules (rule_set, field_group, tiers, updated_by, updated_at)
         VALUES ($1, $2, $3::jsonb, 'prod-sync', $4)
         ON CONFLICT (rule_set, field_group) DO UPDATE SET tiers = EXCLUDED.tiers, updated_by = 'prod-sync', updated_at = EXCLUDED.updated_at`,
        [row.ruleSet, row.fieldGroup, JSON.stringify(row.tiers), row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt],
      );
    }
    for (const d of plan.deletes) await client.query('DELETE FROM write_path_rank_rules WHERE rule_set = $1 AND field_group = $2', [d.ruleSet, d.fieldGroup]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

const unmeasured = (cause: string): number => {
  console.log(`RANK_SYNC_VERDICT=UNMEASURED cause=${cause}`);
  return 1;
};

export async function run(repair: boolean): Promise<number> {
  const prodUrl = process.env.PROD_DATABASE_URL;
  const stagingUrl = process.env.STAGING_DATABASE_URL;
  if (!prodUrl || !stagingUrl) return unmeasured('PROD_DATABASE_URL and STAGING_DATABASE_URL must both be set');
  const prodPool = new Pool({ connectionString: prodUrl, max: 1, options: '-c timezone=UTC -c default_transaction_read_only=on' });
  const stagingPool = new Pool({ connectionString: stagingUrl, max: 1, options: '-c timezone=UTC' });
  try {
    const [prodDb, stagingDb] = [await currentDatabase(prodPool), await currentDatabase(stagingPool)];
    console.log(`prod current_database()=${prodDb}; staging current_database()=${stagingDb}; mode=${repair ? 'REPAIR' : 'REPORT'}`);
    if (prodDb !== 'ipodhan') return unmeasured(`prod pool is "${prodDb}", expected ipodhan`);
    if (stagingDb !== 'ipodhan_staging') return unmeasured(`staging pool is "${stagingDb}", expected ipodhan_staging: refusing to read or write`);
    const tableOn = async (q: Queryable) => (await q.query("SELECT to_regclass('public.write_path_rank_rules') AS t")).rows[0] as { t: string | null };
    if (!(await tableOn(prodPool)).t) return unmeasured('prod table not deployed: write_path_rank_rules does not exist on prod yet (expected red until the prod train carries migration 20261218040000)');
    if (!(await tableOn(stagingPool)).t) return unmeasured('staging table not deployed: write_path_rank_rules does not exist on staging (deploy main to staging first)');
    const prodRows = await readRows(prodPool);
    const plan = planRankRuleSync(prodRows, await readRows(stagingPool));
    if (plan.stagingProblems.length) console.log(`staging table problems: ${plan.stagingProblems.join('; ')}`);
    if (plan.verdict === 'PROD_UNUSABLE') return unmeasured(`prod table is not usable, nothing copied: ${plan.prodProblems.join('; ')}`);
    for (const line of plan.differences) console.log(`DIFF ${line}`);
    if (plan.verdict === 'SAME') {
      console.log(`RANK_SYNC_VERDICT=SAME rows=${prodRows.length}`);
      return 0;
    }
    if (!repair) {
      console.log(`RANK_SYNC_VERDICT=DIFFERENT rows_to_copy=${plan.upserts.length} rows_to_delete=${plan.deletes.length}`);
      return 3;
    }
    const client = await stagingPool.connect();
    try {
      await applyToStaging(client, plan);
    } finally {
      client.release();
    }
    const after = planRankRuleSync(await readRows(prodPool), await readRows(stagingPool));
    if (after.verdict !== 'SAME') return unmeasured(`staging still differs after the copy: ${after.differences.join('; ')}`);
    console.log(`RANK_SYNC_VERDICT=REPAIRED rows_copied=${plan.upserts.length} rows_deleted=${plan.deletes.length}`);
    return 0;
  } catch (err) {
    const e = err as Error & { code?: string; cause?: { message?: string } };
    return unmeasured(`${e.message}${e.code ? ` code=${e.code}` : ''}${e.cause?.message ? ` cause=${e.cause.message}` : ''}`);
  } finally {
    await prodPool.end();
    await stagingPool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.includes('--repair')).then((code) => { process.exitCode = code; });
}
