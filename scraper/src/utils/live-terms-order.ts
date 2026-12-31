/**
 * The source order for the price band and lot of an UPCOMING or OPEN IPO (requirement 6.2; D202, D27):
 * the IPO's own exchange, the other exchange, the offer documents, then the websites. A better source
 * replaces the stored value; a lower one never does. Same order as the open and close date
 * (`hard-date-order.ts`), with the same-IPO proof of rulings 1, 2 and W4 (28 Dec 2026) on top.
 */
import { hardDatePlace, type Exchange } from './hard-date-order.js';

export const LIVE_TERM_FIELDS: ReadonlySet<string> = new Set(['priceRangeMin', 'priceRangeMax', 'lotSize']);

export type LiveTermVerdict = 'REPLACE' | 'KEEP' | 'HOLD_UNPROVEN' | null;

const isExchange = (v: string): boolean => v === 'NSE' || v === 'BSE';
/** `hardDatePlace` of an exchange the IPO does not list on (D22). */
const UNLISTED = 4;

/**
 * null = the order does not decide: an admin is involved, a website changed its own value (OD-75), or two
 * offer documents of which the new one is not the stronger (the document rules decide, D19).
 */
export function decideLiveTerm(input: {
  existing: string;
  incoming: string;
  ownExchange: Exchange;
  listed?: readonly string[] | null;
  /** This record is proven to be this IPO (its own issue number or symbol, and name or CIN). */
  proven: boolean;
  /** Two offer documents: the incoming one outranks the stored one. */
  laterDocument: boolean;
}): LiveTermVerdict {
  const { existing, incoming, ownExchange, listed, proven } = input;
  if (existing === 'ADMIN' || incoming === 'ADMIN') return null;
  if (existing === 'DRHP' && incoming === 'DRHP') return input.laterDocument ? 'REPLACE' : null;
  if (existing === incoming) {
    if (!isExchange(incoming)) return null;
    return proven ? 'REPLACE' : 'HOLD_UNPROVEN';
  }
  const holderPlace = hardDatePlace(existing, ownExchange, listed);
  if (hardDatePlace(incoming, ownExchange, listed) >= holderPlace) return 'KEEP';
  // One exchange over the other needs the proof; a value kept from an exchange that does not list the IPO does not.
  return isExchange(incoming) && isExchange(existing) && holderPlace !== UNLISTED && !proven ? 'HOLD_UNPROVEN' : 'REPLACE';
}
