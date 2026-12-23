import { rejects, validateFieldRules, type IpoFieldInput } from '@ipodhan/shared/write-path';

// Plan PR 1 row 9: a value an offer document fails on the field rules (date order, price, lot) is not
// saved. The row is judged as it would look after the write, so a document date is also checked
// against the stored ones; only what THIS document writes is ever dropped.

const WRITTEN_FOR_RULE_FIELD: Readonly<Record<string, readonly string[]>> = {
  open_date: ['openDate'],
  close_date: ['closeDate'],
  allotment_date: ['allotmentDate'],
  refund_date: ['initiationOfRefundsDate'],
  listing_date: ['listingDate'],
  price_min: ['priceRangeMin', 'priceRangeMax'],
  price_max: ['priceRangeMin', 'priceRangeMax'],
  face_value: ['faceValue'],
  lot_size: ['lotSize'],
};

const day = (v: unknown): string | null =>
  v instanceof Date ? (Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10)) : typeof v === 'string' && v ? v : null;
const amount = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

/** Column -> rule code for every value in `written` that the field rules reject. */
export function documentFieldRuleDrops(
  written: Readonly<Record<string, unknown>>,
  stored: Readonly<Record<string, unknown>>,
  today: string
): Map<string, string> {
  const row: Record<string, unknown> = { ...stored, ...written };
  const input: IpoFieldInput = {
    openDate: day(row.openDate),
    closeDate: day(row.closeDate),
    allotmentDate: day(row.allotmentDate),
    refundDate: day(row.initiationOfRefundsDate),
    listingDate: day(row.listingDate),
    priceMin: amount(row.priceRangeMin),
    priceMax: amount(row.priceRangeMax),
    faceValue: amount(row.faceValue),
    lotSize: amount(row.lotSize),
  };
  const segment = row.segment === 'MAINBOARD' || row.segment === 'SME' ? row.segment : null;
  // No regulatory limits here: they flag or reject on dated rows, which this door does not read.
  const drops = new Map<string, string>();
  for (const issue of rejects(validateFieldRules(input, { segment, limits: [], today }))) {
    const named = issue.code === 'CLOSE_BEFORE_OPEN' ? ['openDate', 'closeDate'] : (WRITTEN_FOR_RULE_FIELD[issue.field] ?? []);
    // Only the value the rule names: when that one is stored (a listing date left stale by an
    // extended bid window), the document's earlier date is kept.
    for (const col of named) if (col in written) drops.set(col, issue.code);
  }
  return drops;
}
