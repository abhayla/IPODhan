/**
 * E-cg-fill-structure / D94: what the Chittorgarh page may write over what is stored. One pure decision for
 * the live cycle and the first fill (OD-187).
 *
 * Rules: a blank is filled; a value this job wrote itself follows the page when the page changes; anything
 * else (exchange, document, admin, unknown) is kept, and a value a document also printed is no longer this job's.
 * A group whose stored numbers disagree with the page is not written. Share counts that are read together are
 * also not written beside a stored count the page cannot confirm, and this job's own counts of such a group are
 * cleared, so two sources are never shown as figures that do not add up. A value this job wrote is cleared when the
 * page stops printing it, and a number a document was refused is never written. A page on another offer total than
 * our document's keeps only the counts our own filing prints on their row (OD-306).
 */
import { newFieldForDoorKey } from '@ipodhan/shared/write-path';
import { pickCompanyWebsite, type CgIssueStructure, type CgReservationRow } from '../scrapers/chittorgarh-detail-issue-structure.js';
import type { CgSeller, CgSellers } from '../scrapers/chittorgarh-detail-sellers.js';
import { planSellersFill, type StoredSellerRow } from './chittorgarh-sellers-plan.js';
import { wasRefused, type RefusedNumber } from './chittorgarh-document-refusals.js';
import { shareCountProven, type FilingPages, type ShareCountField } from './chittorgarh-filing-proof.js';
import { proveDotsReservation, type DotsContext } from './chittorgarh-dots-reservation.js';
import { proveShareCounts } from './chittorgarh-share-count-proof.js';

export interface Objective {
  serial?: number;
  sno?: number;
  description: string;
  amount: number | null;
}

export interface StoredReservationRow {
  id: string;
  category: string;
  shares: number | null;
  maxAllottees: number | null;
}

/**
 * Why a refund or credit date read from Chittorgarh cannot be right (on or before the close date, or before
 * allotment), else null. Both readers of the page refuse it with the new-field switch off too, so it never
 * replaces a good stored date (E-late-chittorgarh-date). The rest of the date order stays with the switch (D50).
 */
export function impossibleTimetableDate(
  column: 'initiationOfRefundsDate' | 'creditOfSharesDate',
  value: unknown,
  ipo: { closeDate?: string | null; allotmentDate?: string | null }
): string | null {
  if (typeof value !== 'string') return null;
  const bounds = { closeDate: ipo.closeDate ?? null, allotmentDate: ipo.allotmentDate ?? null };
  const found = newFieldForDoorKey(column)!.check(value, bounds);
  return found.length ? found.map((issue) => issue.message).join('; ') : null;
}

export interface StoredStructure {
  ipos: { objectives: Objective[] | null; companyName: string; companyWebsite: string | null; closeDate?: string | null; allotmentDate?: string | null };
  details: Record<string, unknown> | null;
  /** The valuation row the IPO page reads (PROSPECTUS first), if any. */
  valuation: ({ pricingEvent: string } & Record<string, unknown>) | null;
  reservation: StoredReservationRow[];
  /** What documents printed (`document_field_receipts`); valuation receipts of the row above only. */
  receipts?: ReadonlyArray<{ table: string; field: string; value: string | null; docType?: string; isActive?: boolean }>;
  sellers?: StoredSellerRow[];
  /** Figures a document check refused and no later read accepted. */
  refusals?: readonly RefusedNumber[];
}

/** What this job wrote last for a column: the stored value is ours only while it still equals it. */
export type LastWritten = (table: string, field: string) => unknown;

export interface ColumnPlan {
  ipos: Record<string, unknown>;
  ipo_details: Record<string, unknown>;
  ipo_valuation: Record<string, unknown>;
  pricingEvent: string;
  /** The whole reservation set, when the table is empty or holds exactly what this job wrote. */
  reservationSet: CgReservationRow[] | null;
  /** Max allottees onto another source's rows whose share count matches the page; null takes this job's back. */
  reservationAllottees: Array<{ id: string; category: string; maxAllottees: number | null }>;
  /** The whole selling-shareholder list, when it adds up to the offer for sale. */
  sellerSet: CgSeller[] | null;
  /** Serials of the objective lines whose amount this plan fills. */
  objectiveSerials: number[];
  /** Groups left alone because a stored figure disagrees with the page. */
  disagreements: string[];
  /** Why a page count was withheld for another offer total, by column (OD-306(2)). */
  withheld: Record<string, string>;
}

