/**
 * The one home of the wording for an empty value on the IPO page.
 * "To be declared": the company has not announced it yet (the IPO has not opened).
 * "Not available yet": it is ours. A check refused the value, or the IPO is open or past, so it exists and we do not have it.
 */
export const TO_BE_DECLARED = 'To be declared';
export const NOT_AVAILABLE_YET = 'Not available yet';

export interface BlankLabels {
  price: string;
  lot: string;
  issueSize: string;
  faceValue: string;
  dates: string;
  exchanges: string;
  registrar: string;
  leadManagers: string;
}

const COLUMNS: Record<keyof BlankLabels, readonly string[]> = {
  price: ['ipos.priceRangeMin', 'ipos.priceRangeMax'],
  lot: ['ipos.lotSize'],
  issueSize: ['ipos.issueSize', 'ipo_details.freshIssue', 'ipo_details.ofsIssue'],
  faceValue: ['ipos.faceValue'],
  dates: ['ipos.openDate', 'ipos.closeDate', 'ipos.allotmentDate', 'ipos.listingDate'],
  exchanges: ['ipos.listingExchanges', 'ipos.listingExchange'],
  registrar: ['ipos.registrar'],
  leadManagers: ['ipos.leadManagers'],
};

/** `table.column` of every open refusal or failed read. A value the document does not print is not one. */
export function refusedColumns(rows: ReadonlyArray<{ tableName: string; fieldName: string; ruleId: string }>): Set<string> {
  return new Set(rows.filter((r) => r.ruleId !== 'NOT_PRINTED').map((r) => `${r.tableName}.${r.fieldName}`));
}

export function blankLabels(status: string, refused: ReadonlySet<string>): BlankLabels {
  const label = (columns: readonly string[]) =>
    status === 'UPCOMING' && !columns.some((c) => refused.has(c)) ? TO_BE_DECLARED : NOT_AVAILABLE_YET;
  return Object.fromEntries(Object.entries(COLUMNS).map(([k, columns]) => [k, label(columns)])) as unknown as BlankLabels;
}
