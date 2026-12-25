import { anchorAmountContradictsBand } from '@ipodhan/shared/utils/anchor-amount';
import { anchorLockInDates } from '@ipodhan/shared/utils/anchor-lock-in';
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

/** A misread amount is not published: the total goes, and so does each investor's, which was read the same way. */
const provenAnchor = (anchor: Record<string, any>, bandMin: number | null, bandMax: number | null) =>
  anchorAmountContradictsBand({ amountCrore: anchor.totalAmountRaised, shares: anchor.totalSharesOffered, bandMin, bandMax })
    ? {
        ...anchor,
        totalAmountRaised: null,
        amountWithheld: true,
        investorList: Array.isArray(anchor.investorList)
          ? anchor.investorList.map((investor: object) => ({ ...investor, amount: null }))
          : anchor.investorList,
      }
    : anchor;

export function toPublicIpo<T extends object>(row: T): T {
  const out = { ...row } as Record<string, any>;
  for (const column of INTERNAL_IPO_COLUMNS) delete out[column];
  if (out.ipoDetails) out.ipoDetails = plausibleDetails(withoutDataSource(out.ipoDetails));
  if (Array.isArray(out.peerCompanies)) out.peerCompanies = out.peerCompanies.map(withoutDataSource);
  if (Array.isArray(out.documents)) out.documents = publicDocuments(out.documents);
  if (out.anchorInvestor) {
    // Computed here and nowhere stored: the stored lock-in columns are not read.
    out.anchorInvestor = {
      ...provenAnchor(out.anchorInvestor, out.priceRangeMin, out.priceRangeMax),
      ...anchorLockInDates({ allotmentDate: out.allotmentDate, openDate: out.openDate }),
    };
  }
  return out as T;
}