const blank = (v: unknown): boolean => v === null || v === undefined || v === '';
const same = (a: unknown, b: unknown): boolean => String(a) === String(b);
const sameFigure = (a: unknown, b: unknown): boolean => same(a, b) || (!blank(a) && !blank(b) && Number(a) === Number(b));

const documentPrinted = (stored: StoredStructure, table: string, field: string, value: unknown): boolean =>
  (stored.receipts ?? []).some((r) => r.table === table && r.field === field && sameFigure(r.value, value));

/** A stored value this job wrote and no document has printed since. */
const isMine = (stored: StoredStructure, last: LastWritten, table: string, field: string, value: unknown): boolean =>
  !blank(value) && same(value, last(table, field)) && !documentPrinted(stored, table, field, value);

export const reservationFingerprint = (rows: readonly StoredReservationRow[]): string =>
  rows.map((r) => r.id).sort().join(',');

interface Group {
  name: string;
  table: 'ipo_details' | 'ipo_valuation';
  row: Record<string, unknown> | null;
  /** Counts shown side by side that must add up: never beside one the page cannot confirm. */
  addsUp?: boolean;
  /** column -> page value (null = the page prints none). `figure` columns must agree with the page. */
  columns: Array<{ column: string; value: unknown; figure: boolean; olderColumn?: string }>;
}

function planGroup(group: Group, stored: StoredStructure, last: LastWritten, plan: ColumnPlan): void {
  const absent = (v: unknown) => v === null || v === undefined;
  const cells = group.columns.map((c) => {
    const own = group.row?.[c.column];
    // An older row carries the figure only under the column's earlier name; the page prefers the newer one.
    const held = blank(own) && c.olderColumn ? group.row?.[c.olderColumn] : own;
    const refused = wasRefused(stored.refusals, [group.table], [c.column], c.value);
    return { ...c, held, refused, value: refused ? null : c.value, mine: isMine(stored, last, group.table, c.column, own) };
  });
  const clash = cells.find((c) => c.figure && !absent(c.value) && !blank(c.held) && !same(c.held, c.value) && !c.mine);
  const unconfirmed = group.addsUp ? cells.find((c) => absent(c.value) && !blank(c.held) && !c.mine) : undefined;
  const refused = group.addsUp ? cells.find((c) => c.refused) : undefined;
  const bad = clash ?? unconfirmed ?? refused;
  const writes: Record<string, unknown> = {};
  if (bad) plan.disagreements.push(`${group.name}: stored ${bad.column} ${String(bad.held)}, page ${String(bad.value)}`);
  for (const c of cells) {
    if (c.mine) {
      // Ours follows the page: gone when the page stops printing it or the group cannot be shown whole.
      if (absent(c.value) || (bad && (group.addsUp || !same(c.held, c.value)))) writes[c.column] = null;
      else if (!same(c.held, c.value)) writes[c.column] = c.value;
    } else if (!bad && !absent(c.value) && blank(c.held)) writes[c.column] = c.value;
  }
  Object.assign(plan[group.table], writes);
}

/**
 * D103: the page's share counts are estimates until allotment and can contradict the RHP (Apar). D104: one is written
 * only when the IPO's own filing prints the same number on that field's row; otherwise this job's earlier count is
 * taken back. One line per column. The reservation rows are share counts too and stay withheld; max applicants on
 * another writer's rows are not share counts. D106: a category count the filing prints as [●] passes on the
 * checks in `proveDotsReservation` instead.
 */
