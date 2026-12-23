'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { AdminRowEditLink } from '@/components/admin/AdminRowEditLink';
import { useAdminSession } from '@/hooks/useAdminSession';
import { nseQuoteUrl } from '@/lib/utils/nse-quote-url';

interface CompanyRow {
  slug: string;
  symbol: string | null;
  listingExchanges: string[] | null;
}

/**
 * Expandable Company Name Cell
 * Shows company name with expandable links for IPO Detail and Stock Quotes (AC#7, AC#8)
 */
export function PerformanceCompanyCell({ companyName, row }: { companyName: string; row: CompanyRow }) {
  const { slug } = row;
  const quoteUrl = nseQuoteUrl(row.symbol, row.listingExchanges);
  const [expanded, setExpanded] = useState(false);
  const { isAdmin } = useAdminSession();

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex min-h-11 items-center gap-1 text-left hover:text-primary transition-colors font-medium"
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} links for ${companyName}`}
      >
        {companyName}
        {expanded ? (
          <ChevronDown className="h-4 w-4 flex-shrink-0" />
        ) : (
          <ChevronRight className="h-4 w-4 flex-shrink-0" />
        )}
      </button>
      <AdminRowEditLink slug={slug} isAdmin={isAdmin} className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800 hover:bg-amber-100" />
      </div>
      {expanded && (
        <div className="whitespace-normal text-sm sm:pl-5">
          <Link
            href={`/ipos/${slug}`}
            className="flex min-h-11 items-center text-blue-600 hover:underline"
            aria-label={`View IPO details for ${companyName}`}
          >
            IPO Detail →
          </Link>
          {quoteUrl && (
            <a
              href={quoteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-11 items-center text-blue-600 hover:underline"
              aria-label={`View stock quotes for ${companyName} on NSE`}
            >
              Stock Quotes (NSE) ↗
            </a>
          )}
        </div>
      )}
    </div>
  );
}
