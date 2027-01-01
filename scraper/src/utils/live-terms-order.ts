/**
 * Requirement 6.2 (D202, D27): may ONE record move the price band and lot of an UPCOMING or OPEN IPO together?
 * Add-only: `null` leaves every rule of the consolidator as it is, live hold included. A list is the fields
 * whose tracked stored value the record replaces; blank and unchanged fields stay with the consolidator.
 */
import { hardDatePlace, type Exchange } from './hard-date-order.js';
import { validateIPOData } from './data-validation.js';

const BAND = ['priceRangeMin', 'priceRangeMax'] as const;
export const LIVE_TERM_FIELDS = [...BAND, 'lotSize'] as const;
export type LiveTermField = (typeof LIVE_TERM_FIELDS)[number];

const isExchange = (v: string): boolean => v === 'NSE' || v === 'BSE';
/** `hardDatePlace` of an exchange the IPO does not list on (D22). */
const UNLISTED = 4;

const num = (v: unknown): number | null => {
  const n = v === null || v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * True only when the source order and the same-IPO proof (rulings 1, 2, W4 of 28 Dec 2026) let `incoming`
 * replace a value held by `existing`. An admin, and a website changing its own value (OD-75), never.
 */
export function mayReplaceLiveTerm(input: {
  existing: string;
  incoming: string;
  ownExchange: Exchange;
  listed?: readonly string[] | null;
  /** This record is proven to be this IPO (its own issue number or symbol, and name or CIN). */
  proven: boolean;
  /** Two offer documents: the incoming one outranks the stored one. */
  laterDocument: boolean;
}): boolean {
  const { existing, incoming, ownExchange, listed, proven } = input;
  if (existing === 'ADMIN' || !(isExchange(incoming) || incoming === 'DRHP')) return false;
  if (existing === incoming) return incoming === 'DRHP' ? input.laterDocument : proven;
  const holderPlace = hardDatePlace(existing, ownExchange, listed);
  if (hardDatePlace(incoming, ownExchange, listed) >= holderPlace) return false;
  // One exchange over the other needs the proof; a value kept from an exchange that does not list the IPO does not.
  return proven || !(isExchange(incoming) && isExchange(existing) && holderPlace !== UNLISTED);
}

export function completeLiveTermsMove(input: {
  stored: Record<string, unknown>;
  /** The source on record for each stored field. */
  holders: Partial<Record<LiveTermField, string | undefined>>;
  incoming: Record<string, unknown>;
  source: string;
  offeringType: string;
  ownExchange: Exchange;
  listed?: readonly string[] | null;
  proven: boolean;
  laterDocument: (field: LiveTermField) => boolean;
}): LiveTermField[] | null {
  const { stored, holders, incoming, source } = input;
  const segment = stored.segment;
  if (segment !== 'MAINBOARD' && segment !== 'SME') return null;
  if (incoming.segment != null && incoming.segment !== segment) return null;
  if (input.offeringType !== 'IPO' || stored.offeringType !== 'IPO' || (incoming.offeringType ?? 'IPO') !== 'IPO') return null;

  const floor = num(incoming.priceRangeMin);
  const cap = num(incoming.priceRangeMax);
  const lot = num(incoming.lotSize);
  if (floor === null || cap === null || lot === null) return null;
  if (floor <= 0 || floor >= cap || lot <= 0 || !Number.isInteger(lot)) return null;
  const record = { companyName: String(stored.companyName ?? ''), segment, priceRangeMin: floor, priceRangeMax: cap, lotSize: lot };
  if (validateIPOData(record as never, source).errors.some((e) => /^(PRICE_BAND|LOT)_/.test(e.rule))) return null;

  const move: LiveTermField[] = [];
  for (const field of LIVE_TERM_FIELDS) {
    const held = num(stored[field]);
    if (held === null || held === num(incoming[field])) continue;
    const existing = holders[field];
    // A value with no recorded source is the consolidator's untracked rule; it is not judged here.
    if (!existing) return null;
    const may = mayReplaceLiveTerm({
      existing, incoming: source, ownExchange: input.ownExchange, listed: input.listed,
      proven: input.proven, laterDocument: input.laterDocument(field),
    });
    if (!may) return null;
    move.push(field);
  }
  // Only a differing band is held while the IPO is live; without one the consolidator's answer stands.
  return move.some((f) => f !== 'lotSize') ? move : null;
}
