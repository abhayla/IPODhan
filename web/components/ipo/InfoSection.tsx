'use client';

import type { IndividualCategory } from '@ipodhan/shared/utils/retail-min-lots';
import { IPO, IpoDetails } from '@/lib/db/types';
import { formatIssueSizeCrores } from '@/lib/utils';
import { formatPriceBand } from '@/lib/utils/kpi-formatters';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatIPODate, getAccessibleDate, getISODate } from '@/lib/utils/date-formatter';
import { BLANK_TEXT } from '@/lib/ipo-detail/blank-reason';
import { dateCanStillArrive } from '@/lib/utils/date-awaited';
import { ISINDisplay } from './ISINDisplay';
import { RegistrarLogo } from '@/components/registrars/RegistrarLogo';
import { blankLabels, type BlankLabels } from '@/lib/ipo-detail/blank-label';
import { formatDistance } from 'date-fns';
import { useEffect, useState } from 'react';

/** Writers store { codes: string[], original: string } (nse-api-client, nse-detail-fields).
 * Show the printed codes; an unrecognised shape is hidden, never dumped as JSON. */
export function formatCategoryDetails(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  const codes = Array.isArray(value)
    ? value
    : value && typeof value === 'object' ? (value as { codes?: unknown }).codes : null;
  if (Array.isArray(codes)) {
    const list = codes.filter((c): c is string => typeof c === 'string' && c.trim() !== '').map((c) => c.trim());
    if (list.length > 0) return list.join(', ');
  }
  const original = value && typeof value === 'object' ? (value as { original?: unknown }).original : null;
  return typeof original === 'string' && original.trim() ? original.trim() : null;
}

interface InfoSectionProps {
  ipo: IPO & {
    registrarRelation?: {
      id: string;
      name: string;
      shortName: string | null;
      logoUrl: string | null;
      website: string | null;
      allotmentCheckUrl: string | null;
    } | null;
  };
  ipoDetails?: IpoDetails | null;
  /** What an empty value says (blank-label.ts). */
  blank?: BlankLabels;
  category?: IndividualCategory;
}

/**
 * InfoSection component displays key IPO information in key-value pairs
 * Includes dates, price range, lot size, face value, exchanges, and lead managers
 * Story 4.12: Added extended timeline dates with countdown/elapsed time
 */
