import { anchorAmountContradictsBand } from '@ipodhan/shared/utils/anchor-amount';
import { anchorLockInDates } from '@ipodhan/shared/utils/anchor-lock-in';
import { personNameShown } from '@ipodhan/shared/utils/person-name';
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

const plausibleDetails = (details: Record<string, any>): Record<string, any> => ({
  ...details,
  ...(typeof details.promoterSharesHeld === 'number' &&
    details.promoterSharesHeld < MIN_PROMOTER_SHARES && { promoterSharesHeld: null }),
  ...(typeof details.complianceOfficer === 'string' && { complianceOfficer: personNameShown(details.complianceOfficer) }),
});

/** The `ipo_details` row as a reader may see it, for every read that serves one. */
export function toPublicIpoDetails<T extends object>(segment: string | null | undefined, details: T): T {
  const shaped = plausibleDetails(withoutDataSource(details) as Record<string, any>);
  return servedIpoDetails(segment, shaped) as unknown as T;
}

/**
 * A misread amount is not published. A bad total takes the investors' amounts with it (read the same way), and
 * a bad investor amount is caught even once the total has been corrected on its own.
 */
function provenAnchor(anchor: Record<string, any>, bandMin: number | null, bandMax: number | null) {
  const contradicts = (amountCrore: unknown, shares: unknown) =>
    anchorAmountContradictsBand({ amountCrore: amountCrore as number, shares: shares as number, bandMin, bandMax });
  const list: any[] = Array.isArray(anchor.investorList) ? anchor.investorList : [];
  const total = contradicts(anchor.totalAmountRaised, anchor.totalSharesOffered);
  if (!total && !list.some((investor) => contradicts(investor?.amount, investor?.shares))) return anchor;
  return {
    ...anchor,
    ...(total && { totalAmountRaised: null, amountWithheld: true }),
    rowAmountsWithheld: true,
    investorList: list.length ? list.map((investor) => ({ ...investor, amount: null })) : anchor.investorList,
  };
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
      ...provenAnchor(out.anchorInvestor, out.priceRangeMin, out.priceRangeMax),
      ...anchorLockInDates({ allotmentDate: out.allotmentDate, openDate: out.openDate }),
    };
  }
  return out as T;
}