const WITHHELD_SHARE_COUNTS = [
  ['ipo_valuation', 'totalSharesAtCap'],
  ['ipo_valuation', 'freshSharesAtCap'],
  ['ipo_valuation', 'ofsShares'],
  ['ipo_details', 'sharesPreIssue'],
  ['ipo_details', 'sharesPostIssue'],
  ['ipo_details', 'qibSharesOffered'],
  ['ipo_details', 'niiSharesOffered'],
  ['ipo_details', 'retailSharesOffered'],
  ['ipo_details', 'employeeSharesOffered'],
  ['ipo_details', 'marketMakerShares'],
] as const;

function withholdShareCounts(
  stored: StoredStructure,
  last: LastWritten,
  plan: ColumnPlan,
  pages: FilingPages,
  dots: ReadonlyMap<string, number>
): void {
  for (const [table, column] of WITHHELD_SHARE_COUNTS) {
    const next = plan[table][column];
    const own = (table === 'ipo_details' ? stored.details : stored.valuation)?.[column];
    const mine = isMine(stored, last, table, column, own);
    const proven = (value: unknown) =>
      !blank(value) && (dots.get(column) === Number(value) || shareCountProven(pages, column, Number(value)));
    // The page stopped printing our own count: it still goes, as before.
    if (next === null && mine) continue;
    if (next !== null && proven(next)) continue;
    delete plan[table][column];
    if (mine && !proven(own)) plan[table][column] = null;
  }
  const ownRows = stored.reservation.length > 0 && last('ipo_reservation', 'rows') === reservationFingerprint(stored.reservation);
  plan.reservationSet = ownRows ? [] : null;
}

const words = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Long enough that a shared opening is the same line, not two "Funding ..." lines. */
const PREFIX_MATCH_CHARS = 40;

function sameLine(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (x === '' || y === '') return false;
  if (x === y) return true;
  const short = x.length <= y.length ? x : y;
  return short.length >= PREFIX_MATCH_CHARS && (x.startsWith(short) && y.startsWith(short));
}

const RUPEES_PER_CRORE = 1e7;
/** Amounts are printed to 0.01 crore; 1% covers that and the site's rounding of the issue. */
const FRESH_ISSUE_SLACK = 0.01;

/**
 * The amounts must add up to the fresh issue: either the page's whole table (issue expenses included) or,
 * once every one of our lines has an amount, our own lines. Neither may exceed it.
 */
function addsUpToFreshIssue(page: CgIssueStructure, lines: readonly Objective[], freshCrore: number): boolean {
  const slack = freshCrore * FRESH_ISSUE_SLACK;
  const near = (total: number) => Math.abs(total - freshCrore) <= slack;
  const ours = lines.reduce((n, l) => n + (Number(l.amount) || 0), 0);
  if (ours > freshCrore + slack) return false;
  return near(page.objectAmounts.reduce((n, o) => n + o.amountCrore, 0)) || (lines.every((l) => !blank(l.amount)) && near(ours));
}

/** The page's amount goes onto the document's own line; the page's wording is never stored (copyright). */
function planObjectives(
  page: CgIssueStructure,
  held: StoredStructure,
  freshRupees: unknown,
  last: LastWritten,
  plan: ColumnPlan
): void {
  const stored = held.ipos.objectives;
  if (!stored?.length) return;
  const freshCrore = Number(freshRupees) / RUPEES_PER_CRORE;
  const mine = last('ipos', 'objectivesAmount') as { json?: string; serials: number[] } | undefined;
  const ours = mine && mine.json === JSON.stringify(stored) ? new Set(mine.serials) : new Set<number>();
  const serials: number[] = [];
  let added = false;
  const cleared = new Set<number>();
  const next = stored.map((line, index) => {
    const serial = line.serial ?? line.sno ?? index + 1;
    // An amount a document has printed since this job wrote it is the document's.
    const printed = !blank(line.amount) && (held.receipts ?? []).some(
      (r) => r.table === 'ipos' && r.field === 'objectives' && new RegExp(`"amount"\\s*:\\s*"?${String(line.amount).replace('.', '\\.')}(\\.0+)?"?\\s*[,}]`).test(r.value ?? '')
    );
    if (!blank(line.amount) && (!ours.has(serial) || printed)) return line;
    const matches = page.objectAmounts.filter((o) => sameLine(o.description, line.description));
    const lookalikes = stored.filter((other) => sameLine(other.description, line.description));
    if (matches.length !== 1 || lookalikes.length !== 1 || wasRefused(held.refusals, ['ipos'], ['objectives'], matches[0].amountCrore)) {
      if (blank(line.amount)) return line;
      // Ours, and the page no longer prints it.
      cleared.add(serial);
      return { ...line, amount: null };
    }
    serials.push(serial);
    if (line.amount === matches[0].amountCrore) return line;
    added = true;
    return { ...line, amount: matches[0].amountCrore };
  });
  if (!added && cleared.size === 0) return;
  if (added && (!(freshCrore > 0) || !addsUpToFreshIssue(page, next, freshCrore))) {
    plan.disagreements.push(`objects: the amounts do not add up to the fresh issue ${freshCrore > 0 ? freshCrore : 'unknown'}`);
    // Nothing new is written; an amount of ours that the page stopped printing is still taken back.
    if (cleared.size === 0) return;
    plan.ipos.objectives = stored.map((line, index) => (cleared.has(line.serial ?? line.sno ?? index + 1) ? { ...line, amount: null } : line));
    plan.objectiveSerials = [...ours].filter((serial) => !cleared.has(serial));
    return;
  }
  plan.ipos.objectives = next;
  plan.objectiveSerials = serials;
}

