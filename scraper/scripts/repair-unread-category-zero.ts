/**
 * Repair for row E-sme-sub-zero: a category subscription stored as 0.00 that no share count backs
 * is blanked ONLY when it is proven false (see `planZeroRepair`). It was a figure never read (the
 * NSE-only fallback filled 0 before PR 2087; BSE filled 0 for an empty cell). Candidates are the live
 * write door's own `isUnstatedZero`; a true zero early in bidding stays.
 *
 * Usage (from scraper/):
 *   npx tsx scripts/repair-unread-category-zero.ts --expect-db ipodhan_staging            # dry run
 *   npx tsx scripts/repair-unread-category-zero.ts --expect-db ipodhan_staging --apply
 * Options: --latest-only (only the reading readers see), --slugs=a,b (named IPOs), --out=<file.csv>
 * (every zero cell, one line each). Prod is refused without --allow-prod (openRepairDb).
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openRepairDb, queryCurrentDatabase, readExpectDbFlag, writeLedgerFile, type ExecuteLike } from './lib/repair-tool';
import { readerVisibleSubscription } from '@ipodhan/shared/utils/subscription-book';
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

export type StoredRow = {
  id: string; ipoId: string; slug: string; segment: string | null; status: string; exchanges: string[] | null;
  scope: string | null; /** reading time, IST */ at: string; /** sort key: newest is largest */ order: number;
  /** True for the one reading the page shows (see `loadReadings`). */ shown: boolean;
} & Record<string, unknown>;

export interface Cell {
  rowId: string;
  ipoId: string;
  slug: string;
  type: 'mainboard' | 'NSE SME' | 'BSE SME';
  state: 'open' | 'closed';
  at: string;
  column: string;
  before: unknown;
  /** True when this is the reading readers see. */
  latest: boolean;
  action: 'blank' | 'keep' | 'undecided';
  reason: string;
  /** the share-count columns blanked with it (a 0 offered is not a category either) */
  alsoBlanked: string[];
}

const MAIN = ['qib_subscription', 'nii_subscription', 'retail_subscription'] as const;
const positive = (v: unknown) => Number(v) > 0;
/**
 * A market maker holds at most 10% of an SME issue; its bids are in the total but in no stored category. Over a
 * book without the anchor portion that is at most about 0.14, so only a total above this cannot be the market maker.
 */
const MARKET_MAKER_CEILING = 0.15;

/**
 * Every stored 0.00 category with no share count behind it, and whether it is PROVEN false. A missing share count is
 * not proof: older readings stored none, and QIB is often truly 0.00 early in bidding. Two proofs:
 *  1. SME issue with no employee or shareholder quota on file (`other_quota`), QIB, NII and retail all 0.00, no
 *     other category above zero, and the total above what the market maker alone could bid. Nothing else can explain
 *     the total. Where an unstored category could (every mainboard issue: shareholder quotas are not stored; or an SME
 *     issue with such a quota) the cell is kept and listed as undecided.
 *  2. An earlier reading of the same IPO and the same book had this category above zero. Bids do not go back to zero.
 */
export function planZeroRepair(rows: readonly StoredRow[]): Cell[] {
  const ordered = [...rows].sort((a, b) => a.order - b.order);
  const seenPositive = new Set<string>();
  const cells: Cell[] = [];
  for (const row of ordered) {
    const contradiction =
      Number(row.total_subscription) > MARKET_MAKER_CEILING &&
      MAIN.every((c) => row[c] !== null && row[c] !== undefined && Number(row[c]) === 0) &&
      ![...CATEGORY_COLUMNS.map(([times]) => times), 'others_subscription'].some((c) => positive(row[c]));
    const unstoredCategory = row.segment !== 'SME' || Boolean(row.other_quota);
    for (const [times, offered, bid] of CATEGORY_COLUMNS) {
      const book = `${row.ipoId}|${row.scope ?? ''}|${times}`;
      if (positive(row[times])) seenPositive.add(book);
      if (!isUnstatedZero(row[times], row[offered], row[bid])) continue;
      const allZero = contradiction && (MAIN as readonly string[]).includes(times);
      const total = Number(row.total_subscription).toFixed(2);
      const [action, reason]: [Cell['action'], string] = seenPositive.has(book)
        ? ['blank', 'an earlier reading of the same book was above zero']
        : !allZero
          ? ['keep', 'no proof the zero is false']
          : unstoredCategory
            ? ['undecided', `total of ${total} may come from a category that is not stored`]
            : ['blank', `QIB NII and retail all 0.00 beside a total of ${total}`];
      cells.push({
        rowId: row.id,
        ipoId: row.ipoId,
        slug: row.slug,
        type: row.segment !== 'SME' ? 'mainboard' : row.exchanges?.includes('NSE') ? 'NSE SME' : 'BSE SME',
        state: row.status === 'OPEN' || row.status === 'UPCOMING' ? 'open' : 'closed',
        at: row.at,
        column: times,
        before: row[times],
        latest: row.shown,
        action,
        reason,
        alsoBlanked: [offered, bid].filter((c) => row[c] !== null && row[c] !== undefined),
      });
    }
  }
  // bNII and sNII are parts of NII: beside a false NII zero, their own zeros are not proven either way.
  const falseNii = new Set(cells.filter((c) => c.action === 'blank' && c.column === 'nii_subscription').map((c) => c.rowId));
  for (const c of cells) {
    if (c.action !== 'keep' || !falseNii.has(c.rowId) || !/^[bs]_nii_/.test(c.column)) continue;
    c.action = 'undecided';
    c.reason = 'part of an NII zero proven false';
  }
  return cells;
}

