import type { Metadata } from 'next';
import type { IPO } from '../db/types';
import { isPulledStatus } from '../ipo-detail/pulled-status';

/**
 * Base URL for the application
 * In production, this should be set via environment variable
 */
const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipodhan.com';

/**
 * Default Open Graph image
 */
const DEFAULT_OG_IMAGE = `${BASE_URL}/og-image.jpg`;

/**
 * Metadata template types
 */
export type MetadataPageType =
  | 'homepage'
  | 'ipo-listing'
  | 'ipo-detail'
  | 'lot-calculator'
  | 'comparison-tool'
  | 'registrars'
  | 'market-holidays'
  | 'historical-ipos'
  | 'explainer';

/**
 * IPO detail metadata params
 */
export interface IPOMetadataParams {
  companyName: string;
  slug: string;
  description?: string | null;
  priceMin?: number | null;
  priceMax?: number | null;
  openDate?: Date | string | null;
  closeDate?: Date | string | null;
  sector?: string | null;
  status?: string | null;
}

/**
 * Explainer page params. The page supplies its own wording; the factory owns the
 * canonical URL, Open Graph and Twitter shape.
 */
export interface ExplainerMetadataParams {
  path: string;
  title: string;
  description: string;
}

/**
 * Generate metadata for homepage
 */
export function generateHomepageMetadata(): Metadata {
  const title = 'IPO Dhan - Live IPO Updates, Analysis & Application Tools';
  const description =
    'Track live IPO subscriptions, analyze financials, compare IPOs, and apply through trusted brokers. Real-time data from NSE & BSE.';

  return {
    title,
    description,
    keywords: [
      'IPO',
      'India IPO',
      'IPO subscription',
      'IPO analysis',
      'IPO listing',
      'NSE IPO',
      'BSE IPO',
      'mainboard IPO',
      'SME IPO',
    ],
    authors: [{ name: 'IPO Dhan' }],
    creator: 'IPO Dhan',
    publisher: 'IPO Dhan',
    alternates: {
      canonical: BASE_URL,
    },
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        'max-video-preview': -1,
        'max-image-preview': 'large',
        'max-snippet': -1,
      },
    },
    openGraph: {
      type: 'website',
      locale: 'en_IN',
      url: BASE_URL,
      siteName: 'IPO Dhan',
      title: 'IPO Dhan - Your IPO Investment Companion',
      description:
        'Track live IPO subscriptions, analyze financials, compare IPOs, and apply through trusted brokers.',
      images: [
        {
          url: DEFAULT_OG_IMAGE,
          width: 1200,
          height: 630,
          alt: 'IPO Dhan - Live IPO Updates and Analysis',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: 'IPO Dhan - Your IPO Investment Companion',
      description:
        'Track live IPO subscriptions, analyze financials, compare IPOs, and apply through trusted brokers.',
      images: [DEFAULT_OG_IMAGE],
      creator: '@ipodhan',
    },
  };
}

/**
 * Generate metadata for IPO listing page
 */
export function generateIPOListingMetadata(): Metadata {
  const title = 'Current IPOs - Live Subscription Data | IPO Dhan';
  const description =
    'Browse all current and upcoming IPOs with live subscription data, financials, and expert analysis. Updated in real-time.';

  return {
    title,
    description,
    keywords: [
      'current IPOs',
      'upcoming IPOs',
      'IPO subscription status',
      'live IPO data',
      'IPO calendar',
    ],
    alternates: {
      canonical: `${BASE_URL}/dashboard`,
    },
    openGraph: {
      type: 'website',
      locale: 'en_IN',
      url: `${BASE_URL}/dashboard`,
      siteName: 'IPO Dhan',
      title: 'Current IPOs - Live Subscription Data',
      description,
      images: [
        {
          url: DEFAULT_OG_IMAGE,
          width: 1200,
          height: 630,
          alt: 'Current IPOs - IPO Dhan',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: 'Current IPOs - Live Subscription Data',
      description,
      images: [DEFAULT_OG_IMAGE],
    },
  };
}

/** Cut at the last whole word within `max` characters, so a description never ends mid-word. */
export function truncateAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:-]+$/, '');
}

/** Requirement 9.6: a pulled offer's title and share text say so, with no invitation, dates or price. */
function pulledIPOMetadata({ companyName, slug, description, status }: IPOMetadataParams): Metadata {
  const word = (status || '').toLowerCase();
  const fact =
    word === 'delisted' ? `${companyName} has been delisted.` : `The ${companyName} IPO has been ${word}.`;
  const label = `${companyName} IPO - ${word.charAt(0).toUpperCase()}${word.slice(1)}`;
  const fullTitle = `${label} | IPO Dhan`;
  const title = fullTitle.length <= 60 ? fullTitle : label;
  const metaDescription = truncateAtWord(description ? `${fact} ${description}` : fact, 160);
  const url = `${BASE_URL}/ipos/${slug}`;
  const image = { url: DEFAULT_OG_IMAGE, width: 1200, height: 630, alt: label };

  return {
    title,
    description: metaDescription,
    keywords: [`${companyName} IPO`, `${companyName} IPO ${word}`],
    alternates: { canonical: url },
    openGraph: {
      type: 'website',
      locale: 'en_IN',
      url,
      siteName: 'IPO Dhan',
      title: label,
      description: metaDescription,
      images: [image],
    },
    twitter: { card: 'summary_large_image', title: label, description: metaDescription, images: [DEFAULT_OG_IMAGE] },
  };
}

