/**
 * Does an exchange list record count as THIS stored IPO for a date change? (Requirement 1.8, coordinator
 * ruling of 29 Dec 2026, 20:57 IST.) An exchange code is enough. A match by name (also a key bound by
 * NAME) needs more: the same company name after the normal clean-up, one page of that name, the same
 * price, and one more equal fact (open date, close date, lot size or issue size).
 */
import { strictIdentityCompanyName } from '@ipodhan/shared/utils/identity-decoration';

export interface RecordFacts {
  priceRangeMin?: number | null;
  priceRangeMax?: number | null;
  lotSize?: number | null;
  issueSize?: number | null;
}

export interface StoredFacts extends RecordFacts {
  companyName: string;
  openDate: string | null;
  closeDate: string | null;
}

export interface StoredKey {
  source: string;
  keyType: string;
  keyValue: string;
  state?: string | null;
  boundVia?: string | null;
}

export interface NamedRecord {
  companyName: string;
  openDate: string;
  closeDate: string;
  symbol?: string | null;
  sourceKeys: ReadonlyArray<{ source: string; keyType: string; keyValue: string | number }>;
  listFacts?: RecordFacts | null;
}

const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/** A symbol the row stores, or a key already bound to it by anything other than the name. */
export function isMatchedByCode(
  payload: Pick<NamedRecord, 'symbol' | 'sourceKeys'>,
  storedSymbol: string | null,
  storedKeys: ReadonlyArray<StoredKey>
): boolean {
  if (payload.symbol && storedSymbol && same(payload.symbol, storedSymbol)) return true;
  return payload.sourceKeys.some((k) =>
    storedKeys.some(
      (s) => (s.state ?? 'ACTIVE') === 'ACTIVE' && s.boundVia !== 'NAME' && s.source === k.source && s.keyType === k.keyType && same(s.keyValue, String(k.keyValue))
    )
  );
}

const positive = (v: unknown): number | null => (v !== null && v !== undefined && Number(v) > 0 ? Number(v) : null);
const equalFact = (a: unknown, b: unknown) => positive(a) !== null && positive(a) === positive(b);

/** [low, high]; a fixed price is stored or sent as one or two equal numbers. */
function band(f: RecordFacts): [number, number] | null {
  const lo = positive(f.priceRangeMin) ?? positive(f.priceRangeMax);
  const hi = positive(f.priceRangeMax) ?? positive(f.priceRangeMin);
  return lo === null || hi === null ? null : [lo, hi];
}

export async function recordCounts(input: {
  /** Price and lot of a record whose list row states none; read only when the code does not match. */
  readFacts?: () => Promise<RecordFacts | null>;
  payload: NamedRecord;
  storedSymbol: string | null;
  keys: ReadonlyArray<StoredKey>;
  row: StoredFacts;
  /** How many IPO pages carry this record's cleaned company name. */
  sameNamePages: number;
}): Promise<boolean> {
  const { payload, row } = input;
  if (isMatchedByCode(payload, input.storedSymbol, input.keys)) return true;
  const name = strictIdentityCompanyName(payload.companyName);
  if (!name || name !== strictIdentityCompanyName(row.companyName) || input.sameNamePages !== 1) return false;
  const facts = payload.listFacts ?? (await input.readFacts?.()) ?? {};
  const a = band(facts);
  const b = band(row);
  if (!a || !b || a[0] !== b[0] || a[1] !== b[1]) return false;
  return payload.openDate === row.openDate || payload.closeDate === row.closeDate || equalFact(facts.lotSize, row.lotSize) || equalFact(facts.issueSize, row.issueSize);
}
