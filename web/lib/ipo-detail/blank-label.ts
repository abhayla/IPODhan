/**
 * What the in-place blanks on the IPO page say (tiles, summary, tables). The reason for each comes from
 * lib/ipo-detail/blank-reason.ts (OD-312); a component never picks its own wording.
 */
import { BLANK_TEXT, type BlankFieldKey, type BlankReasons } from '@/lib/ipo-detail/blank-reason';

export interface BlankLabels {
  price: string;
  lot: string;
  minInvestment: string;
  issueSize: string;
  marketCap: string;
  faceValue: string;
  dates: string;
  exchanges: string;
  registrar: string;
  leadManagers: string;
}

const FIELDS: Record<keyof BlankLabels, readonly BlankFieldKey[]> = {
  price: ['ipos.priceRangeMax'],
  lot: ['ipos.lotSize'],
  minInvestment: ['ipos.minInvestment'],
  issueSize: ['ipos.issueSize'],
  marketCap: ['ipos.marketCap'],
  faceValue: ['ipos.faceValue'],
  dates: ['ipos.openDate', 'ipos.closeDate', 'ipos.allotmentDate', 'ipos.listingDate'],
  exchanges: ['ipos.listingExchanges'],
  registrar: ['ipos.registrar'],
  leadManagers: ['ipos.leadManagers'],
};

/**
 * Fields a block on the page already prints with their reason, so the summary note does not repeat them.
 * The tiles always do. The timetable prints a blank date's reason only on a step not yet completed, which
 * is every step only while the IPO is UPCOMING.
 */
export function shownInPlace(status: string): ReadonlySet<string> {
  const tiles = [FIELDS.price, FIELDS.lot, FIELDS.minInvestment, FIELDS.issueSize, FIELDS.marketCap].flat();
  return new Set(status === 'UPCOMING' ? [...tiles, ...FIELDS.dates] : tiles);
}

/** `table.column` of every open refusal or failed read. A value the document does not print is not one. */
export function refusedColumns(rows: ReadonlyArray<{ tableName: string; fieldName: string; ruleId: string }>): Set<string> {
  return new Set(rows.filter((r) => r.ruleId !== 'NOT_PRINTED').map((r) => `${r.tableName}.${r.fieldName}`));
}

export function blankLabels(reasons: BlankReasons = {}): BlankLabels {
  const label = (keys: readonly BlankFieldKey[]) =>
    BLANK_TEXT[keys.map((k) => reasons[k]).find(Boolean) ?? 'UNCONFIRMED'];
  return Object.fromEntries(Object.entries(FIELDS).map(([k, keys]) => [k, label(keys)])) as unknown as BlankLabels;
}
