/**
 * Layout for IPO Comparison Tool
 *
 * Provides metadata and layout wrapper for the comparison page
 */

import { toJsonLdScript } from '@/lib/seo/structured-data';
import { Metadata } from 'next';
import { generateComparisonToolMetadata } from '@/lib/seo/metadata';

// ==================== METADATA ====================

export const metadata: Metadata = generateComparisonToolMetadata();

// ==================== LAYOUT COMPONENT ====================

export default function CompareLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      {/* Structured Data for Comparison Tool */}
      <script
        id="comparison-tool-schema"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: toJsonLdScript({
            '@context': 'https://schema.org',
            '@type': 'WebApplication',
            name: 'IPO Comparison Tool',
            description:
              'Compare 2-3 Indian IPOs side-by-side with detailed metrics including subscription, financials, and ratings',
            applicationCategory: 'FinanceApplication',
            offers: {
              '@type': 'Offer',
              price: '0',
              priceCurrency: 'INR',
            },
            featureList: [
              'Compare up to 3 IPOs simultaneously',
              'Subscription status comparison',
              'Financial metrics',
              'Rating and analysis comparison',
              'Shareable comparison URLs',
            ],
          }),
        }}
      />
      {children}
    </>
  );
}
