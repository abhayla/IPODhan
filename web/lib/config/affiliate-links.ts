/**
 * Affiliate Links Configuration
 *
 * Centralized configuration for broker affiliate links.
 * Links are sourced from environment variables with fallback defaults.
 *
 * @module lib/config/affiliate-links
 */

export interface BrokerConfig {
  id: string;
  name: string;
  link: string;
  logo: string;
  cta: string;
  description: string;
}

/** Every surface that can send a referral click; the track route and the components share this list. */
export const AFFILIATE_CLICK_SOURCES = ['ipo_detail', 'homepage', 'listing_hub', 'footer', 'affiliates_page'] as const;
export type AffiliateClickSource = (typeof AFFILIATE_CLICK_SOURCES)[number];

export const affiliateConfig = {
  brokers: [
    {
      id: 'zerodha',
      name: 'Zerodha',
      link: process.env.NEXT_PUBLIC_ZERODHA_AFFILIATE_LINK || 'https://signup.zerodha.com/?c=ZMPHZC',
      logo: '/logos/zerodha.svg',
      cta: 'Open Zerodha account',
      description: 'Open a demat account with Zerodha',
    },
  ] satisfies BrokerConfig[],

  disclaimer: {
    text: 'IPODhan may earn a commission when you open an account through our affiliate links.',
    shortText: 'We may earn a commission on sign-ups through affiliate links.',
  },

  homepage: {
    banner: {
      title: 'Open a demat account',
      subtitle: 'Apply for IPOs through a demat account with our partner broker, Zerodha',
      dismissible: true,
      cookieKey: 'ipodhan_banner_dismissed',
    },
  },
} as const;

/**
 * Get broker configuration by ID
 */
export function getBrokerById(brokerId: string): BrokerConfig | undefined {
  return affiliateConfig.brokers.find(broker => broker.id === brokerId);
}

/**
 * Get all active brokers
 */
export function getActiveBrokers(): BrokerConfig[] {
  return affiliateConfig.brokers;
}
