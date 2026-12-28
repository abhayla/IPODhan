/**
 * Repair for row E-round1-wrong-values: peer rows whose name is a metric label are removed.
 *
 * Usage (from scraper/):
 *   npx tsx scripts/repair-peer-metric-names.ts --expect-db ipodhan_staging                        # dry run
 *   npx tsx scripts/repair-peer-metric-names.ts --expect-db ipodhan_staging --apply --slugs a,b
 * --apply writes only when the IPOs found are exactly the slugs named. Prod is refused without --allow-prod.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openRepairDb, queryCurrentDatabase, readExpectDbFlag, writeLedgerFile, type ExecuteLike } from './lib/repair-tool';
import { PeerCompanyRepository } from '../src/repositories/peer-company-repository';
import { isMetricLabelName } from '../src/services/peer-metric-name';

const TOOL = 'repair-peer-metric-names';
const SCRAPER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export type PeerRow = { id: string; ipoId: string; slug: string; companyName: string; normalizedName: string } & Record<string, unknown>;

/** The rows to remove, and why the run must stop when their IPOs are not the ones that were approved. */
export function planPeerRepair(rows: readonly PeerRow[], approved: readonly string[] | null) {
  const found = rows.filter((r) => isMetricLabelName(r.companyName));
  const foundSlugs = [...new Set(found.map((r) => r.slug))].sort();
  const stop =
    approved === null
      ? '--slugs <a,b> is required with --apply'
      : foundSlugs.join(',') !== [...approved].sort().join(',')
        ? `IPOs found (${foundSlugs.join(', ') || 'none'}) are not the approved ones (${approved.join(', ')})`
        : null;
  return { found, stop };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const expectDb = readExpectDbFlag(argv);
  const at = argv.indexOf('--slugs');
  const approved = at >= 0 && argv[at + 1] ? argv[at + 1].split(',').filter(Boolean) : null;
  if (!expectDb) {
    console.error(`${TOOL}: --expect-db <name> is required on every run.`);
    process.exit(1);
  }
  const actual = await queryCurrentDatabase(db as ExecuteLike);
  if (actual.toLowerCase() !== expectDb.toLowerCase()) {
    console.error(`${TOOL}: --expect-db said "${expectDb}" but the pool is on "${actual}". Nothing read or written.`);
    process.exit(1);
  }
  await openRepairDb(db as ExecuteLike, { apply, allowProd: argv.includes('--allow-prod'), toolName: TOOL });

  const res = await db.execute(sql`
    select p.id::text as id, p.ipo_id::text as "ipoId", i.slug, p.company_name as "companyName",
           p.normalized_name as "normalizedName", to_jsonb(p) as stored
      from peer_companies p join ipos i on i.id = p.ipo_id`);
  const { found, stop } = planPeerRepair((res as unknown as { rows: PeerRow[] }).rows, approved);
  console.log(`${TOOL}: "${actual}" - ${found.length} peer row(s) named as a metric label.`);
  for (const r of found) console.log(`  ${r.slug}: ${r.companyName}`);
  if (apply && stop) {
    console.error(`${TOOL}: STOPPED, nothing written: ${stop}.`);
    process.exit(1);
  }

  // The backup of the old rows is written before the delete.
  writeLedgerFile(path.join(SCRAPER_ROOT, 'evidence', `${TOOL}-${apply ? 'applied' : 'dryrun'}-${Date.now()}.json`), {
    tool: TOOL,
    mode: apply ? 'apply' : 'dry-run',
    generatedAt: new Date().toISOString(),
    database: actual,
    changes: found.map((r) => ({ table: 'peer_companies', rowKey: r.normalizedName, field: 'row', before: r.stored, after: null })),
  });
  if (apply) {
    const repo = new PeerCompanyRepository(db as never);
    for (const ipoId of new Set(found.map((r) => r.ipoId))) {
      const keys = found.filter((r) => r.ipoId === ipoId).map((r) => r.normalizedName);
      console.log(`  removed ${await repo.removeRows(ipoId, keys, TOOL)} of ${keys.length}`);
    }
  }
  console.log(apply ? `${TOOL}: APPLIED.` : `${TOOL}: DRY RUN, nothing written.`);
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`${TOOL}: failed`, error);
    process.exit(1);
  });
}