const CATEGORY_COLUMN: ReadonlyArray<[category: string, column: string]> = [
  ['QIB', 'qibSharesOffered'],
  ['NII', 'niiSharesOffered'],
  ['RETAIL', 'retailSharesOffered'],
  ['EMPLOYEE', 'employeeSharesOffered'],
];

function planReservation(page: CgIssueStructure, stored: StoredStructure, last: LastWritten, plan: ColumnPlan): void {
  const rows = stored.reservation;
  const ours = rows.length > 0 && last('ipo_reservation', 'rows') === reservationFingerprint(rows);
  const refused = CATEGORY_COLUMN.some(([category, column]) =>
    page.reservation.some((p) => p.category === category && wasRefused(stored.refusals, ['ipo_details'], [column], p.shares))
  );
  const printed = refused ? [] : page.reservation;
  if (rows.length === 0 || ours) {
    const unchanged =
      rows.length === printed.length &&
      printed.every((p) => rows.some((r) => r.category === p.category && r.shares === p.shares && r.maxAllottees === p.maxAllottees));
    if (!unchanged) plan.reservationSet = printed;
    return;
  }
  for (const row of rows) {
    const p = printed.find((r) => r.category === row.category);
    const allottees = p && p.shares === row.shares ? p.maxAllottees : null;
    const mine = row.maxAllottees !== null && same(row.maxAllottees, last('ipo_reservation', `maxAllottees:${row.category}`));
    if ((row.maxAllottees === null && allottees !== null) || (mine && row.maxAllottees !== allottees)) {
      plan.reservationAllottees.push({ id: row.id, category: row.category, maxAllottees: allottees });
    }
  }
}

/** A few shares of rounding between a cover page and a table. */
const OFFER_SLACK = 10;

/**
 * The offer figure our own document prints, when the page's differs from it; else null. Where a total was read, the
 * newest total read decides: an agreeing fresh count says nothing about an offer for sale. Only when nothing is
 * offered for sale does a prospectus fresh count that agrees outrank an older filing's total. `sharesAtCap`,
 * the fresh count under its earlier name, is held against the page's fresh count only when no total was read. A
 * draft's figure is not held against the page: the offer may have been resized since.
 */
function documentOfferClash(page: CgIssueStructure, stored: StoredStructure): number | 'two totals' | null {
  if (page.totalShares === null) return null;
  if (prospectusFreshAgrees(page, stored)) return null;
  const filed = filedOfferTotal(stored);
  if (filed !== null) {
    if (filed.total === null) return 'two totals';
    return Math.abs(filed.total - page.totalShares) <= OFFER_SLACK ? null : filed.total;
  }
  const fresh = (stored.receipts ?? [])
    .filter((r) => r.table === 'ipo_valuation' && r.field === 'sharesAtCap' && r.docType !== 'DRHP' && Number(r.value) > 0)
    .map((r) => Number(r.value));
  const pageFresh = page.freshShares ?? page.totalShares;
  return fresh.length === 0 || fresh.some((v) => Math.abs(v - pageFresh) <= OFFER_SLACK) ? null : fresh[0];
}

