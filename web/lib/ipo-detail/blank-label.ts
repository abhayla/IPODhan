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

/** Fields a block on the page already names with its reason, so the summary note does not repeat them. */
export const SHOWN_IN_PLACE: ReadonlySet<string> = new Set(Object.values(FIELDS).flat());

/** `table.column` of every open refusal or failed read. A value the document does not print is not one. */
export function refusedColumns(rows: ReadonlyArray<{ tableName: string; fieldName: string; ruleId: string }>): Set<string> {
  return new Set(rows.filter((r) => r.ruleId !== 'NOT_PRINTED').map((r) => `${r.tableName}.${r.fieldName}`));
}

export function blankLabels(reasons: BlankReasons = {}): BlankLabels {
  const label = (keys: readonly BlankFieldKey[]) =>
    BLANK_TEXT[keys.map((k) => reasons[k]).find(Boolean) ?? 'UNCONFIRMED'];
  return Object.fromEntries(Object.entries(FIELDS).map(([k, keys]) => [k, label(keys)])) as unknown as BlankLabels;
}
