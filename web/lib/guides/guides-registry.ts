import type { Guide } from './guide-types';
import { applyIpoUpi } from './content/apply-ipo-upi';
import { whatIsAsba } from './content/what-is-asba';
import { howAllotmentWorks } from './content/how-allotment-works';
import { lotSizeAndPriceBand } from './content/lot-size-and-price-band';
import { ipoCategories } from './content/ipo-categories';
import { anchorInvestors } from './content/anchor-investors';

/** Order here is the order on the guides index. */
export const GUIDES: Guide[] = [
  applyIpoUpi,
  whatIsAsba,
  howAllotmentWorks,
  lotSizeAndPriceBand,
  ipoCategories,
  anchorInvestors,
];

export function getGuide(slug: string): Guide | undefined {
  return GUIDES.find((g) => g.slug === slug);
}
