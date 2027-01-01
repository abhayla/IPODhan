import { isShownAsFinal, type SubscriptionFinality } from '@ipodhan/shared/utils/subscription-finality';

/** What the page hands the browser: the same verdict, with no third-party name in it (requirement 10.1). */
export interface PageSubscriptionFinality {
  state: 'confirmed' | 'public' | 'unconfirmed';
  final: boolean;
  secondSiteAgreed?: 'SAME' | 'MARKET_MAKER' | 'SAME_BIDS';
  asOn?: string | null;
}

export function pageSubscriptionFinality(
  finality: SubscriptionFinality,
  closeDate: string | Date | null | undefined
): PageSubscriptionFinality {
  const final = isShownAsFinal(finality, closeDate);
  if (finality.state === 'chittorgarh') return { state: 'public', final, asOn: finality.asOn };
  if (finality.state === 'confirmed') return { state: 'confirmed', final, secondSiteAgreed: finality.agreedWithChittorgarh };
  return { state: 'unconfirmed', final };
}
