'use client';

/**
 * Historical IPOs Content Component
 *
 * Client component that handles data fetching and rendering for historical IPOs
 * Includes filtering, sorting, search, and pagination functionality
 */

import React, { useEffect, useRef, useState } from 'react';
import { useHistoricalFilters } from '@/contexts/HistoricalFiltersContext';
import type { HistoricalIPO } from '@/lib/repositories/types';
import { HistoricalFilters } from '@/components/history/HistoricalFilters';
import { HistoricalSearchBar } from '@/components/history/HistoricalSearchBar';
import { ResultsCount } from '@/components/history/ResultsCount';
import { DataFreshness } from '@/components/shared/DataFreshness';
import { HistoricalIPOTable } from '@/components/history/HistoricalIPOTable';
import { HistoricalPagination } from '@/components/history/HistoricalPagination';
import { EmptyState } from '@/components/history/EmptyState';
import { LoadingSkeleton } from '@/components/history/LoadingSkeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AlertCircle } from 'lucide-react';

interface HistoricalIPOResponse {
  data: HistoricalIPO[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    hasMore: boolean;
  };
}

interface HistoricalIPOsContentProps {
  availableSectors: string[];
  availableYears: string[];
  /**
   * Server-rendered rows for the page's initial filter set (T-473 / #201) —
   * `undefined` means the server fetch failed/was skipped (fall back to the
   * client fetch below); a defined array (including `[]`) means the server
   * data is authoritative for first paint and the client's first effect run
   * is skipped, mirroring `mainboard-performance-service.ts`'s contract.
   */
  initialData?: HistoricalIPO[];
  initialPagination?: HistoricalIPOResponse['pagination'];
  /** When the server read `initialData` (ISO). Passed down so server and browser print the same minute. */
  initialAsOf?: string;
}

export function HistoricalIPOsContent({
  availableSectors,
  availableYears,
  initialData,
  initialPagination,
  initialAsOf,
}: HistoricalIPOsContentProps) {
  const { filters, setPage } = useHistoricalFilters();
  const [ipos, setIpos] = useState<HistoricalIPO[]>(initialData ?? []);
  const [asOf, setAsOf] = useState<string | null>(initialData !== undefined ? (initialAsOf ?? null) : null);
  const [pagination, setPagination] = useState(
    initialPagination ?? {
      page: 1,
      limit: 20,
      total: 0,
      hasMore: false,
    }
  );
  const [loading, setLoading] = useState(initialData === undefined);
  const [error, setError] = useState<string | null>(null);
  // Skip the redundant client-side refetch on first mount when the server
  // already rendered this exact filter set's data.
  const hasServerData = useRef(initialData !== undefined);

  // Fetch historical IPOs data
  useEffect(() => {
    if (hasServerData.current) {
      hasServerData.current = false;
      return;
    }

    // A slow answer for an earlier page must not overwrite a later one.
    let stale = false;

    const fetchHistoricalIPOs = async () => {
      setLoading(true);
      setError(null);

      try {
        // Build query parameters
        const params = new URLSearchParams();
        if (filters.year !== 'All') params.set('year', filters.year);
        if (filters.sector !== 'All') params.set('sector', filters.sector);
        if (filters.performance !== 'All') params.set('performance', filters.performance);
        params.set('sort', filters.sort);
        params.set('sortOrder', filters.sortOrder);
        if (filters.searchQuery) params.set('search', filters.searchQuery);
        params.set('page', filters.page.toString());
        params.set('limit', '20');

        const response = await fetch(`/api/ipos/history?${params.toString()}`);

        if (!response.ok) {
          throw new Error('Failed to fetch historical IPOs');
        }

        const data: HistoricalIPOResponse = await response.json();
        // Guard against shape drift: the API returns a flat { data: [], pagination }.
        // A future contract change should surface as the error state, not a crash.
        if (!Array.isArray(data?.data) || !data?.pagination) {
          throw new Error('Unexpected response shape from /api/ipos/history');
        }
        if (stale) return;
        setIpos(data.data);
        setPagination(data.pagination);
        setAsOf(new Date().toISOString());
      } catch (err) {
        if (stale) return;
        console.error('Error fetching historical IPOs:', err);
        setError('Failed to load historical IPOs. Please try again later.');
      } finally {
        if (!stale) setLoading(false);
      }
    };

    fetchHistoricalIPOs();
    return () => {
      stale = true;
    };
  }, [filters]);

  return (
    <div className="min-h-screen">
      <div className="container mx-auto px-4 py-8">
        {/* Page Header */}
        <div className="mb-8">
          <h1 className="text-3xl lg:text-4xl font-bold mb-2">IPO History</h1>
          <p className="text-muted-foreground">
            Research past IPO performance, listing gains, and historical trends
          </p>
        </div>

        {/* Main Content Layout */}
        <div className="flex flex-col lg:flex-row gap-8">
          {/* Filters Sidebar (Desktop) / Drawer (Mobile) */}
          <HistoricalFilters availableSectors={availableSectors} availableYears={availableYears} />

          {/* Main Content Area */}
          {/* min-w-0: without it the wide table stretches this column and the whole page scrolls sideways */}
          <div className="min-w-0 flex-1 space-y-6">
            {/* Search Bar and Results Count */}
            <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
              <HistoricalSearchBar />
              {/* Stack freshness + count on mobile so the long IST timestamp and
                  the count don't wrap into ragged fragments (R27 #4). */}
              <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-3">
                {asOf && <DataFreshness asOf={asOf} />}
                <ResultsCount total={pagination.total} loading={loading} />
              </div>
            </div>

            {/* Error State */}
            {error && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {/* Loading State */}
            {loading && <LoadingSkeleton />}

            {/* Empty State */}
            {!loading && !error && ipos.length === 0 && <EmptyState />}

            {/* IPO List - Desktop Table View */}
            {!loading && !error && ipos.length > 0 && (
              <>
                {/* One table at every breakpoint — scrolls horizontally under a
                    sticky company column on mobile (R19 #1). */}
                <HistoricalIPOTable ipos={ipos} />

                {/* Pagination */}
                <div className="flex justify-center mt-8">
                  <HistoricalPagination
                    currentPage={pagination.page}
                    totalPages={
                      pagination.limit > 0
                        ? Math.max(1, Math.ceil(pagination.total / pagination.limit))
                        : 1
                    }
                    hasNext={pagination.hasMore}
                    hasPrev={pagination.page > 1}
                    onPageChange={(page) => {
                      setPage(page);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
