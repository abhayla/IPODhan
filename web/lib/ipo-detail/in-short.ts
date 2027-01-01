import { formatPriceBand } from '@/lib/utils/kpi-formatters';
import { formatIssueSizeCrores } from '@/lib/utils';
import { formatIPODate } from '@/lib/utils/date-formatter';
import { isFixedPriceIssue } from '@/lib/ipo-detail/issue-facts';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import type { IndividualCategory } from '@ipodhan/shared/utils/retail-min-lots';
import { blankLabels, type BlankLabels } from '@/lib/ipo-detail/blank-label';

export interface InShortInput {
  companyName: string;
  segment: string | null;
  issueSize: number | null;
  issueType: string | null;
  freshIssue: number | null;
  ofsIssue: number | null;
  priceRangeMin: number | null;
  priceRangeMax: number | null;
  lotSize: number | null;
  openDate: string | null;
  closeDate: string | null;
  allotmentDate: string | null;
  listingDate: string | null;
  registrar: string | null;
  /** Lots in the smallest retail application; with a lot size and upper price it adds the minimum-application sentence. */
  minRetailLots?: number | null;
  category?: IndividualCategory;
  leadManager?: string | null;
  status: string;
  /** IST calendar day (YYYY-MM-DD) the wording is judged against; defaults to now. */
  todayIst?: string;
  /** What an empty value says (blank-label.ts). */
  blank?: BlankLabels;
  /** The page shows a DRHP, RHP or Prospectus link; without one the reader is not sent to it. */
  hasOfferDocument: boolean;
}

function issueKind(type: string | null): string {
  if (!type) return 'issue';
  const t = type.toUpperCase().replace(/[\s-]+/g, '_');
  if (t === 'BOOK_BUILDING') return 'book-built issue';
  if (t === 'FIXED_PRICE') return 'fixed-price issue';
  return 'issue';
}

function shareMix(fresh: number | null, ofs: number | null): string {
  if (fresh && !ofs) return ', all fresh shares';
  if (ofs && !fresh) return ', all an offer for sale';
  if (fresh && ofs) return ', part fresh shares and part offer for sale';
  return '';
}

function minApplication(i: InShortInput): string | null {
  if (!i.lotSize || !i.priceRangeMax || !i.minRetailLots || i.status === 'LISTED' || i.status === 'CLOSED') return null;
  const lots = i.minRetailLots === 1 ? '1 lot' : `${i.minRetailLots} lots`;
  const amount = (i.minRetailLots * i.lotSize * i.priceRangeMax).toLocaleString('en-IN');
  const who = i.category === 'sme_individual' ? `an individual investor applies for exactly ${lots}` : `retail investors apply for at least ${lots}`;
  return `One lot is ${i.lotSize.toLocaleString('en-IN')} shares, so ${who} (₹${amount}).`;
}

function parties(i: InShortInput): string | null {
  const out = [
    i.leadManager ? `${i.leadManager} is the lead manager` : null,
    i.registrar ? `${i.registrar} is the registrar` : null,
  ].filter(Boolean);
  if (out.length === 0) return null;
  return `${out.length > 1 ? `${out.slice(0, -1).join(', ')} and ${out[out.length - 1]}` : out[0]}.`;
}

/** One paragraph written from the basic fields every IPO has; an empty one says whose gap it is. */
export function buildInShort(i: InShortInput): string {
  const seg = i.segment === 'SME' ? 'SME ' : '';
  const blank = i.blank ?? blankLabels();
  const sizeText = i.issueSize ? formatIssueSizeCrores(i.issueSize) : null;
  const size = sizeText && sizeText !== 'N/A' ? `of ${sizeText.replace(' Crores', ' crore')}` : `with the size ${blank.issueSize.toLowerCase()}`;
  const fixedPrice = isFixedPriceIssue(i.issueType, i.priceRangeMin, i.priceRangeMax);
  const band = i.priceRangeMin || i.priceRangeMax ? (fixedPrice ? formatPriceBand(i.priceRangeMax ?? i.priceRangeMin, i.priceRangeMax ?? i.priceRangeMin) : formatPriceBand(i.priceRangeMin, i.priceRangeMax)) : blank.price;
  const lot = i.lotSize ? `${i.lotSize.toLocaleString('en-IN')} shares` : blank.lot;
  const first = `${i.companyName} is a ${seg}${issueKind(i.issueType)} ${size}${shareMix(i.freshIssue, i.ofsIssue)}.`;
  // A pulled offer has no schedule to describe and nothing to apply to.
  if (i.status === 'POSTPONED') return `${first} This IPO has been postponed.`;
  if (i.status === 'WITHDRAWN' || i.status === 'DELISTED') return first;
  const today = i.todayIst ?? istDayIso(new Date());
  const done = i.status === 'LISTED';
  const closed = done || i.status === 'CLOSED';
  // A date already behind the IST day for an IPO whose stored status has not caught up reads as a bare label, never a tense.
  const behind = (d: string) => d.slice(0, 10) < today;
  let bidding = 'Bidding dates: ' + blank.dates;
  if (i.openDate && i.closeDate) {
    const range = `${formatIPODate(i.openDate)} to ${formatIPODate(i.closeDate)}`;
    bidding = closed ? `Bidding ran ${range}` : behind(i.closeDate) ? `Bidding dates: ${range}` : `Bidding runs ${range}`;
  }
  const allot = i.allotmentDate
    ? done ? `Allotment was on ${formatIPODate(i.allotmentDate)}`
      : behind(i.allotmentDate) ? `Allotment date: ${formatIPODate(i.allotmentDate)}`
      : `Allotment is expected on ${formatIPODate(i.allotmentDate)}`
    : null;
  const listing = i.listingDate
    ? done ? `it listed on ${formatIPODate(i.listingDate)}`
      : behind(i.listingDate) ? `listing date: ${formatIPODate(i.listingDate)}`
      : `listing on ${formatIPODate(i.listingDate)}`
    : null;
  const tail = [allot, listing].filter(Boolean).join(' and ');
  return [
    first,
    `${bidding}. ${fixedPrice ? 'Issue price' : 'Price band'}: ${band}. Lot size: ${lot}.`,
    tail ? `${tail}.` : null,
    minApplication(i),
    parties(i),
    closed ? null : i.hasOfferDocument ? 'Read the offer document before you apply.' : 'The official offer document link is awaited.',
  ].filter(Boolean).join(' ');
}