export function InfoSection({ ipo, ipoDetails, blank, category = 'retail' }: InfoSectionProps) {
  const empty = blank ?? blankLabels();
  // "Today" / "in 3 days" depends on the clock and the zone, which differ between the server render
  // and the browser (React #418, issue #1347). Both sides render without it; it appears after mount.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => setNow(new Date()), []);
  const formatCurrency = (amount: number | null) => {
    if (amount === null) return BLANK_TEXT.UNCONFIRMED;
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 2,
    }).format(amount);
  };

  /**
   * Calculate time distance for countdown/elapsed time
   * Returns "In 3 days", "2 days ago", "Today", or null
   */
  const getTimeDistance = (dateString: string | null): string | null => {
    if (!dateString || !now) return null;

    try {
      const date = new Date(dateString);

      // Check if date is today (as an IST calendar day)
      const isToday = formatIPODate(date) === formatIPODate(now);
      if (isToday) return 'Today';

      // Calculate distance
      const distance = formatDistance(date, now, { addSuffix: true });
      return distance;
    } catch {
      return null;
    }
  };

  const canArrive = dateCanStillArrive(ipo.status);

  const categoryText = formatCategoryDetails(ipoDetails?.categoryDetails);

  const InfoRow = ({
    label,
    value,
    isDate,
    dateValue,
    timeDistance,
  }: {
    label: string;
    value: string | null;
    isDate?: boolean;
    dateValue?: string | null;
    timeDistance?: string | null;
  }) => (
    <div className="group flex flex-col gap-1 sm:flex-row sm:justify-between sm:gap-4 p-2 rounded-md transition-all duration-200 hover:bg-muted/30">
      <span className="text-sm font-medium text-muted-foreground uppercase tracking-wide">{label}</span>
      <div className="flex flex-col items-start sm:items-end gap-0.5">
        {isDate && dateValue ? (
          <time
            dateTime={getISODate(dateValue) || undefined}
            aria-label={getAccessibleDate(dateValue)}
            className="text-sm font-bold transition-colors duration-200 group-hover:text-primary"
          >
            {value || BLANK_TEXT.UNCONFIRMED}
          </time>
        ) : (
          <span className="text-sm font-bold break-words max-w-full sm:text-right transition-colors duration-200 group-hover:text-primary">{value || BLANK_TEXT.UNCONFIRMED}</span>
        )}
        {timeDistance ? (
          <span className="text-xs text-muted-foreground italic">
            {timeDistance}
          </span>
        ) : null}
      </div>
    </div>
  );

  return (
    <Card className="transition-all duration-300 hover:shadow-lg border-t-4 border-t-primary/20">
      <CardHeader className="bg-gradient-to-r from-background to-muted/20">
        <CardTitle>Allotment & Listing Details</CardTitle>
      </CardHeader>
      <CardContent className="pt-6">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-8">
          {/* Left Column — allotment lifecycle (Story 4.12). Open/Close/Price/
              Face Value/Lot/Issue Size were removed: they already render in the
              timeline + IPO Details table above (fact-triplication flagged by
              the 2026-07-02 blind review). */}
          <div className="space-y-2 animate-in fade-in slide-in-from-left-4 duration-500">
            {/* Story 4.12: Basis of Allotment Date.
                P3-15 (T-302): `ipoDetails.basisOfAllotmentDate` is a granular
                field that only some sources populate. `ipo.allotmentDate` (the
                same date the timeline widget already renders — IPOTimelineWidget
                milestone 5) is a reliable fallback: when it exists, allotment
                has genuinely happened and the "TBD" placeholder is false. */}
            {(() => {
              const allotmentDisplayDate = ipoDetails?.basisOfAllotmentDate ?? ipo.allotmentDate ?? null;
              if (!allotmentDisplayDate && ipo.status !== 'CLOSED') return null;
              return (
                <InfoRow
                  label="Basis of Allotment"
                  value={allotmentDisplayDate ? formatIPODate(allotmentDisplayDate) : empty.dates}
                  isDate={!!allotmentDisplayDate}
                  dateValue={allotmentDisplayDate}
                  timeDistance={getTimeDistance(allotmentDisplayDate)}
                />
              );
            })()}
            {/* Story 4.12: Initiation of Refunds Date */}
            {ipoDetails?.initiationOfRefundsDate || ipo.status === 'CLOSED' ? (
              <InfoRow
                label="Refunds Initiated"
                value={ipoDetails?.initiationOfRefundsDate ? formatIPODate(ipoDetails.initiationOfRefundsDate) : empty.dates}
                isDate={!!ipoDetails?.initiationOfRefundsDate}
                dateValue={ipoDetails?.initiationOfRefundsDate ?? null}
                timeDistance={getTimeDistance(ipoDetails?.initiationOfRefundsDate ?? null)}
              />
            ) : null}
            {/* Story 4.12: Credit of Shares Date */}
            {ipoDetails?.creditOfSharesDate || ipo.status === 'CLOSED' ? (
              <InfoRow
                label="Shares Credited"
                value={ipoDetails?.creditOfSharesDate ? formatIPODate(ipoDetails.creditOfSharesDate) : empty.dates}
                isDate={!!ipoDetails?.creditOfSharesDate}
                dateValue={ipoDetails?.creditOfSharesDate ?? null}
                timeDistance={getTimeDistance(ipoDetails?.creditOfSharesDate ?? null)}
              />
            ) : null}
            {ipo.listingDate || canArrive ? (
              <InfoRow
                label="Listing Date"
                value={ipo.listingDate ? formatIPODate(ipo.listingDate) : empty.dates}
                isDate={!!ipo.listingDate}
                dateValue={ipo.listingDate}
                timeDistance={getTimeDistance(ipo.listingDate)}
              />
            ) : null}
          </div>

          {/* Right Column */}
          <div className="space-y-2 animate-in fade-in slide-in-from-right-4 duration-500 delay-100">
            {/* ISIN Display (Story 4.9) */}
            <div className="group flex flex-col gap-1 sm:flex-row sm:justify-between sm:gap-4 p-2 rounded-md transition-all duration-200 hover:bg-muted/30">
              <ISINDisplay isin={ipo.isin} />
            </div>
            <InfoRow
              label="Listing Exchanges"
              value={
                ipo.listingExchanges && ipo.listingExchanges.length > 0
                  ? ipo.listingExchanges.join(', ')
                  : empty.exchanges
              }
            />
            {/* Registrar with Logo (Story 5.8) */}
            <div className="group flex flex-col gap-1 sm:flex-row sm:justify-between sm:gap-4 p-2 rounded-md transition-all duration-200 hover:bg-muted/30">
              <span className="text-sm font-medium text-muted-foreground uppercase tracking-wide">Registrar</span>
              <div className="flex items-center gap-2">
                {ipo.registrarRelation ? (
                  <>
                    <RegistrarLogo
                      logoUrl={ipo.registrarRelation.logoUrl}
                      registrarName={ipo.registrarRelation.name}
                      size={40}
                    />
                    {ipo.registrarRelation.website ? (
                      <a
                        href={ipo.registrarRelation.website}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm font-bold transition-colors duration-200 hover:text-primary hover:underline"
                      >
                        {ipo.registrarRelation.shortName || ipo.registrarRelation.name}
                      </a>
                    ) : (
                      <span className="text-sm font-bold transition-colors duration-200 group-hover:text-primary">
                        {ipo.registrarRelation.shortName || ipo.registrarRelation.name}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-sm font-bold transition-colors duration-200 group-hover:text-primary">
                    {ipo.registrar || empty.registrar}
                  </span>
                )}
              </div>
            </div>
            <InfoRow
              label="Lead Managers"
              value={
                ipo.leadManagers && ipo.leadManagers.length > 0
                  ? ipo.leadManagers.join(', ')
                  : empty.leadManagers
              }
            />
            {ipo.segment === 'SME' && ipoDetails?.marketMakerName ? (
              <InfoRow label="Market Maker" value={ipoDetails.marketMakerName} />
            ) : null}

            {/* NSE-specific High Priority Fields */}
            {ipoDetails?.sponsorBanks && ipoDetails.sponsorBanks.length > 0 ? (
              <InfoRow
                label="Sponsor Banks"
                value={ipoDetails.sponsorBanks.join(', ')}
              />
            ) : null}
            {/* A value cap does not describe an SME two-lot issue. */}
            {category !== 'sme_individual' && ipoDetails?.maxRetailSubscription ? (
              <InfoRow
                label="Max Retail Subscription"
                value={formatCurrency(Number(ipoDetails.maxRetailSubscription))}
              />
            ) : null}
            {ipoDetails?.maxEmployeeSubscription ? (
              <InfoRow
                label="Max Employee Subscription"
                value={formatCurrency(Number(ipoDetails.maxEmployeeSubscription))}
              />
            ) : null}
            {ipoDetails?.employeeDiscount ? (
              <InfoRow
                label="Employee Discount"
                value={`${formatCurrency(Number(ipoDetails.employeeDiscount))} per share`}
              />
            ) : null}
            {ipoDetails?.tickSize ? (
              <InfoRow
                label="Tick Size"
                value={formatCurrency(Number(ipoDetails.tickSize))}
              />
            ) : null}
            {ipoDetails?.ipoMarketTimings ? (
              <InfoRow
                label="Market Timings"
                value={ipoDetails.ipoMarketTimings}
              />
            ) : null}
            {categoryText ? (
              <InfoRow label="Category Details" value={categoryText} />
            ) : null}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
