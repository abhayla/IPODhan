/**
 * Historical IPOs Page
 *
 * Displays historical IPO performance with filtering, sorting, and search
 * Route: /history
 * Story: 6.2 - Historical IPOs Page
 */

import { toJsonLdScript } from '@/lib/seo/structured-data';
import React from 'react';
import { Metadata } from 'next';
import { HistoricalFiltersProvider } from '@/contexts/HistoricalFiltersContext';
import { HistoricalIPOsContent } from './HistoricalIPOsContent';
import { db } from '@/lib/db';
import { ipos } from '@/lib/db';
import { sql, eq, and } from 'drizzle-orm';
import { publicIpoVisible } from '@/lib/repositories/public-ipo-visibility';
import { getHistoricalIPOsData } from '@/lib/services/historical-ipos-service';

// SEO Metadata
export const metadata: Metadata = {
  title: 'IPO History - Past IPO Performance | IPODhan',
  description:
    'Research historical IPO performance in India. View listing gains, subscription data, and learn from past IPO trends.',
  keywords: [
    'IPO history',
    'past IPO performance',
    'listing gains',
    'IPO trends',
    'historical IPO data India',
  ],
  openGraph: {
    title: 'IPO History - Past IPO Performance | IPODhan',
    description: 'Research historical IPO performance in India.',
    url: 'https://ipodhan.com/history',
    type: 'website',
    siteName: 'IPODhan',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'IPO History - Past IPO Performance | IPODhan',
    description: 'Research historical IPO performance in India.',
  },
};

// ISR with 1-hour revalidation
export const revalidate = 3600;

interface HistoricalIPOsPageProps {
  searchParams: Promise<{
    year?: string;
    sector?: string;
    performance?: string;
    sort?: string;
    sortOrder?: string;
    search?: string;
    page?: string;
  }>;
}

export default async function HistoricalIPOsPage({ searchParams }: HistoricalIPOsPageProps) {
  const params = await searchParams;

  // Fetch available sectors and years from database for filter options
  // Query for distinct sectors from historical (LISTED, past-dated) IPOs
  const sectorsQuery = await db
    .selectDistinct({ sector: ipos.sector })
    .from(ipos)
    .where(
      and(
        eq(ipos.status, 'LISTED'),
        sql`${ipos.listingDate} IS NOT NULL`,
        sql`${ipos.listingDate} < CURRENT_DATE`,
        sql`${ipos.sector} IS NOT NULL`,
        publicIpoVisible()
      )
    )
    .execute();

  const availableSectors = sectorsQuery
    .map((row) => row.sector)
    .filter((sector): sector is string => sector !== null)
    .sort();

  // Query for distinct years from historical IPOs
  const yearsQuery = await db
    .select({
      year: sql<number>`EXTRACT(YEAR FROM ${ipos.listingDate})::integer`,
    })
    .from(ipos)
    .where(
      and(
        eq(ipos.status, 'LISTED'),
        sql`${ipos.listingDate} IS NOT NULL`,
        sql`${ipos.listingDate} < CURRENT_DATE`,
        publicIpoVisible()
      )
    )
    .groupBy(sql`EXTRACT(YEAR FROM ${ipos.listingDate})`)
    .orderBy(sql`EXTRACT(YEAR FROM ${ipos.listingDate}) DESC`)
    .execute();

  const availableYears = yearsQuery
    .map((row) => row.year.toString())
    .filter((year): year is string => year !== null);

  // Server-render the default (or link-shared) filter set's rows so the
  // first paint carries real data instead of chrome + "Loading..." — the
  // client (HistoricalIPOsContent) skips its own first fetch when this is
  // defined, per the mainboard-performance-service pattern (T-473 / #201).
  const initialFilters = {
    year: params.year || 'All',
    sector: params.sector || 'All',
    performance: (params.performance as 'All' | 'Positive' | 'Negative') || 'All',
    sort: (params.sort as 'listing_date' | 'listing_gain' | 'subscription') || 'listing_date',
    sortOrder: (params.sortOrder as 'ASC' | 'DESC') || 'DESC',
    search: params.search || undefined,
    page: params.page ? parseInt(params.page, 10) : 1,
    limit: 20,
  };
  const initialResult = await getHistoricalIPOsData({
    year: initialFilters.year,
    sector: initialFilters.sector === 'All' ? undefined : initialFilters.sector,
    performance: initialFilters.performance,
    sort: initialFilters.sort,
    sortOrder: initialFilters.sortOrder.toLowerCase() as 'asc' | 'desc',
    search: initialFilters.search,
    page: initialFilters.page,
    limit: initialFilters.limit,
  });

  const initialAsOf = new Date().toISOString();

  // Structured data (JSON-LD) for SEO
  const structuredData = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'IPO History - Past IPO Performance',
    description: 'Research historical IPO performance in India',
    url: 'https://ipodhan.com/history',
    mainEntity: {
      '@type': 'ItemList',
      name: 'Historical IPOs',
      description: 'List of past IPOs with performance data',
    },
  };

  return (
    <>
      {/* JSON-LD Structured Data */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(structuredData) }}
      />

      <HistoricalFiltersProvider
        initialFilters={{
          year: params.year || 'All',
          sector: params.sector || 'All',
          performance: (params.performance as 'All' | 'Positive' | 'Negative') || 'All',
          sort: (params.sort as 'listing_date' | 'listing_gain' | 'subscription') || 'listing_date',
          sortOrder: (params.sortOrder as 'ASC' | 'DESC') || 'DESC',
          searchQuery: params.search || '',
          search: params.search || '',
          page: params.page ? parseInt(params.page, 10) : 1,
          limit: 20,
        }}
      >
        {/* No Suspense here (A30): the boundary was still pending at the first flush, so the
            first HTML carried "Loading..." and the table arrived hidden until scripts ran.
            Nothing below suspends by design; useSearchParams lives in the provider above. */}
        <HistoricalIPOsContent
          availableSectors={availableSectors}
          availableYears={availableYears}
          initialData={initialResult?.data}
          initialAsOf={initialResult ? initialAsOf : undefined}
          initialPagination={
            initialResult
              ? {
                  page: initialResult.meta.page,
                  limit: initialResult.meta.limit,
                  total: initialResult.meta.total,
                  hasMore: initialResult.meta.hasNext,
                }
              : undefined
          }
        />
      </HistoricalFiltersProvider>
    </>
  );
}
