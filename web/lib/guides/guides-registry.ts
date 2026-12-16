import type { Guide } from './guide-types';
import { applyIpoUpi } from './content/apply-ipo-upi';
import { whatIsAsba } from './content/what-is-asba';
import { howAllotmentWorks } from './content/how-allotment-works';

/** Order here is the order on the guides index. */
export const GUIDES: Guide[] = [applyIpoUpi, whatIsAsba, howAllotmentWorks];

export function getGuide(slug: string): Guide | undefined {
  return GUIDES.find((g) => g.slug === slug);
}