export function selectCells(cells: readonly Cell[], only: { latestOnly?: boolean; slugs?: readonly string[] }): Cell[] {
  return cells.filter((c) => (!only.latestOnly || c.latest) && (!only.slugs?.length || only.slugs.includes(c.slug)));
}

export function summarizeByIpo(cells: readonly Cell[]) {
  const bySlug = new Map<string, { slug: string; type: string; state: string; blank: number; blankInLatest: number; kept: number; undecided: number }>();
  for (const c of cells) {
    const s = bySlug.get(c.slug) ?? { slug: c.slug, type: c.type, state: c.state, blank: 0, blankInLatest: 0, kept: 0, undecided: 0 };
    if (c.action === 'keep') s.kept++;
    else if (c.action === 'undecided') s.undecided++;
    else {
      s.blank++;
      if (c.latest) s.blankInLatest++;
    }
    bySlug.set(c.slug, s);
  }
  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

export function toCsv(cells: readonly Cell[]): string {
  const head = 'ipo,type,state,reading_time_ist,category,old_value,latest_reading,action,reason,reading_id';
  const lines = cells.map((c) => [c.slug, c.type, c.state, c.at, c.column, c.before, c.latest ? 'yes' : 'no', c.action, c.reason, c.rowId].join(','));
  return [head, ...lines].join('\n') + '\n';
}

/**
 * Every reading of an IPO that has any zero (the proofs need the history). `shown` is the reading the page shows:
 * the newest one `readerVisibleSubscription` lets through, in the page's own order.
 */
export async function loadReadings(db: ExecuteLike): Promise<StoredRow[]> {
  const columns = sql.raw(CATEGORY_COLUMNS.flat().map((c) => `subscriptions.${c}`).join(', '));
  const anyZero = sql.raw(CATEGORY_COLUMNS.map(([times]) => `z.${times} = 0`).join(' or '));
  const visible = readerVisibleSubscription();
  const res = await db.execute(sql`
    select subscriptions.id::text as id, subscriptions.ipo_id::text as "ipoId", i.slug, i.segment::text as segment,
           i.status::text as status, i.listing_exchanges as exchanges,
           (exists (select 1 from ipo_details d where d.ipo_id = i.id and d.employee_shares_offered > 0)
             or exists (select 1 from ipo_reservation r where r.ipo_id = i.id and r.category in ('EMPLOYEE', 'SHAREHOLDER'))) as other_quota,
           subscriptions.scope::text as scope, subscriptions.total_subscription, subscriptions.others_subscription,
           to_char((subscriptions."timestamp" at time zone 'UTC') at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') as at,
           extract(epoch from subscriptions."timestamp")::float8 as "order",
           (${visible}) and row_number() over (
             partition by subscriptions.ipo_id
             order by (${visible}) desc, subscriptions."timestamp" desc, subscriptions.total_subscription desc, subscriptions.id desc
           ) = 1 as shown,
           ${columns}
      from subscriptions join ipos i on i.id = subscriptions.ipo_id
     where subscriptions.ipo_id in (select z.ipo_id from subscriptions z where ${anyZero})
     order by subscriptions."timestamp", subscriptions.id`);
  return (res as unknown as { rows: StoredRow[] }).rows;
}

const flagValue = (argv: readonly string[], name: string) => argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);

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

  const slugs = flagValue(argv, '--slugs')?.split(',').filter(Boolean);
  const latestOnly = argv.includes('--latest-only');
  const cells = selectCells(planZeroRepair(await loadReadings(db as ExecuteLike)), { latestOnly, slugs });
  const fixes = cells.filter((c) => c.action === 'blank');
  const summary = summarizeByIpo(cells);
  const out = flagValue(argv, '--out') ?? path.join(SCRAPER_ROOT, 'evidence', `${TOOL}-${Date.now()}.csv`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, toCsv(cells));
  console.log(`scope: ${latestOnly ? 'latest reading only' : 'every reading'}${slugs?.length ? `, ${slugs.length} named IPO(s)` : ''}`);
  for (const s of summary) console.log(`  ${s.slug} [${s.type}, ${s.state}]: ${s.blank} to blank (${s.blankInLatest} in the latest reading), ${s.kept} kept, ${s.undecided} undecided`);
  const ipos = summary.filter((s) => s.blank > 0);
  console.log(
    `${TOOL}: "${actual}" - ${fixes.length} cell(s) to blank on ${new Set(fixes.map((f) => f.rowId)).size} reading(s) of ${ipos.length} IPO(s), ` +
      `${ipos.filter((s) => s.type !== 'mainboard').length} of them SME; ${fixes.filter((f) => f.latest).length} in the latest reading; ` +
      `${cells.filter((c) => c.action === 'keep').length} zero(s) kept for lack of proof, ${cells.filter((c) => c.action === 'undecided').length} undecided. Full list: ${out}`
  );

  if (apply && fixes.length > 0) {
    await db.transaction(async (tx) => {
      for (const f of fixes) {
        const set = [f.column, ...f.alsoBlanked].map((c) => `${c} = null`).join(', ');
        // Only while the cell is still 0: a figure written since the read is left alone.
        await tx.execute(sql`update subscriptions set ${sql.raw(set)} where id = ${f.rowId}::uuid and ${sql.raw(f.column)} = 0`);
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
  // Exit only once stdout is drained: an immediate exit cut a long list off in the Actions log (26 Dec 2026).
  process.stdout.write('', () => process.exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`${TOOL}: failed`, error);
    process.exit(1);
  });
}
