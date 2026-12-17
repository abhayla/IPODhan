// D21 + D27: venue is its own ranked claim. D9 rule sets: NSE mainboard, BSE mainboard, NSE SME,
// BSE SME. SME: one exchange only (D22), so an exchange claim decides. Mainboard: the designated
// stock exchange printed in the RHP decides (D27); an NSE-and-BSE pair of exchange claims is NOT a
// conflict, it is how a dual-listed IPO looks, and a disagreement with the designated exchange is
// flagged. Board known, venue unknown: SME gets the stricter set (D21); mainboard stays Awaited.

export type Board = 'MAINBOARD' | 'SME';
export type Venue = 'NSE' | 'BSE';
/** EXCHANGE: an exchange lists the IPO. OFFER_DOCUMENT: RHP or advert; its venue is the designated exchange. */
export type VenueClaimSource = 'EXCHANGE' | 'OFFER_DOCUMENT' | 'CHITTORGARH';

export interface VenueClaim {
  source: VenueClaimSource;
  venue: Venue;
}

export type RuleSet = 'NSE_MAINBOARD' | 'BSE_MAINBOARD' | 'NSE_SME' | 'BSE_SME' | 'SME_STRICT';

export type VenueResolution =
  | { status: 'RESOLVED'; venue: Venue; ruleSet: RuleSet; decidedBy: VenueClaimSource; disagreesWith: Venue | null }
  | { status: 'PROVISIONAL'; venue: null; ruleSet: 'SME_STRICT' }
  | {
      status: 'AWAITED';
      venue: null;
      ruleSet: null;
      reason: 'BOARD_UNKNOWN' | 'VENUE_UNKNOWN_MAINBOARD' | 'DESIGNATED_EXCHANGE_UNKNOWN' | 'VENUE_CONFLICT';
    };

const uniqueVenues = (claims: VenueClaim[], source: VenueClaimSource): Venue[] => [
  ...new Set(claims.filter((c) => c.source === source).map((c) => c.venue)),
];

export function resolveVenue(board: Board | null | undefined, claims: VenueClaim[]): VenueResolution {
  if (board !== 'MAINBOARD' && board !== 'SME') {
    return { status: 'AWAITED', venue: null, ruleSet: null, reason: 'BOARD_UNKNOWN' };
  }
  const exchange = uniqueVenues(claims, 'EXCHANGE');
  const document = uniqueVenues(claims, 'OFFER_DOCUMENT');
  const chittorgarh = uniqueVenues(claims, 'CHITTORGARH');
  const resolved = (venue: Venue, decidedBy: VenueClaimSource, disagreesWith: Venue | null = null): VenueResolution => ({
    status: 'RESOLVED', venue, ruleSet: `${venue}_${board}` as RuleSet, decidedBy, disagreesWith,
  });
  const conflict = (): VenueResolution => ({ status: 'AWAITED', venue: null, ruleSet: null, reason: 'VENUE_CONFLICT' });

  if (board === 'MAINBOARD') {
    if (document.length > 1) return conflict();
    if (document.length === 1) {
      const other = exchange.find((v) => v !== document[0]);
      return resolved(document[0], 'OFFER_DOCUMENT', exchange.length === 1 && other ? other : null);
    }
    if (exchange.length === 1) return resolved(exchange[0], 'EXCHANGE');
    if (exchange.length > 1) return { status: 'AWAITED', venue: null, ruleSet: null, reason: 'DESIGNATED_EXCHANGE_UNKNOWN' };
  } else {
    for (const [venues, source] of [[exchange, 'EXCHANGE'], [document, 'OFFER_DOCUMENT']] as const) {
      if (venues.length > 1) return conflict();
      if (venues.length === 1) return resolved(venues[0], source);
    }
  }
  if (chittorgarh.length > 1) return conflict();
  if (chittorgarh.length === 1) return resolved(chittorgarh[0], 'CHITTORGARH');
  if (board === 'SME') return { status: 'PROVISIONAL', venue: null, ruleSet: 'SME_STRICT' };
  return { status: 'AWAITED', venue: null, ruleSet: null, reason: 'VENUE_UNKNOWN_MAINBOARD' };
}
