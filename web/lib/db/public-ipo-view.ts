import { anchorLockInDates } from '@ipodhan/shared/utils/anchor-lock-in';
import { servedIpoDetails } from '@ipodhan/shared/utils/sebi-regulation';
import { INTERNAL_IPO_COLUMNS } from './internal-ipo-columns';
import { publicDocuments } from './public-documents';

/** Which source a row came from is internal (it can name a third-party site). */
export function withoutDataSource<T extends object>(row: T): T {
  const out = { ...row } as Record<string, unknown>;
  delete out.dataSource;
  return out as T;
}

/**
 * The one shaping step between a stored IPO with its relations and a reader. Applied after the
 * cache, so a cached row written before a rule change is shaped too.
 */
/**
 * No company coming to market has promoters holding fewer shares than this; a smaller stored count is a misread
 * (Travelstack showed 28 where a scan split "28,61,460"). Same floor as the document reader's MIN_PROMOTER_SHARES.
 */
const MIN_PROMOTER_SHARES = 10_000;

const plausibleDetails = (details: Record<string, any>) =>
  typeof details.promoterSharesHeld === 'number' && details.promoterSharesHeld < MIN_PROMOTER_SHARES
    ? { ...details, promoterSharesHeld: null }
    : details;

/** The `ipo_details` row as a reader may see it, for every read that serves one. */
export function toPublicIpoDetails<T extends object>(segment: string | null | undefined, details: T): T {
  const shaped = plausibleDetails(withoutDataSource(details) as Record<string, any>);
  return servedIpoDetails(segment, shaped) as unknown as T;
}

export function toPublicIpo<T extends object>(row: T): T {
  const out = { ...row } as Record<string, any>;
  for (const column of INTERNAL_IPO_COLUMNS) delete out[column];
  if (out.ipoDetails) out.ipoDetails = toPublicIpoDetails(out.segment, out.ipoDetails);
  if (Array.isArray(out.peerCompanies)) out.peerCompanies = out.peerCompanies.map(withoutDataSource);
  if (Array.isArray(out.documents)) out.documents = publicDocuments(out.documents);
  if (out.anchorInvestor) {
    // Computed here and nowhere stored: the stored lock-in columns are not read.
    out.anchorInvestor = {
      ...out.anchorInvestor,
      ...anchorLockInDates({ allotmentDate: out.allotmentDate, openDate: out.openDate }),
    };
  }
  return out as T;
}
