/**
 * Row E-final-subscription-early: replaces a subscription figure proven to be from before the close.
 * The exchange is asked again first and wins; Chittorgarh's subscription report (21) is used only where
 * the exchange gives no usable answer. One source writes the whole snapshot, categories never mixed.
 * A stored after-close reading that Chittorgarh's final table agrees with is confirmed, not replaced.
 * A Chittorgarh total is written only when the report and the IPO's own page print the same figure.
 */
import { biddingCutoffMs } from '@ipodhan/shared/utils/bidding-cutoff';
import { exchangeAnswerDoubt } from '../scheduler/final-subscription-pass.js';
import type { ScrapedSubscription } from '../utils/validators.js';

/** The same figure, allowing for the report's extra decimals. */
const AGREE_WITHIN = 0.01;
/** A replacement this far below the stored pre-close figure is not the same basis; a person looks. */
const LOWEST_REPLACEMENT_RATIO = 0.9;

const CATEGORY_COLUMNS = [
  ['qibSubscription', 'QIB (x)'],
  ['niiSubscription', 'NII (x)'],
  ['sNIISubscription', 'sNII (x)'],
  ['bNIISubscription', 'bNII (x)'],
  ['retailSubscription', 'Retail (x)'],
  ['employeeSubscription', 'Employee (x)'],
] as const;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const times = (raw: unknown): number | undefined => {
  if (raw === '' || raw === null || raw === undefined) return undefined;
  const n = Number(String(raw).replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : undefined;
};

/** "05-Oct-2026 17:54", printed in IST. */
function istStamp(raw: unknown): string | null {
  const m = String(raw ?? '').match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{1,2}):(\d{2})$/);
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  if (!m || month < 0) return null;
  return new Date(Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5])) - 330 * 60_000).toISOString();
}

export interface CgSubscription {
  pageId: string;
  url: string;
  closeDate: string | null;
  reading: ScrapedSubscription;
}