/**
 * Generate metadata for IPO detail page
 */
export function generateIPODetailMetadata(params: IPOMetadataParams): Metadata {
  const { companyName, slug, description, priceMin, priceMax, openDate } = params;
  if (isPulledStatus(params.status)) return pulledIPOMetadata(params);

  // Format price range if available
  const priceRange =
    priceMin && priceMax ? `₹${priceMin}-${priceMax}` : 'Price TBA';

  // Format open date if available
  const openDateStr = openDate
    ? new Date(openDate).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : 'TBA';

  // A44: Google shows about 60 characters of a title. Keep the brand only when the whole title fits.
  const fullTitle = `${companyName} IPO - Subscription & Financials | IPO Dhan`;
  const noBrandTitle = `${companyName} IPO - Subscription & Financials`;
  const title =
    fullTitle.length <= 60 ? fullTitle : noBrandTitle.length <= 60 ? noBrandTitle : `${companyName} IPO`;

  // Build meta description - include price range even when custom description is provided
  let metaDescription = description || `${companyName} IPO opens ${openDateStr}.`;

  // Append price range if available
  if (priceMin && priceMax) {
    const priceText =
      String(priceMin) === String(priceMax) ? `₹${priceMin}` : `₹${priceMin}-₹${priceMax}`;
    metaDescription = `${metaDescription} Price: ${priceText}.`;
  }

  // Append call-to-action if not using custom description
  if (!description) {
    metaDescription = `${metaDescription} Track live subscription and financials.`;
  }

  return {
    title,
    description: truncateAtWord(metaDescription, 160),
    keywords: [
      `${companyName} IPO`,
      `${companyName} subscription`,
      'IPO analysis',
      'IPO subscription status',
    ],
    alternates: {
      canonical: `${BASE_URL}/ipos/${slug}`,
    },
    openGraph: {
      type: 'website',
      locale: 'en_IN',
      url: `${BASE_URL}/ipos/${slug}`,
      siteName: 'IPO Dhan',
      title: `${companyName} IPO - Live Subscription & Analysis`,
      description: metaDescription,
      images: [
        {
          url: DEFAULT_OG_IMAGE,
          width: 1200,
          height: 630,
          alt: `${companyName} IPO Analysis`,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: `${companyName} IPO - Live Subscription & Analysis`,
      description: metaDescription,
      images: [DEFAULT_OG_IMAGE],
    },
  };
}

/**
 * Generate metadata for lot calculator page
 */
export function generateLotCalculatorMetadata(): Metadata {
  const title = 'IPO Lot Size Calculator | IPO Dhan';
  const description =
    'Calculate how many lots you can apply for based on your investment amount. Instant calculations for all current IPOs.';

  return {
    title,
    description,
    keywords: [
      'IPO lot calculator',
      'lot size calculator',
      'IPO investment calculator',
      'how many lots',
    ],
    alternates: {
      canonical: `${BASE_URL}/tools/lot-calculator`,
    },
    openGraph: {
      type: 'website',
      locale: 'en_IN',
      url: `${BASE_URL}/tools/lot-calculator`,
      siteName: 'IPO Dhan',
      title,
      description,
      images: [
        {
          url: DEFAULT_OG_IMAGE,
          width: 1200,
          height: 630,
          alt: 'IPO Lot Calculator - IPO Dhan',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [DEFAULT_OG_IMAGE],
    },
  };
}

/**
 * Generate metadata for IPO comparison tool
 */
export function generateComparisonToolMetadata(): Metadata {
  const title = 'IPO Comparison Tool | IPO Dhan';
  const description =
    'Compare multiple IPOs side-by-side. Analyze financials, subscription data, and listing performance to make informed investment decisions.';

  return {
    title,
    description,
    keywords: [
      'IPO comparison',
      'compare IPOs',
      'IPO analysis tool',
      'IPO comparison tool',
    ],
    alternates: {
      canonical: `${BASE_URL}/tools/compare`,
    },
    openGraph: {
      type: 'website',
      locale: 'en_IN',
      url: `${BASE_URL}/tools/compare`,
      siteName: 'IPO Dhan',
      title,
      description,
      images: [
        {
          url: DEFAULT_OG_IMAGE,
          width: 1200,
          height: 630,
          alt: 'IPO Comparison Tool - IPO Dhan',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [DEFAULT_OG_IMAGE],
    },
  };
}

/**
 * Generate metadata for registrars directory page
 */
export function generateRegistrarsMetadata(): Metadata {
  const title = 'IPO Registrars Directory | IPO Dhan';
  const description =
    'Complete directory of IPO registrars in India. Find contact details, allotment status links, and registrar-wise IPO listings.';

  return {
    title,
    description,
    keywords: [
      'IPO registrar',
      'registrar directory',
      'allotment status',
      'Link Intime',
      'KFin Technologies',
    ],
    alternates: {
      canonical: `${BASE_URL}/registrars`,
    },
    openGraph: {
      type: 'website',
      locale: 'en_IN',
      url: `${BASE_URL}/registrars`,
      siteName: 'IPO Dhan',
      title,
      description,
      images: [
        {
          url: DEFAULT_OG_IMAGE,
          width: 1200,
          height: 630,
          alt: 'IPO Registrars Directory - IPO Dhan',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [DEFAULT_OG_IMAGE],
    },
  };
}

/**
 * Generate metadata for market holidays page
 */
export function generateMarketHolidaysMetadata(): Metadata {
  const title = 'Market Holidays Calendar | IPO Dhan';
  const description =
    'NSE and BSE market holidays calendar. Plan your IPO applications around trading holidays and market closures.';

  return {
    title,
    description,
    keywords: [
      'market holidays',
      'NSE holidays',
      'BSE holidays',
      'trading holidays',
      'stock market holidays',
    ],
    alternates: {
      canonical: `${BASE_URL}/market-holidays`,
    },
    openGraph: {
      type: 'website',
      locale: 'en_IN',
      url: `${BASE_URL}/market-holidays`,
      siteName: 'IPO Dhan',
      title,
      description,
      images: [
        {
          url: DEFAULT_OG_IMAGE,
          width: 1200,
          height: 630,
          alt: 'Market Holidays Calendar - IPO Dhan',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [DEFAULT_OG_IMAGE],
    },
  };
}

/**
 * Generate metadata for historical IPOs page
 */
export function generateHistoricalIPOsMetadata(): Metadata {
  const title = 'Historical IPOs - Past IPO Performance | IPO Dhan';
  const description =
    'Browse historical IPO data with listing performance, subscription statistics, and post-listing returns. Learn from past IPOs.';

  return {
    title,
    description,
    keywords: [
      'historical IPOs',
      'past IPOs',
      'IPO performance',
      'IPO listing gains',
      'IPO returns',
    ],
    alternates: {
      canonical: `${BASE_URL}/history`,
    },
    openGraph: {
      type: 'website',
      locale: 'en_IN',
      url: `${BASE_URL}/history`,
      siteName: 'IPO Dhan',
      title,
      description,
      images: [
        {
          url: DEFAULT_OG_IMAGE,
          width: 1200,
          height: 630,
          alt: 'Historical IPOs - IPO Dhan',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [DEFAULT_OG_IMAGE],
    },
  };
}

/**
 * Generate metadata for a standalone explainer article
 */
export function generateExplainerMetadata({ path, title, description }: ExplainerMetadataParams): Metadata {
  const url = `${BASE_URL}${path}`;
  return {
    title: `${title} | IPO Dhan`,
    description,
    alternates: {
      canonical: url,
    },
    openGraph: {
      type: 'article',
      locale: 'en_IN',
      url,
      siteName: 'IPO Dhan',
      title,
      description,
      images: [
        {
          url: DEFAULT_OG_IMAGE,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [DEFAULT_OG_IMAGE],
    },
  };
}

/**
 * Generate metadata based on page type
 */
export function generateMetadata(
  pageType: MetadataPageType,
  params?: IPOMetadataParams | ExplainerMetadataParams,
): Metadata {
  switch (pageType) {
    case 'homepage':
      return generateHomepageMetadata();
    case 'ipo-listing':
      return generateIPOListingMetadata();
    case 'ipo-detail':
      if (!params || !('companyName' in params)) {
        throw new Error('IPO metadata params required for ipo-detail page');
      }
      return generateIPODetailMetadata(params);
    case 'lot-calculator':
      return generateLotCalculatorMetadata();
    case 'comparison-tool':
      return generateComparisonToolMetadata();
    case 'registrars':
      return generateRegistrarsMetadata();
    case 'market-holidays':
      return generateMarketHolidaysMetadata();
    case 'historical-ipos':
      return generateHistoricalIPOsMetadata();
    case 'explainer':
      if (!params || !('path' in params)) {
        throw new Error('Explainer metadata params required for explainer page');
      }
      return generateExplainerMetadata(params);
    default:
      return generateHomepageMetadata();
  }
}

/**
 * Convert IPO database model to metadata params
 */
export function ipoToMetadataParams(ipo: IPO): IPOMetadataParams {
  return {
    companyName: ipo.companyName,
    slug: ipo.slug,
    description: ipo.companyDescription,
    priceMin: ipo.priceRangeMin,
    priceMax: ipo.priceRangeMax,
    openDate: ipo.openDate,
    closeDate: ipo.closeDate,
    sector: ipo.sector,
    status: ipo.status,
  };
}
