'use client';

/**
 * IPOListingsTable Component
 *
 * Displays comprehensive IPO listings with performance data in a sortable table.
 */

import React, { useState } from 'react';
import { IpoPageLink } from '@/components/shared/IpoPageLink';
import { format } from 'date-fns';
import { formatIssueSizeCrores } from '@/lib/utils';
import { QuoteStamp } from '@/components/shared/QuoteStamp';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { ArrowUpDown, ArrowUp, ArrowDown } from 'lucide-react';
import type { IPOListingData } from '@/lib/services/ipo-listings-service';
import { AdminRowEditLink } from '@/components/admin/AdminRowEditLink';
import { useAdminSession } from '@/hooks/useAdminSession';

interface IPOListingsTableProps {
  data: IPOListingData[];
  onSort?: (field: string, order: 'asc' | 'desc') => void;
  currentSort?: { field: string; order: 'asc' | 'desc' };
}

export function IPOListingsTable({ data, onSort, currentSort }: IPOListingsTableProps) {
  const { isAdmin } = useAdminSession();
  const [sortField, setSortField] = useState(currentSort?.field || 'listingDate');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(currentSort?.order || 'desc');

  const handleSort = (field: string) => {
    const newOrder = sortField === field && sortOrder === 'desc' ? 'asc' : 'desc';
    setSortField(field);
    setSortOrder(newOrder);
    onSort?.(field, newOrder);
  };

  const SortIcon = ({ field }: { field: string }) => {
    if (sortField !== field) return <ArrowUpDown className="h-4 w-4 opacity-50" />;
    return sortOrder === 'asc' ? (
      <ArrowUp className="h-4 w-4" />
    ) : (
      <ArrowDown className="h-4 w-4" />
    );
  };

  const formatDate = (date: string | null) => {
    if (!date) return '-';
    try {
      return format(new Date(date), 'MMM dd, yyyy');
    } catch {
      return '-';
    }
  };

  const formatNumber = (num: number | null) => {
    if (num === null || num === undefined) return '-';
    return new Intl.NumberFormat('en-IN').format(num);
  };

  // OD-246: a served quote carries the exchange's own time; with no servable quote the cell is blank.
  const formatQuote = (num: number | null, asOf: string | null, isLast?: boolean, isHeld?: boolean) => {
    if (num === null || num === undefined) return '-';
    return (
      <>
        {formatNumber(num)}
        <QuoteStamp asOf={asOf} isLast={isLast} isHeld={isHeld} />
      </>
    );
  };

  const formatPercent = (percent: number | null) => {
    if (percent === null || percent === undefined) return '-';
    const isPositive = percent >= 0;
    return (
      <span className={isPositive ? 'text-green-600 font-semibold' : 'text-red-600 font-semibold'}>
        {isPositive ? '+' : ''}{percent.toFixed(2)}%
      </span>
    );
  };

  if (data.length === 0) {
    return (
      <div className="text-center py-12">
        <p className="text-gray-500 text-lg">No IPO listings found</p>
      </div>
    );
  }

  return (
    <div className="border rounded-lg overflow-hidden">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-[200px]">
                <button
                  onClick={() => handleSort('companyName')}
                  className="flex min-h-11 items-center gap-2 font-semibold hover:text-primary md:min-h-0"
                >
                  Company Name <SortIcon field="companyName" />
                </button>
              </TableHead>
              <TableHead className="min-w-[120px]">
                <button
                  onClick={() => handleSort('openDate')}
                  className="flex min-h-11 items-center gap-2 font-semibold hover:text-primary md:min-h-0"
                >
                  Issue Open <SortIcon field="openDate" />
                </button>
              </TableHead>
              <TableHead className="min-w-[120px]">
                <button
                  onClick={() => handleSort('closeDate')}
                  className="flex min-h-11 items-center gap-2 font-semibold hover:text-primary md:min-h-0"
                >
                  Issue Close <SortIcon field="closeDate" />
                </button>
              </TableHead>
              <TableHead className="min-w-[120px]">
                <button
                  onClick={() => handleSort('listingDate')}
                  className="flex min-h-11 items-center gap-2 font-semibold hover:text-primary md:min-h-0"
                >
                  Listing Date <SortIcon field="listingDate" />
                </button>
              </TableHead>
              <TableHead className="text-right min-w-[100px]">
                Issue Price (₹)
              </TableHead>
              <TableHead className="text-right min-w-[120px]">
                <button
                  onClick={() => handleSort('issueSize')}
                  className="flex min-h-11 items-center gap-2 ml-auto font-semibold hover:text-primary md:min-h-0"
                >
                  Issue Size (Cr) <SortIcon field="issueSize" />
                </button>
              </TableHead>
              <TableHead className="text-right min-w-[80px]">
                Lot Size
              </TableHead>
              <TableHead className="text-right min-w-[100px]">
                Overall
              </TableHead>
              <TableHead className="text-right min-w-[80px]">
                QIB
              </TableHead>
              <TableHead className="text-right min-w-[80px]">
                NII
              </TableHead>
              <TableHead className="text-right min-w-[80px]">
                Retail
              </TableHead>
              <TableHead className="min-w-[120px]">
                Allotment Date
              </TableHead>
              <TableHead className="text-right min-w-[120px]">
                Listing Price (₹)
              </TableHead>
              <TableHead className="text-right min-w-[120px]">
                Listing Close (₹)
              </TableHead>
              <TableHead className="text-right min-w-[100px]">
                <button
                  onClick={() => handleSort('listingDayGain')}
                  className="flex min-h-11 items-center gap-2 ml-auto font-semibold hover:text-primary md:min-h-0"
                >
                  Listing Gain % <SortIcon field="listingDayGain" />
                </button>
              </TableHead>
              <TableHead className="text-right min-w-[160px]">
                Current Price / Last Price BSE (₹)
              </TableHead>
              <TableHead className="text-right min-w-[160px]">
                Current Price / Last Price NSE (₹)
              </TableHead>
              <TableHead className="text-right min-w-[100px]">
                <button
                  onClick={() => handleSort('currentGain')}
                  className="flex min-h-11 items-center gap-2 ml-auto font-semibold hover:text-primary md:min-h-0"
                >
                  Current Gain % <SortIcon field="currentGain" />
                </button>
              </TableHead>
              <TableHead className="text-right min-w-[120px]">
                Market Cap (Cr)
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map((ipo) => (
              <TableRow key={ipo.id}>
                <TableCell className="font-medium">
                  <IpoPageLink
                    slug={ipo.slug}
                    offeringType={ipo.offeringType}
                    className="inline-flex min-h-11 items-center text-primary hover:underline md:min-h-0"
                    plainClassName="inline-flex min-h-11 items-center md:min-h-0"
                  >
                    {ipo.companyName}
                  </IpoPageLink>
                  <Badge variant="outline" className="ml-2 text-xs">
                    {ipo.segment}
                  </Badge>
                  <AdminRowEditLink slug={ipo.slug} isAdmin={isAdmin} className="ml-2 inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800 hover:bg-amber-100 align-middle" />
                </TableCell>
                <TableCell>{formatDate(ipo.openDate)}</TableCell>
                <TableCell>{formatDate(ipo.closeDate)}</TableCell>
                <TableCell>{formatDate(ipo.listingDate)}</TableCell>
                <TableCell className="text-right">{formatNumber(ipo.issuePrice)}</TableCell>
                <TableCell className="text-right">{formatIssueSizeCrores(ipo.issueSize)}</TableCell>
                <TableCell className="text-right">{formatNumber(ipo.lotSize)}</TableCell>
                <TableCell className="text-right">
                  {ipo.subscriptionOverall ? `${ipo.subscriptionOverall.toFixed(2)}x` : '-'}
                </TableCell>
                <TableCell className="text-right">
                  {ipo.subscriptionQIB ? `${ipo.subscriptionQIB.toFixed(2)}x` : '-'}
                </TableCell>
                <TableCell className="text-right">
                  {ipo.subscriptionNII ? `${ipo.subscriptionNII.toFixed(2)}x` : '-'}
                </TableCell>
                <TableCell className="text-right">
                  {ipo.subscriptionRetail ? `${ipo.subscriptionRetail.toFixed(2)}x` : '-'}
                </TableCell>
                <TableCell>{formatDate(ipo.allotmentDate)}</TableCell>
                <TableCell className="text-right">
                  {formatNumber(ipo.listingPrice)}
                  {ipo.listingPriceExchange && <span className="block text-xs text-muted-foreground">From {ipo.listingPriceExchange}</span>}
                </TableCell>
                <TableCell className="text-right">
                  {formatNumber(ipo.listingDayClosePrice)}
                  {ipo.listingCloseExchange && <span className="block text-xs text-muted-foreground">From {ipo.listingCloseExchange}</span>}
                </TableCell>
                <TableCell className="text-right">{formatPercent(ipo.listingDayGainPercent)}</TableCell>
                <TableCell className="text-right">{formatQuote(ipo.currentPriceBSE, ipo.currentPriceBSEAsOf, ipo.currentPriceIsLast, ipo.currentPriceBSEIsHeld)}</TableCell>
                <TableCell className="text-right">{formatQuote(ipo.currentPriceNSE, ipo.currentPriceNSEAsOf, ipo.currentPriceIsLast, ipo.currentPriceNSEIsHeld)}</TableCell>
                <TableCell className="text-right">{formatPercent(ipo.currentGainPercent)}</TableCell>
                <TableCell className="text-right">{formatNumber(ipo.marketCap)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
