import { toJsonLdScript } from '@/lib/seo/structured-data';
import { Metadata } from 'next';
import { generateMarketHolidaysMetadata } from '@/lib/seo/metadata';

export const metadata: Metadata = generateMarketHolidaysMetadata();

export default function MarketHolidaysLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      {/* Structured Data for Market Holidays Calendar */}
      <script
        id="market-holidays-schema"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: toJsonLdScript({
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: 'Market Holidays Calendar',
            description:
              'NSE and BSE market holidays calendar for planning IPO applications',
            url: 'https://ipodhan.com/market-holidays',
            mainEntity: {
              '@type': 'ItemList',
              name: 'Market Holidays',
              description: 'Trading holidays for NSE and BSE',
            },
          }),
        }}
      />
      {children}
    </>
  );
}
