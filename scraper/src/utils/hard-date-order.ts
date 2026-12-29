/**
 * The decided source order for the open and close date of an UPCOMING or OPEN IPO (requirement 1.5;
 * D202, D27, D15): the IPO's own exchange, the other exchange, the offer documents, then the websites.
 * A source replaces a date set by a source at its own place or lower; a lower source never replaces it.
 * ADMIN is outside the order (admin values are decided before this).
 */

export type Exchange = 'NSE' | 'BSE';

export interface OwnExchangeInput {
  segment?: string | null;
  listingExchanges?: readonly string[] | null;
  designatedExchange?: string | null;
}

const isExchange = (v: unknown): v is Exchange => v === 'NSE' || v === 'BSE';

/**
 * The exchanges that can speak for this IPO, its own first (D27: a mainboard issue's designated
 * exchange, else the only one it lists on, else NSE).
 */
export function exchangeOrder(t: OwnExchangeInput): Exchange[] {
  const listed = (t.listingExchanges ?? []).filter(isExchange);
  const designated = t.segment === 'MAINBOARD' && isExchange(t.designatedExchange) ? t.designatedExchange : null;
  const own: Exchange = designated ?? (listed.length === 1 ? listed[0] : 'NSE');
  const all: Exchange[] = [own, own === 'NSE' ? 'BSE' : 'NSE'];
  return listed.length === 0 ? all : all.filter((e) => listed.includes(e));
}

/**
 * 0 is first. 'DRHP' is the provenance source of every offer document. An exchange the IPO is known not
 * to list on (`listed`, D22) is behind every source.
 */
export function hardDatePlace(source: string, ownExchange: Exchange, listed?: readonly string[] | null): number {
  if (isExchange(source)) return listed?.length && !listed.includes(source) ? 4 : source === ownExchange ? 0 : 1;
  return source === 'DRHP' ? 2 : 3;
}

/**
 * May `incoming` replace a date `existing` set? null = the order does not decide: an admin is
 * involved, or both are offer documents (which one is newer is the document rules' call, D19).
 */
export function decideHardDate(
  existing: string,
  incoming: string,
  ownExchange: Exchange,
  listed?: readonly string[] | null
): 'REPLACE' | 'KEEP' | null {
  if (existing === 'ADMIN' || incoming === 'ADMIN') return null;
  if (existing === 'DRHP' && incoming === 'DRHP') return null;
  return hardDatePlace(incoming, ownExchange, listed) <= hardDatePlace(existing, ownExchange, listed) ? 'REPLACE' : 'KEEP';
}