/** The prospectus gives no total, its fresh count is the page's, and nothing is offered for sale. */
function prospectusFreshAgrees(page: CgIssueStructure, stored: StoredStructure): boolean {
  // An unread split is not "nothing for sale": the parser gives null when the page's own figures do not add up.
  if (page.freshShares === null || page.ofsShares !== 0) return false;
  if ((stored.receipts ?? []).some((r) => r.table === 'ipo_valuation' && r.field === 'ofsShares' && r.docType !== 'DRHP' && Number(r.value) > 0)) return false;
  const read = (stored.receipts ?? []).filter((r) => r.table === 'ipo_valuation' && r.docType === 'PROSPECTUS' && Number(r.value) > 0);
  if (read.some((r) => r.field === 'totalSharesAtCap')) return false;
  const pageFresh = page.freshShares;
  const fresh = read.filter((r) => r.field === 'sharesAtCap' || r.field === 'freshSharesAtCap');
  return fresh.length > 0 && fresh.every((r) => Math.abs(Number(r.value) - pageFresh) <= OFFER_SLACK);
}

/**
 * The offer total the newest filing prints: the prospectus's, else the RHP's, else another final document's. Two
 * reads of that filing type with different totals give no number (`total: null`): which is right is not known.
 * A superseded document counts only when no current one of its kind gave a total.
 */
function filedOfferTotal(stored: StoredStructure): { total: number | null } | null {
  const read = (stored.receipts ?? []).filter(
    (r) => r.table === 'ipo_valuation' && r.field === 'totalSharesAtCap' && r.docType !== 'DRHP' && Number(r.value) > 0
  );
  const current = read.filter((r) => r.isActive !== false);
  const totals = current.length > 0 ? current : read;
  const newest = totals.find((r) => r.docType === 'PROSPECTUS') ?? totals.find((r) => r.docType === 'RHP') ?? totals[0];
  if (!newest) return null;
  const figures = totals.filter((r) => r.docType === newest.docType).map((r) => Number(r.value));
  return { total: Math.max(...figures) - Math.min(...figures) <= OFFER_SLACK ? figures[0] : null };
}

/** The counts that are parts of the offer: together they may not exceed its total. */
const OFFER_PARTS = [...CATEGORY_COLUMN.map(([, column]) => column), 'marketMakerShares'];

/**
 * OD-306(2): what of a page on another offer size than our document may still be used. A share count stays only when
 * this IPO's newest filing prints the same number on that count's own row, no stored filing text prints another
 * number there, no correction notice is unchecked, and the parts shown together fit the filing's total. Everything
 * else that hangs on the page's total is left out, with its reason.
 */
function pageOnAnotherOffer(
  source: CgIssueStructure,
  stored: StoredStructure,
  last: LastWritten,
  filingPages: FilingPages,
  newestFiling: FilingPages,
  noticeUnchecked: boolean
): { page: CgIssueStructure; withheld: Record<string, string> } {
  const withheld: Record<string, string> = {};
  const kept = new Map<string, number>();
  const offeredAs = new Map(CATEGORY_COLUMN);
  const counts: Array<[column: ShareCountField, value: number | null]> = [
    ['sharesPostIssue', source.sharesPostIssue],
    ['marketMakerShares', source.marketMakerShares],
    ...source.reservation.flatMap((r): Array<[ShareCountField, number | null]> => {
      const column = offeredAs.get(r.category) as ShareCountField | undefined;
      return column ? [[column, r.shares]] : [];
    }),
  ];
  for (const [column, value] of counts) {
    if (value === null) continue;
    if (noticeUnchecked) withheld[column] = 'a correction notice is on file and not checked';
    else if (!shareCountProven(newestFiling, column, value)) withheld[column] = 'the newest filing does not print it on its row';
    else if (!shareCountProven(filingPages, column, value)) withheld[column] = 'another filing prints a different number on its row';
    else kept.set(column, value);
  }
  const total = filedOfferTotal(stored)?.total ?? null;
  const shown = OFFER_PARTS.reduce((sum, column) => {
    const own = stored.details?.[column];
    const held = !blank(own) && !isMine(stored, last, 'ipo_details', column, own) ? Number(own) : (kept.get(column) ?? 0);
    return sum + held;
  }, 0);
  if (total === null || shown > total) {
    for (const column of OFFER_PARTS) {
      if (!kept.delete(column)) continue;
      withheld[column] = total === null ? "the filing's offer total is not read, or is read two ways" : `the parts would add to more than the filing's offer of ${total} shares`;
    }
  }
  return {
    page: {
      ...source,
      sharesPostIssue: kept.get('sharesPostIssue') ?? null,
      marketMakerShares: kept.get('marketMakerShares') ?? null,
      // The page's applicant counts hang on its own total, so they do not come with a kept share count.
      reservation: source.reservation.flatMap((r) => (kept.has(offeredAs.get(r.category) ?? '') ? [{ ...r, maxAllottees: null }] : [])),
    },
    withheld,
  };
}

