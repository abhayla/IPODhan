import type { Guide } from './guide-types';
import { applyIpoUpi } from './content/apply-ipo-upi';
import { whatIsAsba } from './content/what-is-asba';
import { howAllotmentWorks } from './content/how-allotment-works';
import { lotSizeAndPriceBand } from './content/lot-size-and-price-band';
import { ipoCategories } from './content/ipo-categories';
import { anchorInvestors } from './content/anchor-investors';
import { smeIpoRules } from './content/sme-ipo-rules';
import { readingDrhpRhp } from './content/reading-drhp-rhp';
import { listingDay } from './content/listing-day';

/** Order here is the order on the guides index. */
export const GUIDES: Guide[] = [
  applyIpoUpi,
  whatIsAsba,
  howAllotmentWorks,
  lotSizeAndPriceBand,
  ipoCategories,
  anchorInvestors,
  smeIpoRules,
  readingDrhpRhp,
  listingDay,
];

export function getGuide(slug: string): Guide | undefined {
  return GUIDES.find((g) => g.slug === slug);
}