/** One row of report 21; null when it lacks a page, a total or an "as on" time. */
export function parseReport21Row(row: Record<string, unknown>, companyName = ''): CgSubscription | null {
  const link = String(row.Company ?? '').match(/https:\/\/www\.chittorgarh\.com\/ipo\/[^/"]+\/(\d+)\//);
  const total = times(row['Total (x)']);
  const timestamp = istStamp(row['Subscription as on']);
  if (!link || !total || !timestamp) return null;
  const reading: Record<string, unknown> = { ipoCompanyName: companyName, totalSubscription: total, timestamp }; // app-clock-ok: Chittorgarh's own "as on" time from the report, not the app clock
  for (const [field, column] of CATEGORY_COLUMNS) {
    const value = times(row[column]);
    if (value !== undefined) reading[field] = value;
  }
  const close = String(row['~Issue_Close_Date'] ?? '').slice(0, 10);
  return { pageId: link[1], url: link[0], closeDate: close || null, reading: reading as unknown as ScrapedSubscription };
}

/** The total row of the IPO page's own subscription table, and the anchor shares the same page states. */
export interface CgPageTotal {
  times: number;
  offered: number;
  bid: number;
  anchor: number;
}

export function readChittorgarhPageTotal(html: string): CgPageTotal | null {
  const table = html.match(/Shares bid for[\s\S]*?<\/table>/)?.[0];
  const row = table?.match(/<td[^>]*>\s*Total\s*<\/td>\s*<td[^>]*>\s*([\d,.]+)\s*<\/td>\s*<td[^>]*>\s*([\d,]+)\s*<\/td>\s*<td[^>]*>\s*([\d,]+)\s*<\/td>/);
  if (!row) return null;
  const [printed, offered, bid] = row.slice(1).map((v) => Number(v.replace(/,/g, '')));
  if (!(printed > 0 && offered > 0 && bid > 0)) return null;
  const anchor = Number(html.match(/shares_offered_anchor_investor\\*"\s*:\s*(\d+)/)?.[1] ?? 0);
  return { times: printed, offered, bid, anchor };
}

export interface CgCrossCheck {
  ok: boolean;
  why?: string;
}

/**
 * The report total against the page's total row. The page counts the anchor portion in both shares offered and
 * shares bid and the report counts it in neither, so with an anchor only the figure with it taken out of both is compared.
 */
export function crossCheckChittorgarhTotal(reportTotal: number, page: CgPageTotal | null): CgCrossCheck {
  if (!page) return { ok: false, why: 'total cannot be checked: the IPO page prints no total row' };
  const withoutAnchor = page.anchor > 0 && page.offered > page.anchor ? (page.bid - page.anchor) / (page.offered - page.anchor) : null;
  // The printed multiple counts the anchor, so near 1x it can match the report by chance.
  if (Math.abs((withoutAnchor ?? page.times) - reportTotal) <= reportTotal * AGREE_WITHIN + 1e-9) return { ok: true };
  const net = withoutAnchor === null ? '' : ` (${withoutAnchor.toFixed(2)} without the anchor)`;
  return { ok: false, why: `two figures disagree: report ${reportTotal}, IPO page ${page.times}${net}` };
}

/** When the stored figure was read: the source's own time if it is earlier than the time the row was stored. */
export function storedReadingTime(storedAt: Date | string, sourceReadAt: string | null | undefined): Date {
  const stored = storedAt instanceof Date ? storedAt.getTime() : Date.parse(storedAt);
  const read = sourceReadAt ? Date.parse(sourceReadAt) : NaN;
  return new Date(Number.isFinite(read) ? Math.min(read, stored) : stored);
}

/** `--only a-slug,b-slug` limits a run to those IPOs; null means every IPO. */
export function parseOnlySlugs(argv: readonly string[]): string[] | null {
  const i = argv.findIndex((a) => a === '--only' || a.startsWith('--only='));
  if (i < 0) return null;
  const value = argv[i].startsWith('--only=') ? argv[i].slice('--only='.length) : (argv[i + 1] ?? '');
  const slugs = value.split(',').map((s) => s.trim()).filter(Boolean);
  if (slugs.length === 0 || slugs.some((s) => !/^[a-z0-9-]+$/.test(s))) throw new Error(`--only needs a comma-separated list of slugs, got "${value}"`);
  return [...new Set(slugs)];
}

export interface EarlyReading {
  closeDate: string;
  /** The stored total, and when it was read. */
  total: number;
  at: Date | string;
}

export function isReadBeforeClose(r: EarlyReading): boolean {
  return (r.at instanceof Date ? r.at.getTime() : Date.parse(r.at)) < biddingCutoffMs(r.closeDate);
}

/** The exchange's book keeps filling for a while after 17:00; a close-day reading before this may be short. */
const EXCHANGE_FINISHED_IST = 'T19:00:00+05:30';
/** A two-exchange total this far below Chittorgarh's, with no combined-book label, is one exchange only. */
const ONE_BOOK_GAP = 0.2;

export interface CgFinal {
  total: number;
  /** Shares offered and bid as Chittorgarh counts them (no market maker), from the IPO's own page. */
  offered?: number | null;
  bid?: number | null;
}

export interface StoredFigures {
  total: number;
  sharesOffered?: number | null;
  sharesBid?: number | null;
}

/** Two printed two-decimal multiples of the same book. */
const sameFigure = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.01, b * 0.005) + 1e-9;
const sameShares = (a: number, b: number) => Math.abs(a - b) <= b * 0.01;

export type ChittorgarhBasis = 'SAME' | 'MARKET_MAKER' | 'SAME_BIDS';

/** The two sides' shares bid. A count we did not store is the multiple times the shares offered, so it carries that rounding. */
function identicalBids(stored: StoredFigures, cg: CgFinal): boolean {
  const ours = stored.sharesBid ?? (stored.sharesOffered ? stored.total * stored.sharesOffered : null);
  const theirs = cg.bid ?? (cg.offered ? cg.total * cg.offered : null);
  if (!ours || !theirs) return false;
  return Math.abs(ours - theirs) <= Math.max(theirs * 0.0025, stored.sharesBid ? 0 : 0.005 * stored.sharesOffered!);
}

/**
 * Whether Chittorgarh's final total is the stored one on the same definition. SAME: the figures match.
 * MARKET_MAKER: SME only, the stored total includes the market maker's reserved shares (offered and bid)
 * and matches once they are taken out. SAME_BIDS: identical shares bid on a different shares-offered count, so
 * the book was complete; the stored figure stays. Null: not agreed.
 */
export function chittorgarhAgreement(stored: StoredFigures, cg: CgFinal, sme: boolean, marketMakerShares: number | null): ChittorgarhBasis | null {
  if (sameFigure(stored.total, cg.total)) return 'SAME';
  const offered = cg.offered || (cg.bid && cg.total ? cg.bid / cg.total : 0);
  const byBids = identicalBids(stored, cg) ? ('SAME_BIDS' as const) : null;
  if (!sme || !marketMakerShares || !offered) return byBids;
  const bid = cg.bid ?? cg.total * offered;
  const { sharesOffered, sharesBid } = stored;
  if (sharesOffered && sharesBid) {
    return sameShares(sharesOffered - marketMakerShares, offered) && sameShares(sharesBid - marketMakerShares, bid) ? 'MARKET_MAKER' : byBids;
  }
  return sameFigure(stored.total, (bid + marketMakerShares) / (offered + marketMakerShares)) ? 'MARKET_MAKER' : byBids;
}

/** Shares offered to the public (no anchor, no market maker), from the page's reservation table. */
export function publicSharesOffered(reservation: ReadonlyArray<{ category: string; shares: number }>): number | null {
  const of = new Map(reservation.map((r) => [r.category, r.shares]));
  const qib = of.get('QIB_EX_ANCHOR') ?? (of.get('QIB') ?? 0) - (of.get('ANCHOR') ?? 0);
  const sum = qib + (of.get('NII') ?? 0) + (of.get('RETAIL') ?? 0) + (of.get('EMPLOYEE') ?? 0);
  return sum > 0 ? sum : null;
}

export type RepairReason = 'BEFORE_CLOSE' | 'EXCHANGE_UNFINISHED' | 'ONE_BOOK';

/** Why a stored reading is replaceable, or null to leave it. Call only for a reading Chittorgarh does not agree with. */
export function repairReason(
  r: EarlyReading & StoredFigures & { combinedBook: boolean; twoExchanges: boolean },
  cg: CgFinal | null
): RepairReason | null {
  if (isReadBeforeClose(r)) return 'BEFORE_CLOSE';
  if (!cg || cg.total <= r.total || sameFigure(r.total, cg.total)) return null;
  const at = r.at instanceof Date ? r.at.getTime() : Date.parse(r.at);
  // Matching bids mean our book was complete and only the shares-offered base differs.
  const ourBid = r.sharesBid ?? (r.sharesOffered ? r.total * r.sharesOffered : null);
  const theirBid = cg.bid ?? (cg.offered ? cg.total * cg.offered : null);
  const bidsAgree = !!ourBid && !!theirBid && sameShares(ourBid, theirBid);
  if (at < Date.parse(`${r.closeDate}${EXCHANGE_FINISHED_IST}`) && !bidsAgree) return 'EXCHANGE_UNFINISHED';
  if (r.twoExchanges && !r.combinedBook && cg.total - r.total > cg.total * ONE_BOOK_GAP) return 'ONE_BOOK';
  return null;
}

export type RepairDecision =
  | { action: 'EXCHANGE'; reading: ScrapedSubscription; confirmed: boolean; note: string }
  | { action: 'CHITTORGARH'; reading: ScrapedSubscription; url: string; note: string }
  | { action: 'KEEP'; note: string };

export function decideEarlyReadingRepair(stored: EarlyReading, reason: RepairReason | null, exchange: ScrapedSubscription | null, cg: CgSubscription | null, cgCheck: CgCrossCheck): RepairDecision {
  if (!reason) return { action: 'KEEP', note: 'the stored reading is from after the close and nothing proves it short' };
  const doubt = exchange ? exchangeAnswerDoubt(exchange, stored.closeDate, stored.total, true) : 'the exchange gave no answer';
  if (exchange && !doubt) {
    // A second, independent after-close reading that agrees makes it confirmed.
    const confirmed = !!cg && Math.abs(cg.reading.totalSubscription - exchange.totalSubscription) <= Math.max(0.01, exchange.totalSubscription * AGREE_WITHIN);
    return { action: 'EXCHANGE', reading: exchange, confirmed, note: confirmed ? 'Chittorgarh agrees' : 'Chittorgarh does not agree or has no figure' };
  }
  if (!cg) return { action: 'KEEP', note: `${doubt}; Chittorgarh has no figure for this page` };
  if (cg.closeDate && cg.closeDate !== stored.closeDate) return { action: 'KEEP', note: `${doubt}; Chittorgarh close date ${cg.closeDate} is not ours` };
  if (Date.parse(cg.reading.timestamp) < biddingCutoffMs(stored.closeDate)) return { action: 'KEEP', note: `${doubt}; Chittorgarh figure is from before the close` };
  if (cg.reading.totalSubscription < stored.total * LOWEST_REPLACEMENT_RATIO) {
    return { action: 'KEEP', note: `${doubt}; Chittorgarh ${cg.reading.totalSubscription} is well below the stored ${stored.total}, check by hand` };
  }
  if (!cgCheck.ok) return { action: 'KEEP', note: `${doubt}; Chittorgarh ${cgCheck.why}` };
  return { action: 'CHITTORGARH', reading: cg.reading, url: cg.url, note: doubt as string };
}