/** The first share count another writer stored that is not the page's, else null. */
function otherWritersCount(page: CgIssueStructure, stored: StoredStructure, last: LastWritten): string | null {
  const counts: Array<[table: 'ipo_details' | 'ipo_valuation', column: string, value: number, olderColumn?: string]> = [
    ['ipo_details', 'sharesPreIssue', page.sharesPreIssue ?? 0],
    ['ipo_details', 'sharesPostIssue', page.sharesPostIssue ?? 0],
    ['ipo_valuation', 'totalSharesAtCap', page.totalShares ?? 0],
    ['ipo_valuation', 'freshSharesAtCap', page.freshShares ?? 0, 'sharesAtCap'],
    ['ipo_valuation', 'ofsShares', page.ofsShares ?? 0],
  ];
  for (const [table, column, value, olderColumn] of counts) {
    const row = table === 'ipo_details' ? stored.details : stored.valuation;
    const own = row?.[column];
    const held = blank(own) && olderColumn ? row?.[olderColumn] : own;
    if (!blank(held) && Number(held) !== value && !isMine(stored, last, table, column, own)) return `${column} ${String(held)}`;
  }
  return null;
}

export function planIssueStructureFill(
  source: CgIssueStructure,
  stored: StoredStructure,
  last: LastWritten,
  sellers: CgSellers = { sellers: [], refused: [] },
  filingPages: FilingPages = [],
  dots: DotsContext | null = null,
  newestFiling: FilingPages = []
): ColumnPlan {
  const pricingEvent = stored.valuation?.pricingEvent ?? 'PRICE_BAND_AD';
  const plan: ColumnPlan = {
    ipos: {}, ipo_details: {}, ipo_valuation: {}, pricingEvent,
    reservationSet: null, reservationAllottees: [], sellerSet: null, objectiveSerials: [], disagreements: [], withheld: {},
  };
  // A page on another offer size than our document's keeps only the counts our own filing prints; the fill's other
  // earlier ones are taken back. The pre-issue count does not depend on the offer.
  const clash = documentOfferClash(source, stored);
  let page = source;
  if (clash !== null) {
    const ours = clash === 'two totals' ? 'two different offer totals' : `an offer of ${clash} shares`;
    plan.disagreements.push(`share counts: our document prints ${ours}, the page ${source.totalShares}`);
    // An unknown notice state counts as unchecked.
    const onOffer = pageOnAnotherOffer(source, stored, last, filingPages, newestFiling, dots?.uncheckedCorrigendum !== false);
    page = onOffer.page;
    plan.withheld = onOffer.withheld;
    for (const [column, reason] of Object.entries(onOffer.withheld)) plan.disagreements.push(`share counts: ${column} withheld, ${reason}`);
  }
  const figure = (column: string, value: unknown) => ({ column, value, figure: true });
  const text = (column: string, value: unknown) => ({ column, value, figure: false });
  const offered = new Map(page.reservation.map((r) => [r.category, r]));
  const groups: Group[] = [
    {
      name: 'issue size in shares', table: 'ipo_valuation', row: stored.valuation, addsUp: true,
      columns: [
        figure('totalSharesAtCap', page.totalShares),
        { ...figure('freshSharesAtCap', page.freshShares), olderColumn: 'sharesAtCap' },
        figure('ofsShares', page.ofsShares),
      ],
    },
    {
      name: 'shares before and after', table: 'ipo_details', row: stored.details, addsUp: true,
      columns: [figure('sharesPreIssue', page.sharesPreIssue), figure('sharesPostIssue', page.sharesPostIssue)],
    },
    {
      name: 'reservation', table: 'ipo_details', row: stored.details,
      columns: [
        ...CATEGORY_COLUMN.map(([category, column]) => figure(column, offered.get(category)?.shares ?? null)),
        figure('retailMaxAllottees', offered.get('RETAIL')?.maxAllottees ?? null),
      ],
    },
    {
      name: 'market maker', table: 'ipo_details', row: stored.details,
      columns: [figure('marketMakerShares', page.marketMakerShares), text('marketMakerName', page.marketMakerName)],
    },
    // Each date stands alone: one is never derived from another.
    { name: 'refund date', table: 'ipo_details', row: stored.details, columns: [text('initiationOfRefundsDate', page.refundDate)] },
    { name: 'credit date', table: 'ipo_details', row: stored.details, columns: [text('creditOfSharesDate', page.creditDate)] },
  ];
  for (const group of groups) planGroup(group, stored, last, plan);

  const website = pickCompanyWebsite(page.websites, stored.ipos.companyName);
  const held = stored.ipos.companyWebsite;
  const refusedSite = wasRefused(stored.refusals, ['ipos'], ['companyWebsite'], website);
  const next = refusedSite ? null : website;
  if (next && blank(held)) plan.ipos.companyWebsite = next;
  else if (held !== next && isMine(stored, last, 'ipos', 'companyWebsite', held)) plan.ipos.companyWebsite = next;
  planObjectives(page, stored, stored.details?.freshIssue, last, plan);
  planReservation(page, stored, last, plan);
  const proof = clash === null && dots?.printedBlank ? proveDotsReservation(page, dots, filingPages) : null;
  if (proof && 'refused' in proof) plan.disagreements.push(`share counts the filing leaves blank: ${proof.refused}`);
  // A corrigendum can revise any count the filing prints, so neither the filing's number (D104) nor the dots
  // checks prove one while it is unchecked.
  const revised = dots?.uncheckedCorrigendum === true;
  if (revised) plan.disagreements.push('share counts: a corrigendum is on file and not checked');
  // D108: counts the filing does not print, where the page's figures prove each other.
  const filedSize = (stored.receipts ?? [])
    .filter((r) => r.table === 'ipos' && r.field === 'issueSize' && r.docType !== 'DRHP' && Number(r.value) > 0)
    .map((r) => Number(r.value));
  let counts = dots && clash === null && !revised ? proveShareCounts(source, dots, filingPages, filedSize) : null;
  // The five counts are one set: a stored one from another writer that differs leaves none for the page to prove.
  const other = counts && 'columns' in counts ? otherWritersCount(source, stored, last) : null;
  if (other) counts = { refused: `stored ${other} differs from the page` };
  if (counts && 'refused' in counts && source.totalShares !== null) plan.disagreements.push(`share counts without a printed number: ${counts.refused}`);
  const tied = new Map([...(proof && 'columns' in proof ? proof.columns : []), ...(counts && 'columns' in counts ? counts.columns : [])]);
  withholdShareCounts(stored, last, plan, revised ? [] : filingPages, tied);
  const ofs = planSellersFill(
    sellers,
    {
      rows: stored.sellers ?? [],
      ofsIssueInr: Number(stored.details?.ofsIssue) || null,
      ofsShares: Number(stored.valuation?.ofsShares) || null,
    },
    last('ipo_selling_shareholders', 'rows') as string | undefined
  );
  plan.sellerSet = ofs.rows;
  if (ofs.refused) plan.disagreements.push(ofs.refused);
  return plan;
}
