/**
 * Repair for row E-sme-sub-zero: a category subscription stored as 0.00 that no share count backs
 * is blanked. It was a figure never read (the NSE-only fallback filled 0 before PR 2087; BSE filled
 * 0 for an empty cell) or a category the issue does not have. The decision is the live write door's
 * own `isUnstatedZero`. A real zero (shares offered or bid for the category) is kept.
 *
 * Usage (from scraper/):
 *   npx tsx scripts/repair-unread-category-zero.ts --expect-db ipodhan_staging            # dry run
 *   npx tsx scripts/repair-unread-category-zero.ts --expect-db ipodhan_staging --apply
 * Prod is refused without --allow-prod (openRepairDb).
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openRepairDb, queryCurrentDatabase, readExpectDbFlag, writeLedgerFile, type ExecuteLike } from './lib/repair-tool';
import { isUnstatedZero } from '../src/services/subscription-reading-rules';

const TOOL = 'repair-unread-category-zero';
const SCRAPER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** times, shares offered, shares bid columns of every category. */
export const CATEGORY_COLUMNS = [
  ['qib_subscription', 'qib_shares_offered', 'qib_shares_bid'],
  ['nii_subscription', 'nii_shares_offered', 'nii_shares_bid'],
  ['b_nii_subscription', 'b_nii_shares_offered', 'b_nii_shares_bid'],
  ['s_nii_subscription', 's_nii_shares_offered', 's_nii_shares_bid'],
  ['retail_subscription', 'retail_shares_offered', 'retail_shares_bid'],
  ['employee_subscription', 'employee_shares_offered', 'employee_shares_bid'],
] as const;

export type StoredRow = { id: string; ipoId: string; slug: string; segment: string | null } & Record<string, unknown>;

export interface CellFix {
  rowId: string;
  ipoId: string;
  slug: string;
  segment: string | null;
  column: string;
  before: unknown;
  /** the share-count columns blanked with it (a 0 offered is not a category either) */
  alsoBlanked: string[];
}

export function planZeroRepair(rows: readonly StoredRow[]): CellFix[] {
  return rows.flatMap((row) =>
    CATEGORY_COLUMNS.filter(([times, offered, bid]) => isUnstatedZero(row[times], row[offered], row[bid])).map(
      ([times, offered, bid]) => ({
        rowId: row.id,
        ipoId: row.ipoId,
        slug: row.slug,
        segment: row.segment,
        column: times,
        before: row[times],
        alsoBlanked: [offered, bid].filter((c) => row[c] !== null && row[c] !== undefined),
      })
    )
  );
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const expectDb = readExpectDbFlag(argv);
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

  const columns = CATEGORY_COLUMNS.flat().join(', s.');
  const anyZero = CATEGORY_COLUMNS.map(([times]) => `s.${times} = 0`).join(' or ');
  const res = await db.execute(
    sql.raw(`select s.id::text as id, s.ipo_id::text as "ipoId", i.slug, i.segment, s.${columns}
               from subscriptions s join ipos i on i.id = s.ipo_id
              where ${anyZero}
              order by s."timestamp"`)
  );
  const fixes = planZeroRepair((res as unknown as { rows: StoredRow[] }).rows);
  const count = (pick: (f: CellFix) => string) => new Set(fixes.map(pick)).size;
  console.log(
    `${TOOL}: "${actual}" - ${fixes.length} cell(s) on ${count((f) => f.rowId)} row(s) of ${count((f) => f.ipoId)} IPO(s), ` +
      `${new Set(fixes.filter((f) => f.segment === 'SME').map((f) => f.ipoId)).size} of them SME.`
  );
  for (const f of fixes) console.log(`  ${apply ? 'BLANK' : 'would blank'}: ${f.slug} row ${f.rowId} ${f.column}`);

  if (apply && fixes.length > 0) {
    await db.transaction(async (tx) => {
      for (const f of fixes) {
        const set = [f.column, ...f.alsoBlanked].map((c) => `${c} = null`).join(', ');
        await tx.execute(sql`update subscriptions set ${sql.raw(set)} where id = ${f.rowId}::uuid`);
      }
    });
  }

  writeLedgerFile(path.join(SCRAPER_ROOT, 'evidence', `${TOOL}-${apply ? 'applied' : 'dryrun'}-${Date.now()}.json`), {
    tool: TOOL,
    mode: apply ? 'apply' : 'dry-run',
    generatedAt: new Date().toISOString(),
    database: actual,
    changes: fixes.map((f) => ({ table: 'subscriptions', rowKey: f.rowId, field: f.column, before: f.before, after: null })),
  });
  console.log(apply ? `${TOOL}: APPLIED.` : `${TOOL}: DRY RUN - re-run with --apply to write.`);
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`${TOOL}: failed`, error);
    process.exit(1);
  });
}
