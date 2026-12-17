// D21: venue is its own ranked claim. Exchange outranks the offer document (RHP or advert),
// which outranks Chittorgarh. Board known but venue unknown: the stricter SME rule set applies
// and is recomputed once the venue is known. Board unknown: venue fields stay Awaited.
// D9 rule sets: NSE mainboard, BSE mainboard, NSE SME, BSE SME.

export type Board = 'MAINBOARD' | 'SME';
export type Venue = 'NSE' | 'BSE';
export type VenueClaimSource = 'EXCHANGE' | 'OFFER_DOCUMENT' | 'CHITTORGARH';

export interface VenueClaim {
  source: VenueClaimSource;
  venue: Venue;
}

export type RuleSet = 'NSE_MAINBOARD' | 'BSE_MAINBOARD' | 'NSE_SME' | 'BSE_SME' | 'SME_STRICT';

export type VenueResolution =
  | { status: 'RESOLVED'; venue: Venue; ruleSet: RuleSet; decidedBy: VenueClaimSource }
  | { status: 'PROVISIONAL'; venue: null; ruleSet: 'SME_STRICT' }
  | { status: 'AWAITED'; venue: null; ruleSet: null; reason: 'BOARD_UNKNOWN' | 'VENUE_UNKNOWN_MAINBOARD' | 'VENUE_CONFLICT' };

const RANK: VenueClaimSource[] = ['EXCHANGE', 'OFFER_DOCUMENT', 'CHITTORGARH'];

export function resolveVenue(board: Board | null | undefined, claims: VenueClaim[]): VenueResolution {
  if (board !== 'MAINBOARD' && board !== 'SME') {
    return { status: 'AWAITED', venue: null, ruleSet: null, reason: 'BOARD_UNKNOWN' };
  }
  for (const source of RANK) {
    const venues = new Set(claims.filter((c) => c.source === source).map((c) => c.venue));
    if (venues.size > 1) return { status: 'AWAITED', venue: null, ruleSet: null, reason: 'VENUE_CONFLICT' };
    if (venues.size === 1) {
      const venue = [...venues][0];
      return { status: 'RESOLVED', venue, ruleSet: `${venue}_${board}` as RuleSet, decidedBy: source };
    }
  }
  if (board === 'SME') return { status: 'PROVISIONAL', venue: null, ruleSet: 'SME_STRICT' };
  return { status: 'AWAITED', venue: null, ruleSet: null, reason: 'VENUE_UNKNOWN_MAINBOARD' };
}
