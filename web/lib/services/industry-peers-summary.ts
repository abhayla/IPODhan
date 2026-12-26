/** "Recently listed in <industry>": the medians and the rows shown, worked from our own rows (D51, D74). */
export interface IndustryPeer {
  id: string;
  slug: string;
  companyName: string;
  issueSize: string | null;
  issuePrice: number | null;
  listingDate: string;
  /** P/E at the issue price, computed and checked as on the peer's own page. */
  peRatio: number | null;
  /** Gain at the exchange's opening price; null without an exchange-backed price. */
  listingDayGain: number | null;
  /** Gain at a fresh exchange quote. */
  currentGain: number | null;
}

export interface PeerMedian {
  median: number;
  from: number;
}

export const MIN_PEERS = 3;
const SHOWN = 5;

/** The price the issue was sold at. A band's top is not it, so without a stored one only a single price counts. */
export function issuePriceOf(stored: unknown, floor: number | null, cap: number | null): number | null {
  if (stored !== null && stored !== undefined && stored !== '') return Number(stored);
  return floor !== null && floor === cap ? cap : null;
}

/** A median of one or two figures says nothing about an industry; the rows themselves are facts and show from one (OD-352). */
function medianOf(values: Array<number | null>): PeerMedian | null {
  const v = values.filter((x): x is number => x !== null && Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length < MIN_PEERS) return null;
  const mid = Math.floor(v.length / 2);
  const median = v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  return { median: Math.round(median * 100) / 100, from: v.length };
}

export function summarizeIndustryPeers(peers: readonly IndustryPeer[]) {
  if (peers.length === 0) return null;
  return {
    count: peers.length,
    peRatio: medianOf(peers.map((p) => p.peRatio)),
    listingDayGain: medianOf(peers.map((p) => p.listingDayGain)),
    shown: [...peers].sort((a, b) => b.listingDate.localeCompare(a.listingDate)).slice(0, SHOWN),
  };
}
