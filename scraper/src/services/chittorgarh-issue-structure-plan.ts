/**
 * E-cg-fill-structure / D94: what the Chittorgarh page may write over what is stored. One pure decision for
 * the live cycle and the first fill (OD-187).
 *
 * Rules: a blank is filled; a value this job wrote itself follows the page when the page changes; anything
 * else (exchange, document, admin, unknown) is kept. A group whose stored numbers disagree with the page is
 * left alone as a whole, so two sources are never mixed into figures that do not add up.
 */
import { pickCompanyWebsite, type CgIssueStructure, type CgReservationRow } from '../scrapers/chittorgarh-detail-issue-structure.js';
import type { CgSeller, CgSellers } from '../scrapers/chittorgarh-detail-sellers.js';
import { planSellersFill, type StoredSellerRow } from './chittorgarh-sellers-plan.js';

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

export interface StoredStructure {
  ipos: { objectives: Objective[] | null; companyName: string; companyWebsite: string | null };
  details: Record<string, unknown> | null;
  /** The valuation row the IPO page reads (PROSPECTUS first), if any. */
  valuation: ({ pricingEvent: string } & Record<string, unknown>) | null;
  reservation: StoredReservationRow[];
  sellers?: StoredSellerRow[];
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
  /** Max allottees onto another source's rows whose share count matches the page. */
  reservationAllottees: Array<{ id: string; category: string; maxAllottees: number }>;
  /** The whole selling-shareholder list, when it adds up to the offer for sale. */
  sellerSet: CgSeller[] | null;
  /** Serials of the objective lines whose amount this plan fills. */
  objectiveSerials: number[];
  /** Groups left alone because a stored figure disagrees with the page. */
  disagreements: string[];
}

const blank = (v: unknown): boolean => v === null || v === undefined || v === '';
const same = (a: unknown, b: unknown): boolean => String(a) === String(b);

export const reservationFingerprint = (rows: readonly StoredReservationRow[]): string =>
  rows.map((r) => r.id).sort().join(',');

interface Group {
  name: string;
  table: 'ipo_details' | 'ipo_valuation';
  row: Record<string, unknown> | null;
  /** column -> page value (null = the page prints none). `figure` columns must agree with the page. */
  columns: Array<{ column: string; value: unknown; figure: boolean }>;
}

function planGroup(group: Group, last: LastWritten, plan: ColumnPlan): void {
  const writes: Record<string, unknown> = {};
  for (const { column, value, figure } of group.columns) {
    if (value === null || value === undefined) continue;
    const stored = group.row?.[column];
    if (blank(stored)) writes[column] = value;
    else if (same(stored, value)) continue;
    else if (same(stored, last(group.table, column))) writes[column] = value;
    else if (figure) {
      plan.disagreements.push(`${group.name}: stored ${column} ${String(stored)}, page ${String(value)}`);
      return;
    }
  }
  Object.assign(plan[group.table], writes);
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
  stored: Objective[] | null,
  freshRupees: unknown,
  last: LastWritten,
  plan: ColumnPlan
): void {
  if (!stored?.length || page.objectAmounts.length === 0) return;
  const freshCrore = Number(freshRupees) / RUPEES_PER_CRORE;
  const mine = last('ipos', 'objectivesAmount') as { json?: string; serials: number[] } | undefined;
  const ours = mine && mine.json === JSON.stringify(stored) ? new Set(mine.serials) : new Set<number>();
  const serials: number[] = [];
  let changed = false;
  const next = stored.map((line, index) => {
    const serial = line.serial ?? line.sno ?? index + 1;
    if (!blank(line.amount) && !ours.has(serial)) return line;
    const matches = page.objectAmounts.filter((o) => sameLine(o.description, line.description));
    const lookalikes = stored.filter((other) => sameLine(other.description, line.description));
    if (matches.length !== 1 || lookalikes.length !== 1) return line;
    serials.push(serial);
    if (line.amount === matches[0].amountCrore) return line;
    changed = true;
    return { ...line, amount: matches[0].amountCrore };
  });
  if (!changed) return;
  if (!(freshCrore > 0) || !addsUpToFreshIssue(page, next, freshCrore)) {
    plan.disagreements.push(`objects: the amounts do not add up to the fresh issue ${freshCrore > 0 ? freshCrore : 'unknown'}`);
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
  if (page.reservation.length === 0) return;
  const rows = stored.reservation;
  if (rows.length === 0 || last('ipo_reservation', 'rows') === reservationFingerprint(rows)) {
    const unchanged =
      rows.length === page.reservation.length &&
      page.reservation.every((p) => rows.some((r) => r.category === p.category && r.shares === p.shares && r.maxAllottees === p.maxAllottees));
    if (!unchanged) plan.reservationSet = page.reservation;
    return;
  }
  for (const p of page.reservation) {
    const row = rows.find((r) => r.category === p.category);
    if (row && row.maxAllottees === null && p.maxAllottees !== null && row.shares === p.shares) {
      plan.reservationAllottees.push({ id: row.id, category: p.category, maxAllottees: p.maxAllottees });
    }
  }
}

export function planIssueStructureFill(
  page: CgIssueStructure,
  stored: StoredStructure,
  last: LastWritten,
  sellers: CgSellers = { sellers: [], refused: [] }
): ColumnPlan {
  const pricingEvent = stored.valuation?.pricingEvent ?? 'PRICE_BAND_AD';
  const plan: ColumnPlan = {
    ipos: {}, ipo_details: {}, ipo_valuation: {}, pricingEvent,
    reservationSet: null, reservationAllottees: [], sellerSet: null, objectiveSerials: [], disagreements: [],
  };
  const figure = (column: string, value: unknown) => ({ column, value, figure: true });
  const text = (column: string, value: unknown) => ({ column, value, figure: false });
  const offered = new Map(page.reservation.map((r) => [r.category, r]));
  const groups: Group[] = [
    {
      name: 'issue size in shares', table: 'ipo_valuation', row: stored.valuation,
      columns: [figure('totalSharesAtCap', page.totalShares), figure('freshSharesAtCap', page.freshShares), figure('ofsShares', page.ofsShares)],
    },
    {
      name: 'shares before and after', table: 'ipo_details', row: stored.details,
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
  for (const group of groups) planGroup(group, last, plan);

  const website = pickCompanyWebsite(page.websites, stored.ipos.companyName);
  const held = stored.ipos.companyWebsite;
  if (website && (blank(held) || (held !== website && same(held, last('ipos', 'companyWebsite'))))) plan.ipos.companyWebsite = website;
  planObjectives(page, stored.ipos.objectives, stored.details?.freshIssue, last, plan);
  planReservation(page, stored, last, plan);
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
