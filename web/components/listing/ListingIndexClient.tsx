'use client';

/**
 * Listing Index Client (spec L1 — status-tabbed single table).
 *
 * Replaces the card-grid landing composition (summary cards + 6 content-section
 * grids + nav cards + a separate detailed table) with:
 *   - a KPI ribbon (Total / Open / Upcoming)
 *   - status TABS (Open · Upcoming · Recently listed · All), each rendering ONE
 *     table via the shared DataTable
 *
 * Shared by /mainboard-ipos and /sme-ipos (segment differs only in labels).
 *
 * Listing-gain data comes from the REAL listing_performance table (gainsMap);
 * a missing id renders an em dash (data gap #89/#98) — never a fabricated value.
 */

import { useMemo, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import {
  DataTable,
  type ColumnDef,
  getAvailableYears,
} from '@/components/shared/DataTable';
import { SubscriptionBar } from '@/components/shared/SubscriptionBar';
import { MonogramChip } from '@/components/shared/MonogramChip';
import { DataFreshness } from '@/components/shared/DataFreshness';
import type { IPO } from '@/lib/db/types';
import type { ListingGainsMap } from '@/lib/services/listing-gains-service';
import type { LiveMetricsMap } from '@/lib/services/live-metrics-service';
import { formatIssueSizeCroresBare } from '@/lib/utils';
import { formatIPODate, getAccessibleDate } from '@/lib/utils/date-formatter';
import { formatPriceBand } from '@/lib/utils/kpi-formatters';
import { AdminRowEditLink } from '@/components/admin/AdminRowEditLink';
import { useAdminSession } from '@/hooks/useAdminSession';
import { IpoStatusChip, StatusDot, StatusSrLabel, getDisplayStatus, useCutoffNow } from './ipo-status';
import { LiveFigureAsAt } from '@/components/ipo-detail/FieldProvenanceLine';
import { ListingKpiRibbon, type RibbonCell } from './ListingKpiRibbon';

const PAGE_SIZE = 25;

type SectionKey = 'upcoming' | 'open' | 'closed' | 'listed';

// A closed IPO waits about three trading days for its listing. Older rows that
// are still not listed are archive material, not "closed" news.
const CLOSED_WINDOW_DAYS = 30;

interface ListingIndexClientProps {
  /** Lots in the smallest individual application, per IPO id (SME rows; see minLotsByIpoId). */
  minLotsById?: Record<string, number | null>;
  segmentLabel: string; // "Mainboard" | "SME"
  data: IPO[]; // year-filtered detailed list
  allTimeTotal: number; // metrics.totalIPOs (all-time, all years)
  gainsMap: ListingGainsMap;
  liveMetricsMap: LiveMetricsMap; // latest subscription for live (open) IPOs
  initialYear: number;
  asOf: string; // ISO server render/fetch time for the freshness stamp
}

/** Colored, signed listing-gain cell — real value or an honest em dash. */
function gainCell(gain: number | null | undefined) {
  if (gain === null || gain === undefined) {
    return <span className="text-gray-400">—</span>;
  }
  const positive = gain >= 0;
  return (
    <span className={positive ? 'font-semibold text-green-600' : 'font-semibold text-red-600'}>
      {positive ? '+' : ''}
      {gain.toFixed(2)}%
    </span>
  );
}

/** Subscription heat-bar + multiple (x) — real value or an honest em dash. */
function subCell(sub: number | null | undefined, asAt: string | null | undefined) {
  return (
    <>
      <SubscriptionBar value={sub} />
      {sub != null && <LiveFigureAsAt compact at={asAt} />}
    </>
  );
}


function dateCell(value: string | null) {
  if (!value) return <span className="text-gray-400">TBA</span>;
  return <time dateTime={value} title={getAccessibleDate(value)}>{formatIPODate(value)}</time>;
}

/** One empty token across the grid: map the formatters' 'N/A' to an em dash. */
function orDash(value: string) {
  return value === 'N/A' ? <span className="text-gray-400">—</span> : value;
}

/** Muted second line: "Mainboard · Technology" (segment + sector when known). */
// A always-present second line gives the mobile rows history's dense, uniform
// 2-line rhythm (R28 #4): sector when known (it varies and adds real value),
// otherwise the relevant date. Never empty → every row is the same height.
// Exported for the item 2 slice 3a fix-round unit test (no full-component
// render needed to cover the null-segment fallback branch).
export function companySubline(ipo: IPO): string {
  if (ipo.sector) return ipo.sector;
  const d = ipo.listingDate ?? ipo.openDate ?? ipo.closeDate;
  if (d) {
    try {
      return new Date(d).toLocaleDateString('en-IN', {
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Kolkata',
      });
    } catch {
      /* fall through */
    }
  }
  // Item 2 slice 3a fix round: this slice increases NULL segment volume --
  // an unknown segment must never render as "Mainboard" (em dash is this
  // codebase's convention for an unknown/missing value, see orDash() above).
  if (ipo.segment === 'SME') return 'SME';
  if (ipo.segment === 'MAINBOARD') return 'Mainboard';
  return '—';
}

function companyCol(isAdmin: boolean): ColumnDef<IPO> {
  return {
    key: 'companyName',
    header: 'Company',
    sortable: false,
    searchable: false,
    render: (value, row) => (
      <>
        {/* Round-1 review on #107: the in-Link dot below is decorative (keeps
            the link's accessible name exactly the company name); this sibling
            carries the status for AT on mobile, where the Status column
            (mobileHidden, "hidden md:table-cell") is out of the a11y tree. */}
        <StatusSrLabel ipo={row} />
        <Link
          href={`/ipos/${row.slug}`}
          title={value}
          className="group flex items-center gap-2 text-gray-900 hover:text-primary"
        >
        {/* Status as a dot on mobile (the standalone Status column is hidden < md
            so a value column leads the horizontal scroll) — R27 #1 */}
        <StatusDot ipo={row} className="md:hidden" decorative />
        {/* Monogram is desktop-only — on the narrow mobile pinned cell the status
            dot + name are the signal; the avatar just costs name width (R32 #1). */}
        <span className="hidden shrink-0 sm:inline-flex">
          <MonogramChip name={value} />
        </span>
        <span className="min-w-0">
          {/* Uniform 2-line cell (R28 #4): name (single-line truncate, full name
              via tooltip) over an always-present sub-label → dense + even rows. */}
          <span className="block max-w-[300px] truncate font-medium leading-tight group-hover:underline">
            {value}
          </span>
          <span className="block truncate text-xs leading-tight text-muted-foreground">
            {companySubline(row)}
          </span>
        </span>
        </Link>
        {/* §9.2 item 14 (OD-110): admin-only Edit link into the IPO detail page's editor. */}
        <AdminRowEditLink slug={row.slug} isAdmin={isAdmin} className="ml-1 inline-flex shrink-0 items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800 hover:bg-amber-100" />
      </>
    ),
  };
}

const statusCol: ColumnDef<IPO> = {
  key: 'status',
  header: 'Status',
  sortable: false,
  searchable: false,
  // Full chip on desktop; on mobile the dot lives in the Company cell instead so a
  // value column leads the horizontal scroll (R27 #1).
  mobileHidden: true,
  render: (_v, row) => <IpoStatusChip ipo={row} />,
};

const openCol: ColumnDef<IPO> = {
  key: 'openDate',
  header: 'Open',
  sortable: true,
  searchable: false,
  align: 'right',
    className: 'tabular-nums',
  render: (v) => dateCell(v),
};

const closeCol: ColumnDef<IPO> = {
  key: 'closeDate',
  header: 'Close',
  sortable: true,
  searchable: false,
  align: 'right',
    className: 'tabular-nums',
  render: (v) => dateCell(v),
};

const priceBandCol: ColumnDef<IPO> = {
  key: 'priceRangeMax',
  header: 'Price band',
  sortable: true,
  searchable: false,
  align: 'right',
  className: 'tabular-nums',
  render: (_v, row) => orDash(formatPriceBand(row.priceRangeMin, row.priceRangeMax)),
};

// Min investment = smallest individual application in lots × lot × upper band. An SME row with no
// verified lot count stays blank: one lot would understate it by half.
export const minInvestColumn = (minLotsById: Record<string, number | null>): ColumnDef<IPO> => ({
  key: 'minInvest',
  header: 'Min invest',
  sortable: false,
  searchable: false,
  align: 'right',
  className: 'tabular-nums',
  render: (_v, row) => {
    const lot = row.lotSize;
    const price = row.priceRangeMax;
    const lots = row.segment === 'SME' ? minLotsById[row.id] ?? null : 1;
    if (!lot || !price || !lots) return <span className="text-gray-400">—</span>;
    return orDash(formatPriceBand(lots * lot * price, lots * lot * price));
  },
});

// Unit ("₹ Cr") lives in the header so the value column is a clean numeric ruler.
const issueSizeCol: ColumnDef<IPO> = {
  key: 'issueSize',
  header: 'Issue size (₹ Cr)',
  sortable: true,
  searchable: false,
  align: 'right',
  className: 'tabular-nums',
  render: (v) => orDash(formatIssueSizeCroresBare(v)),
};

export function ListingIndexClient({
  segmentLabel,
  data,
  allTimeTotal,
  gainsMap,
  liveMetricsMap,
  initialYear,
  asOf,
  minLotsById = {},
}: ListingIndexClientProps) {
  const minInvestCol = minInvestColumn(minLotsById);
  const router = useRouter();
  const pathname = usePathname();
  const { isAdmin } = useAdminSession();
  const [archivePage, setArchivePage] = useState(1);
  const [sort, setSort] = useState<{ section: SectionKey; field: string; order: 'asc' | 'desc' } | null>(null);

  // Sort value for a row+field — resolves the derived columns (gain/sub live
  // in the maps, not on the row) so click-to-sort works on every column.
  const sortValue = (ipo: IPO, field: string): number | string | null => {
    switch (field) {
      case 'listingGainPercent':
        return gainsMap[ipo.id]?.listingGainPercent ?? null;
      case 'subscription':
        return liveMetricsMap[ipo.id]?.totalSubscription ?? null;
      case 'priceRangeMax':
        return ipo.priceRangeMax ?? null;
      case 'issueSize':
        return ipo.issueSize ? parseFloat(ipo.issueSize) : null;
      case 'openDate':
      case 'closeDate':
      case 'listingDate': {
        const v = ipo[field];
        return v ? new Date(v).getTime() : null;
      }
      default:
        return (ipo[field as keyof IPO] as string | number | null) ?? null;
    }
  };

  const handleSort = (section: SectionKey) => (field: string, order: 'asc' | 'desc') => {
    setSort({ section, field, order });
    if (section === 'listed') setArchivePage(1);
  };

  const sortRows = (section: SectionKey, rows: IPO[]): IPO[] => {
    if (!sort || sort.section !== section) return rows;
    const dir = sort.order === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = sortValue(a, sort.field);
      const vb = sortValue(b, sort.field);
      if (va === null && vb === null) return 0;
      if (va === null) return 1; // nulls always last
      if (vb === null) return -1;
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
      return 0;
    });
  };

  // OD-220: tabs follow the same cut-off clock as the chips (null until hydrated, then the current minute).
  const cutoffNow = useCutoffNow();
  const { openIpos, upcomingIpos, closedIpos, listedIpos } = useMemo(() => {
    const openIpos: IPO[] = [];
    const upcomingIpos: IPO[] = [];
    const closedIpos: IPO[] = [];
    const listedIpos: IPO[] = [];
    const cutoff = Date.now() - CLOSED_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    for (const ipo of data) {
      const s = getDisplayStatus(ipo, cutoffNow).status;
      if (s === 'open' || s === 'closingSoon') openIpos.push(ipo);
      else if (s === 'upcoming') upcomingIpos.push(ipo);
      else if (s === 'closed' && ipo.closeDate && new Date(ipo.closeDate).getTime() >= cutoff) {
        closedIpos.push(ipo);
      } else listedIpos.push(ipo); // listed, old closed, withdrawn, postponed, delisted
    }
    const byDate = (field: 'openDate' | 'closeDate' | 'listingDate', dir: 1 | -1) => (a: IPO, b: IPO) => {
      if (!a[field]) return 1;
      if (!b[field]) return -1;
      return dir * (new Date(a[field] as string).getTime() - new Date(b[field] as string).getTime());
    };
    upcomingIpos.sort(byDate('openDate', 1)); // soonest first
    closedIpos.sort(byDate('closeDate', -1)); // newest first
    listedIpos.sort(byDate('listingDate', -1));
    return { openIpos, upcomingIpos, closedIpos, listedIpos };
  }, [data, cutoffNow]);

  const gainColumn: ColumnDef<IPO> = {
    key: 'listingGainPercent',
    header: 'Listing gain',
    sortable: true,
    searchable: false,
    align: 'right',
    className: 'tabular-nums',
    render: (_v, row) => gainCell(gainsMap[row.id]?.listingGainPercent),
  };

  // Live decision columns — only on the Open tab, where subscription is
  // actually populated (adding them to the mostly-listed All tab would create
  // empty columns).
  const subColumn: ColumnDef<IPO> = {
    key: 'subscription',
    header: 'Sub.',
    sortable: true,
    searchable: false,
    align: 'right',
    render: (_v, row) => subCell(liveMetricsMap[row.id]?.totalSubscription, liveMetricsMap[row.id]?.subscriptionAsAt),
  };

  const listingDateCol: ColumnDef<IPO> = {
    key: 'listingDate',
    header: 'Listing',
    sortable: true,
    searchable: false,
    align: 'right',
    className: 'tabular-nums',
    render: (v, row) => {
      if ((row as IPO & { listingNotConfirmed?: boolean }).listingNotConfirmed) return <span className="text-amber-800">Not confirmed</span>;
      // OD-388: the listed section has no status column, so this cell says why there is no date.
      if (row.status === 'WITHDRAWN') return <span className="text-amber-800">Withdrawn</span>;
      return dateCell(v);
    },
  };

  // Column ORDER = value-first (R22 #1): the money column the persona came for
  // sits right after Company/Status so it is visible on mobile (where the table
  // scrolls under the pinned Company column) — not buried last off-screen.
  // Open IPOs are live → subscription is the decision data.
  const openColumns: ColumnDef<IPO>[] = [
    companyCol(isAdmin),
    statusCol,
    subColumn,
    priceBandCol,
    minInvestCol,
    openCol,
    closeCol,
  ];
  // Upcoming IPOs are not open yet — the open date + price band are what matters.
  const upcomingColumns: ColumnDef<IPO>[] = [
    companyCol(isAdmin),
    statusCol,
    openCol,
    priceBandCol,
    minInvestCol,
    closeCol,
    issueSizeCol,
  ];
  // Listed → the listing gain is the headline; lead with it.
  const listedColumns: ColumnDef<IPO>[] = [
    companyCol(isAdmin),
    gainColumn,
    listingDateCol,
    priceBandCol,
    issueSizeCol,
  ];
  // Closed, not yet listed: the close date and listing date are the news.
  const closedColumns: ColumnDef<IPO>[] = [
    companyCol(isAdmin),
    statusCol,
    closeCol,
    listingDateCol,
    priceBandCol,
    issueSizeCol,
  ];

  const handleYearChange = (newYear: string) => {
    setArchivePage(1);
    const params = new URLSearchParams(window.location.search);
    params.set('year', newYear);
    router.push(`${pathname}?${params.toString()}`);
  };

  // Richer stat strip (R15 #20): pack 6 honest metrics vs the old 3-card row.
  const listedCount = listedIpos.filter((i) => getDisplayStatus(i).status === 'listed').length;
  const listedGains = listedIpos
    .map((i) => gainsMap[i.id]?.listingGainPercent)
    .filter((g): g is number => g !== null && g !== undefined);
  const avgGain =
    listedGains.length > 0
      ? listedGains.reduce((a, b) => a + b, 0) / listedGains.length
      : null;
  const totalRaisedCr = data.reduce((sum, ipo) => {
    const n = ipo.issueSize ? parseFloat(ipo.issueSize) : 0;
    const cr = n / 10000000;
    return sum + (Number.isFinite(cr) && cr >= 0.01 && cr <= 100000 ? cr : 0);
  }, 0);
  const ribbonCells: RibbonCell[] = [
    { label: 'Total IPOs', value: allTimeTotal },
    { label: 'Open now', value: openIpos.length },
    { label: 'Upcoming', value: upcomingIpos.length },
    { label: `Listed ${initialYear}`, value: listedCount },
    {
      label: 'Avg listing gain',
      value: avgGain !== null ? `${avgGain >= 0 ? '+' : ''}${avgGain.toFixed(1)}%` : '—',
      tone: avgGain === null ? 'default' : avgGain >= 0 ? 'gain' : 'loss',
    },
    {
      label: 'Raised (₹ Cr)',
      value:
        totalRaisedCr > 0
          ? totalRaisedCr.toLocaleString('en-IN', { maximumFractionDigits: 0 })
          : '—',
    },
  ];

  const sections: {
    key: SectionKey;
    label: string;
    hint: string;
    empty: string;
    rows: IPO[];
    columns: ColumnDef<IPO>[];
  }[] = [
    {
      key: 'upcoming',
      label: 'Upcoming',
      hint: 'Announced issues, soonest first.',
      empty: `No upcoming ${segmentLabel} IPOs announced yet.`,
      rows: upcomingIpos,
      columns: upcomingColumns,
    },
    {
      key: 'open',
      label: 'Open',
      hint: 'Bidding is on now.',
      empty: `No ${segmentLabel} IPOs are open right now.`,
      rows: openIpos,
      columns: openColumns,
    },
    {
      key: 'closed',
      label: 'Closed',
      hint: `Bidding ended in the last ${CLOSED_WINDOW_DAYS} days; awaiting listing.`,
      empty: `No ${segmentLabel} IPOs are waiting to list.`,
      rows: closedIpos,
      columns: closedColumns,
    },
    {
      key: 'listed',
      label: 'Listed',
      hint: 'Past issues with listing gains. Withdrawn, postponed and older unlisted issues are shown here too. Pick a year.',
      empty: `No listed ${segmentLabel} IPOs for ${initialYear}.`,
      rows: listedIpos,
      columns: listedColumns,
    },
  ];

  return (
    <div className="space-y-5">
      <ListingKpiRibbon cells={ribbonCells} />

      <div className="flex justify-end">
        <DataFreshness asOf={asOf} />
      </div>

      <nav aria-label={`${segmentLabel} IPO sections`} className="flex flex-wrap gap-2">
        {sections.map((sec) => (
          <a
            key={sec.key}
            href={`#${sec.key}`}
            className="inline-flex min-h-[44px] items-center rounded-full border border-border px-4 text-sm text-gray-700 hover:border-primary hover:text-primary"
          >
            {sec.label}
            <span className="ml-1.5 text-xs text-gray-400">{sec.rows.length}</span>
          </a>
        ))}
      </nav>

      {sections.map((sec) => (
        <section
          key={sec.key}
          id={sec.key}
          aria-labelledby={`${sec.key}-heading`}
          className="scroll-mt-24 space-y-3"
        >
          <h2 id={`${sec.key}-heading`} className="text-lg font-semibold text-gray-900">
            {sec.label} {segmentLabel} IPOs
            <span className="ml-2 text-sm font-normal text-gray-400">{sec.rows.length}</span>
          </h2>
          <p className="text-sm text-gray-500">{sec.hint}</p>
          {sec.key === 'listed' && (
            <div className="flex items-center gap-2">
              <label htmlFor="listing-year" className="text-sm font-medium text-gray-600">
                Year
              </label>
              <select
                id="listing-year"
                value={String(initialYear)}
                onChange={(e) => handleYearChange(e.target.value)}
                className="h-11 rounded-md border border-border bg-white px-2 text-sm"
              >
                {getAvailableYears(String(initialYear)).map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
          )}
          {/* One table system at every breakpoint: scrolls horizontally under a
              sticky company column on mobile (R19 #1). */}
          <DataTable
            data={sortRows(sec.key, sec.rows)}
            columns={sec.columns}
            emptyMessage={sec.empty}
            onRowClick={(row) => router.push(`/ipos/${row.slug}`)}
            onSort={handleSort(sec.key)}
            currentSort={sort && sort.section === sec.key ? sort : undefined}
            enablePagination={sec.key === 'listed'}
            paginationConfig={
              sec.key === 'listed'
                ? {
                    pageSize: PAGE_SIZE,
                    currentPage: archivePage,
                    totalRecords: sec.rows.length,
                    onPageChange: setArchivePage,
                  }
                : undefined
            }
            keyExtractor={(row) => row.id}
          />
        </section>
      ))}
    </div>
  );
}
