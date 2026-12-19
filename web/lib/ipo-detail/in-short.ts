import { formatPriceBand } from '@/lib/utils/kpi-formatters';
import { formatIssueSizeCrores } from '@/lib/utils';
import { formatIPODate } from '@/lib/utils/date-formatter';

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
}

const TBA = 'To be announced';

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

/** One paragraph written from the basic fields every IPO has; an undeclared value reads "To be announced". */
export function buildInShort(i: InShortInput): string {
  const seg = i.segment === 'SME' ? 'SME ' : '';
  const sizeText = i.issueSize ? formatIssueSizeCrores(i.issueSize) : null;
  const size = sizeText && sizeText !== 'N/A' ? `of ${sizeText.replace(' Crores', ' crore')}` : 'with the size to be announced';
  const band = i.priceRangeMin || i.priceRangeMax ? formatPriceBand(i.priceRangeMin, i.priceRangeMax) : TBA;
  const lot = i.lotSize ? `${i.lotSize.toLocaleString('en-IN')} shares` : TBA;
  const bidding =
    i.openDate && i.closeDate
      ? `Bidding runs ${formatIPODate(i.openDate)} to ${formatIPODate(i.closeDate)}`
      : 'Bidding dates: ' + TBA;
  const tail = [
    i.allotmentDate ? `Allotment is expected on ${formatIPODate(i.allotmentDate)}` : null,
    i.listingDate ? `listing on ${formatIPODate(i.listingDate)}` : null,
  ].filter(Boolean).join(' and ');
  return [
    `${i.companyName} is a ${seg}${issueKind(i.issueType)} ${size}${shareMix(i.freshIssue, i.ofsIssue)}.`,
    `${bidding}. Price band: ${band}. Lot size: ${lot}.`,
    tail ? `${tail}.` : null,
    i.registrar ? `${i.registrar} is the registrar.` : null,
  ].filter(Boolean).join(' ');
}
