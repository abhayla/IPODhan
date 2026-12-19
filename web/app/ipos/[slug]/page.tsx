/**
 * IPO Detail Page
 *
 * Server-side rendered page displaying comprehensive IPO information
 * Features:
 * - SSR for Tier 1 data (above fold): IPOHeader, Timeline, Metrics, InfoSection
 * - Phase 2: Timeline widget and enhanced metrics cards
 * - Client-side tabs for Tier 2 data (below fold)
 * - Dynamic SEO metadata with Open Graph and JSON-LD
 * - 404 handling for invalid slugs
 * - Breadcrumbs navigation
 * - Error boundary wrapper
 *
 * @route /ipos/[slug]
 * @example /ipos/swiggy-ipo
 */

import { ZerodhaReferralBar } from '@/components/affiliate/ZerodhaReferralBar';
import { Metadata } from 'next';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { IPOHeader } from '@/components/ipo/IPOHeader';
import { IPOTimelineWidget } from '@/components/ipo/IPOTimelineWidget';
import { CompanyOverview } from '@/components/ipo/CompanyOverview';
import { FactRibbon } from '@/components/ipo-detail/FactRibbon';
import { formatPriceBand } from '@/lib/utils/kpi-formatters';
import { formatIssueSizeCrores } from '@/lib/utils';
import { InfoSection } from '@/components/ipo/InfoSection';
import { IssueStructureSection } from '@/components/ipo/IssueStructureSection';
import { ValuationSection } from '@/components/ipo/ValuationSection';
import { IPOSectionNav } from '@/components/ipo-detail/IPOSectionNav';
import { DocumentList } from '@/components/ipo/DocumentList';
import { AllotmentCheckerCard } from '@/components/ipo/AllotmentCheckerCard';
import { AddToCalendar } from '@/components/ipo-detail/AddToCalendar';
import { AllotmentChanceCard } from '@/components/ipo-detail/AllotmentChanceCard';
import { LotCalculator } from '@/components/tools/LotCalculator';
import { WatchlistButton } from '@/components/watchlist/WatchlistButton';
import { IpoSummaryPanel } from '@/components/ipo-detail/IpoSummaryPanel';
import { nextDateLabel } from '@/lib/utils/ipo-next-date';
import { buildIpoFaq } from '@/lib/seo/ipo-faq';
import { ShareButton } from '@/components/ipo-detail/ShareButton';
import { LearnTheBasics } from '@/components/ipo-detail/LearnTheBasics';
import { ReferenceGroup } from '@/components/ipo-detail/ReferenceGroup';
import { Breadcrumbs } from '@/components/layout/Breadcrumbs';
import { AffiliateSection } from '@/components/affiliate/AffiliateSection';
import { ListingPerformance } from '@/components/ipo/ListingPerformance';
import { IPOScoreSection } from '@/components/ipo/IPOScoreSection';
import { PeerComparisonSection } from '@/components/ipo/PeerComparisonSection';
import { SectorAverageComparison } from '@/components/ipo/SectorAverageComparison';
import { PromoterHoldingSection } from '@/components/ipo/PromoterHoldingSection';
import { AnchorInvestorsSection } from '@/components/ipo/AnchorInvestorsSection';
import { KPIHighlightSection } from '@/components/ipo-detail/KPIHighlightSection';
import { IPOViewTracker } from '@/components/ipo/IPOViewTracker';
import {
  FinancialPerformanceCharts,
  SubscriptionDashboard,
  DemandGraph,
} from '@/components/ipo/charts';
import { IPOObjectivesSection } from '@/components/ipo-detail/IPOObjectivesSection';
import { CompanyContactSection } from '@/components/ipo-detail/CompanyContactSection';
import { CategoryReservationSection } from '@/components/ipo-detail/CategoryReservationSection';
import { InShortCard } from '@/components/ipo-detail/InShortCard';
import { OfferDocNote } from '@/components/ipo-detail/OfferDocNote';
import { TerminalIpoNotice } from '@/components/ipo-detail/TerminalIpoNotice';
import { ListingNotConfirmedNotice } from '@/components/ipo-detail/ListingNotConfirmedNotice';
import { FieldSourcesRepository } from '@/lib/repositories/field-sources-repository';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { logger } from '@/lib/logger';
import { computeListingNotConfirmed } from '@/lib/services/listing-not-confirmed';
import { LotDetailsSection } from '@/components/ipo-detail/LotDetailsSection';
import { ListingDetailsSection } from '@/components/ipo-detail/ListingDetailsSection';
import { IpoFaq } from '@/components/ipo-detail/IpoFaq';
import { LeadManagerSection } from '@/components/ipo-detail/LeadManagerSection';
import { IPODetailsTable } from '@/components/ipo-detail/IPODetailsTable';
import { getSectorAverage } from '@/lib/utils/sector-averages';
import { cache } from 'react';
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { IPOScoreRealtimeRepository } from '@/lib/repositories/ipo-score-realtime-repository';
import {
  adaptStoredScore,
  adaptRealtimeScore,
  type IPOScoreDisplayModel,
} from '@/lib/adapters/ipo-score-display-adapter';
import type { IPOScore } from '@/lib/db/types';
import { IpoValuationRepository } from '@ipodhan/shared/repositories/ipo-valuation-repository';
import { PromotersRepository } from '@ipodhan/shared/repositories/promoters-repository';
import { IpoIntermediariesRepository } from '@ipodhan/shared/repositories/ipo-intermediaries-repository';
import { RegulatoryLimitsRepository } from '@ipodhan/shared/repositories/regulatory-limits-repository';
import { retailMinLots } from '@ipodhan/shared/utils/retail-min-lots';
import { IpoRiskFactorsRepository } from '@ipodhan/shared/repositories/ipo-risk-factors-repository';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { BrlmTrackRecordRepository } from '@ipodhan/shared/repositories/brlm-track-record-repository';
import { SEARCH_CONFIG, SLUG_FALLBACK_MIN_SIMILARITY } from '@/lib/config/search';
import { FieldProvenanceLine, LiveFigureAsAt } from '@/components/ipo-detail/FieldProvenanceLine';
import {
  IpoFieldPlanRepository,
  summariseFieldGroup,
} from '@/lib/repositories/ipo-field-plan-repository';
import { PROVENANCE_FIELD_GROUPS } from '@/lib/services/provenance-field-groups';
import { getAdminSessionFromCookies } from '@/lib/admin-accounts/admin-session';
import { IpoPageEditor, AdminEditButton } from '@/components/admin/ipo-editor/IpoPageEditor';
import { isRealIPO } from '@ipodhan/shared/utils/offering-type';
import type { IPODetailResponse } from '@/lib/db/types';
import {
  generateIPODetailMetadata,
  ipoToMetadataParams,
} from '@/lib/seo/metadata';
import {
  generateFinancialProductSchema,
  generateBreadcrumbSchema,
  generateIPODetailBreadcrumbs,
  toJsonLdScript,
} from '@/lib/seo/structured-data';
import { hideNotApplicableRows } from '@/lib/ipo-field-applicability';
import { SCORE_ALGORITHM_VERSION, isCurrentScoreVersion } from '@/lib/services/score-algorithm-version';

// ==================== CONSTANTS ====================

// OD-61 (owner, 2026-09-18): T-328's HIGH_VALUE_DISPUTE_FIELDS list lived
// here and drove an "under verification" marker on the price band and the
// open/close dates. It is gone: no reader sees a cross-source disagreement.
// The scraper-side HIGH_VALUE_FIELDS lists it mirrored still exist and still
// do their job — holding a disputed value back from publication — which is
// admin-visible work on /admin/conflicts, not a reader-facing signal.

// ==================== TYPES ====================

interface PageProps {
  params: Promise<{
    slug: string;
  }>;
  searchParams: Promise<{
    tab?: string;
    /** `<table>.<field>` from the admin queue (§9.4): opens the admin editor at that field. */
    edit?: string;
    /** The row key for a row-shaped table (Phase B); paired with `edit`. Empty/absent = the single row. */
    row?: string;
  }>;
}

// ==================== METADATA ====================

/**
 * Generate dynamic metadata for SEO
 * Uses centralized SEO utilities for consistency
 *
 * ⚠️ ARCHITECTURAL NOTE: Server Components should use repositories directly,
 * not HTTP API calls. This follows the 3-layer architecture:
 * Server Component → Repository (not Server Component → HTTP → API → Repository)
 */
/** Coerce a numeric DB column (string | number | null) to a number, or null. */
function toNum(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
}

// One IPO lookup per request, shared by generateMetadata and the page. Redis and the database sit about
// 70 ms away, so a second lookup of the same slug costs a full round trip (tracker A41).
const loadIpoBySlug = cache(async (slug: string) => {
  const ipoRepository = new IPORepository(db, getRedisClient());
  return ipoRepository.findBySlugWithFallback(slug, {
    enableFuzzy: SEARCH_CONFIG.fallback.enabled,
    similarityThreshold: SLUG_FALLBACK_MIN_SIMILARITY, // #350 round 2: NOT SEARCH_CONFIG.fuzzyMatch.similarityThreshold (that's /api/search's raw Fuse threshold, opposite scale)
  });
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;

  try {
    const ipoWithRelations = await loadIpoBySlug(slug);

    if (!ipoWithRelations) {
      return {
        title: 'IPO Not Found | IPODhan',
        description: 'The requested IPO could not be found.',
      };
    }

    // Parity with the page's 404: a non-IPO offering must not emit IPO metadata.
    if (!isRealIPO(ipoWithRelations.offeringType)) {
      return {
        title: 'IPO Not Found | IPODhan',
        description: 'The requested IPO could not be found.',
      };
    }

    // Extract IPO data without relations for metadata
    const { financialData: _, ipoFinancials: __, ipoDetails: ___, documents: ____, subscriptions: _____, listingPerformance: _______, peerCompanies: ________, registrarRelation, ipoScore: _________, anchorInvestor: __________, ...ipoData } = ipoWithRelations;

    const ipo = {
      ...ipoData,
      registrarRelation,
    };

    // Convert IPO to metadata params and generate metadata
    const metadataParams = ipoToMetadataParams(ipo);
    return generateIPODetailMetadata(metadataParams);
  } catch (error) {
    console.error('Error generating metadata:', error);
    return {
      title: 'IPO Details | IPODhan',
      description: 'View comprehensive IPO information on IPODhan.',
    };
  }
}

/**
 * Resolve the IPO score for display (T-489): prefer a stored editorial
 * `ipo_scores` row (future manual overrides) and otherwise fall back to the
 * realtime financial-data score — via the repository directly, never the
 * `/api/ipos/[slug]/score` HTTP route (CLAUDE.md: Server Components use
 * repositories directly). Never throws — a scoring failure renders the
 * existing "Score Pending" empty state rather than breaking the page.
 */
async function getScoreDisplayModel(
  ipoId: string,
  storedScore: IPOScore | null,
  db: ConstructorParameters<typeof IPOScoreRealtimeRepository>[0],
  redis: ConstructorParameters<typeof IPOScoreRealtimeRepository>[1]
): Promise<IPOScoreDisplayModel | null> {
  if (storedScore && isCurrentScoreVersion(storedScore.algorithmVersion)) {
    return adaptStoredScore(storedScore);
  }

  try {
    const scoreRepo = new IPOScoreRealtimeRepository(db, redis);
    const realtime = await scoreRepo.getOrCalculateScore(ipoId);
    return adaptRealtimeScore(realtime, new Date(), SCORE_ALGORITHM_VERSION);
  } catch (error) {
    console.error(`[IPOScoreSection] Failed to calculate realtime score for ${ipoId}:`, error);
    return null;
  }
}

// ==================== PAGE COMPONENT ====================

/**
 * IPO Detail Page Component
 * Server-side rendered with progressive loading for tabs
 *
 * ⚠️ ARCHITECTURAL NOTE: Server Components should use repositories directly,
 * not HTTP API calls. This follows the 3-layer architecture:
 * Server Component → Repository (not Server Component → HTTP → API → Repository)
 */
// Every other ISR page in this app sets its own window explicitly (the home
// page 300, the sitemap 900, /history 3600); this one never did, so a corrected
// number could sit behind an indefinite static cache. 300 matches the home
// page, which links to this one — the two should not disagree about how old a
// figure may be. OD-40's per-cycle revalidate call is what makes a correction
// appear sooner than this; this is the floor for when that call does not run.
export const revalidate = 300;

export default async function IPODetailPage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const { tab, edit, row } = await searchParams;

  // Initialize repositories (Server Components use repositories directly)
  const redis = getRedisClient();
  const ipoRepository = new IPORepository(db, redis);
  const fieldPlanRepository = new IpoFieldPlanRepository(db, redis);

  // A retired slug (name-pollution cleanup, dedup merge, admin rename) 308s to
  // its IPO's current slug instead of falling through to fuzzy/404 (P3-1, T-278).
  // permanentRedirect() (not redirect()) is required for a real 308 — Next
  // 15.5.4's redirect() throws RedirectStatusCode.TemporaryRedirect (307),
  // which keeps the retired URL indexed and transfers no link equity (T-278F).
  // The lookup runs beside the guard (A41: each trip to Redis or the database is ~70 ms). The redirect
  // still wins: its answer is read first, and a failed lookup never masks it.
  const ipoLookup = loadIpoBySlug(slug);
  ipoLookup.catch(() => undefined);
  const adminLookup = getAdminSessionFromCookies();
  adminLookup.catch(() => undefined);
  const redirectSlug = await ipoRepository.findRedirectSlug(slug);
  if (redirectSlug && redirectSlug !== slug) {
    permanentRedirect(`/ipos/${redirectSlug}`);
  }

  const ipoWithRelations = await ipoLookup;

  if (!ipoWithRelations) {
    notFound();
  }

  // Non-IPO offerings (corporate actions like TENDER/BUYBACK/DELISTING AND other
  // offering types like OFS/FPO/RIGHTS/NCD/INVITS) are NOT IPOs. They have their own
  // listing surfaces; 404 the IPO detail URL so a non-IPO never renders as an IPO with
  // empty fields. Uses the shared isRealIPO() predicate for list↔detail parity (#6/#8).
  if (!isRealIPO(ipoWithRelations.offeringType)) {
    notFound();
  }

  // §9.2 item 1 (OD-102, OD-104): a logged-in admin gets the Edit controls; a reader gets nothing,
  // not even a hidden control. Never throws: a reader, a bad cookie or a database error is null.
  // Item 24: the editor fetches the per-source values itself; nothing here adds them to the page.
  // (started above, awaited with the other independent loads below)

  // Transform to API response format (same as API route)
  // Extract IPO data without relations for the ipo field
  const { financialData: _, ipoFinancials: __, ipoDetails: ___, documents: ____, subscriptions: _____, listingPerformance: _______, peerCompanies: ________, registrarRelation, ipoScore: _________, anchorInvestor: __________, ...ipoData } = ipoWithRelations;

  const data: IPODetailResponse = {
    ipo: {
      ...ipoData,
      registrarRelation,
    },
    financialData: ipoWithRelations.financialData ?? null,
    ipoFinancials: ipoWithRelations.ipoFinancials ?? null,
    ipoDetails: ipoWithRelations.ipoDetails ?? null,
    documents: ipoWithRelations.documents || [],
    subscriptions: ipoWithRelations.subscriptions || [],
    listingPerformance: ipoWithRelations.listingPerformance ?? null,
    peerCompanies: ipoWithRelations.peerCompanies || [],
    peers: [],
    ipoScore: ipoWithRelations.ipoScore ?? null,
    anchorInvestor: ipoWithRelations.anchorInvestor ?? null,
    metadata: {
      lastUpdated: new Date().toISOString(),
    },
  };

  const { ipo, subscriptions, listingPerformance, ipoDetails, peerCompanies, financialData, anchorInvestor, documents } = data;

  // Latest subscription snapshot for the page's subscription figures
  const latestSubscription = subscriptions?.[0];

  const subscriptionValue = latestSubscription?.totalSubscription ?? null;

  // Determine subscription trend (simplified - in real app, compare with previous day)
  const subscriptionTrend: 'up' | 'down' | 'neutral' =
    subscriptionValue !== null && Number(subscriptionValue) > 1 ? 'up' : 'neutral';


  // OD-234: a LISTED row whose NSE and BSE existence answers are both fresh "not listed" carries a neutral notice.
  // Only LISTED rows read the row (cached by the repository); a failed read shows nothing (fail open).
  let listingNotConfirmed = false;
  if ((ipo.status || '').toUpperCase() === 'LISTED') {
    try {
      const dateRow = (await new FieldSourcesRepository(db, redis).findByField(ipo.id, 'ipos', 'listingDate')) as
        | { witnesses?: unknown; source?: string | null }
        | null;
      listingNotConfirmed = computeListingNotConfirmed({
        ipo,
        listingPerformancePrice: listingPerformance?.listingPrice ?? null,
        dateRow,
        today: istDayIso(new Date()),
      });
    } catch (e) {
      // Fail open (the page shows Listed as before), but say why (signal-ownership R6).
      logger.warn({ slug: ipo.slug, err: e instanceof Error ? e.message : String(e) }, '[ipo-page] listing-not-confirmed read failed');
    }
  }
  // OD-234: shown in place of the Listed chip and the listing facts.
  const listingDateShown = listingNotConfirmed ? null : ipo.listingDate;

  // OD-61 (owner, 2026-09-18): the reader NEVER sees a cross-source
  // disagreement. T-328 used to read `data_conflicts` here and mark the price
  // band and the open/close dates "Under verification" on a live IPO; that
  // query and that marker are both gone. The disagreement still exists and is
  // still worked — on /admin/conflicts, which is its only surface.
  //
  // Deleting the QUERY, not just its rendering, is the point: a value the page
  // never fetches cannot leak into a payload, a cache key or a future prop.

  // ── W-75: extraction-fed tables (filing extractor output). Each load is
  // wrapped so a missing table / empty result never breaks the page; every
  // consumer below is null-safe, so an IPO without these rows renders exactly
  // as it did before.
  const safeLoad = async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };

  // A41: everything below depends only on the IPO row, so it is awaited together, not one after another.
  const [
    admin,
    scoreDisplay,
    sectorAverageGain,
    valuationRows,
    promoterRows,
    acquisitionRangeRows,
    intermediaryRows,
    riskFactorRows,
    financialStatementRows,
    brlmTrackRecordRows,
    minApplicationRows,
    fieldProvenance,
  ] = await Promise.all([
    adminLookup,
    // T-489: one score display model regardless of source (stored editorial
    // row vs. realtime financial-data score) — see getScoreDisplayModel above.
    getScoreDisplayModel(ipo.id, ipoWithRelations.ipoScore ?? null, db, redis),
    // Sector average for listed IPOs (Story 6.3)
    ipo.status === 'LISTED' && ipo.sector ? getSectorAverage(ipo.sector) : Promise.resolve(null),
    // §9.2 item 18 / §1.11: every child table the page reads directly hides the fields the IPO's
    // type makes not applicable, like the detail payload does (one helper, ipo-field-applicability).
    safeLoad(async () => hideNotApplicableRows(ipo, 'ipo_valuation', await new IpoValuationRepository(db, redis).listByIpo(ipo.id)), []),
    safeLoad(async () => hideNotApplicableRows(ipo, 'promoters', await new PromotersRepository(db, redis).listPromotersByIpo(ipo.id)), []),
    safeLoad(async () => hideNotApplicableRows(ipo, 'promoter_acquisition_ranges', await new PromotersRepository(db, redis).listAcquisitionRangesByIpo(ipo.id)), []),
    safeLoad(async () => hideNotApplicableRows(ipo, 'ipo_intermediaries', await new IpoIntermediariesRepository(db, redis).listByIpo(ipo.id)), []),
    safeLoad(async () => hideNotApplicableRows(ipo, 'ipo_risk_factors', await new IpoRiskFactorsRepository(db, redis).listByIpo(ipo.id)), []),
    safeLoad(async () => hideNotApplicableRows(ipo, 'financial_statements', await new FinancialStatementsRepository(db, redis).listByIpo(ipo.id)), []),
    safeLoad(async () => hideNotApplicableRows(ipo, 'brlm_track_record', await new BrlmTrackRecordRepository(db, redis).listBySourceIpo(ipo.id)), []),
    // Empty on any failure: an SME page then shows its minimum application blank, never 1 lot.
    safeLoad(() => new RegulatoryLimitsRepository(db, redis).listByRule('min_application'), []),
    // Empty on any failure: a page that cannot say where a number came from
    // still shows the number. The provenance line is a caveat on the facts, not
    // a gate on them (safeLoad, same as every other block above).
    safeLoad(() => fieldPlanRepository.getIPOProvenanceMap(ipo.id, ipo.slug), {}),
  ]);

  // OD-39: one line per key-facts block. summariseFieldGroup returns null when
  // the block's fields have no plan rows yet, and the component renders nothing
  // for null — so an IPO whose plan has not run shows exactly what it shows
  // today, with no placeholder anywhere.
  const provenanceFor = (block: keyof typeof PROVENANCE_FIELD_GROUPS) =>
    summariseFieldGroup(fieldProvenance, PROVENANCE_FIELD_GROUPS[block]);

  // The prospectus supersedes the price-band ad when both were extracted.
  const valuation =
    valuationRows.find((v) => v.pricingEvent === 'PROSPECTUS') ??
    valuationRows.find((v) => v.pricingEvent === 'PRICE_BAND_AD') ??
    null;

  // Peer-average P/E, for reading the issue's own P/E against its comparables.
  const peerPeValues = (peerCompanies ?? [])
    .map((p) => toNum(p.peRatio as string | number | null))
    .filter((n): n is number => n !== null && n > 0);
  const peerAveragePe =
    peerPeValues.length > 0
      ? peerPeValues.reduce((a, b) => a + b, 0) / peerPeValues.length
      : null;

  // RHP filing date — the date the prospectus was filed, not when we fetched it.
  const rhpFilingDate =
    (documents ?? []).find((d) => d.type === 'RHP' && d.filingDate)?.filingDate ?? null;

  // Concentration KPIs ride on the risk-factor rows that state them.
  const concentrationKpis = riskFactorRows.flatMap((rf) => {
    const raw = rf.kpis;
    if (!Array.isArray(raw)) return [];
    return (raw as Array<Record<string, unknown>>)
      .map((k) => ({
        label: typeof k?.label === 'string' ? k.label : null,
        valuePct: toNum(k?.value_pct as number | string | null),
        fiscalYear: typeof k?.fiscal_year === 'number' ? k.fiscal_year : null,
      }))
      .filter((k): k is { label: string; valuePct: number; fiscalYear: number | null } =>
        Boolean(k.label) && k.valuePct !== null
      );
  });

  const allocationPct = (() => {
    const raw = ipoDetails?.allocationPct as Record<string, unknown> | null | undefined;
    if (!raw || typeof raw !== 'object') return null;
    const entries = Object.entries(raw)
      .map(([k, v]) => [k, toNum(v as number | string | null)] as const)
      .filter((e): e is readonly [string, number] => e[1] !== null);
    return entries.length > 0 ? Object.fromEntries(entries) : null;
  })();

  // Always-shown blocks without data show an "from the offer document" note;
  // hide-if-no-data blocks render nothing
  // (2026-12-19 layout). Presence flags are computed server-side, once.
  const hasIssueStructure = Boolean(
    ipoDetails && (ipoDetails.freshIssue || ipoDetails.ofsIssue || ipoDetails.issueType)
  );
  // W-151: an `ipo_details` row now exists for every IPO with a persisted
  // filing, so row-existence no longer means "there is reservation data".
  // Gate on the VALUES, like hasIssueStructure above.
  const hasReservationData = Boolean(
    ipoDetails &&
      (ipoDetails.qibSharesOffered ||
        ipoDetails.niiSharesOffered ||
        ipoDetails.retailSharesOffered ||
        ipoDetails.employeeSharesOffered ||
        ipoDetails.anchorSharesOffered ||
        ipoDetails.designatedExchange ||
        (allocationPct && Object.keys(allocationPct).length > 0))
  );
  const hasScore = Boolean(scoreDisplay);
  const hasFinancials = Boolean(financialData);
  const hasObjectives = (ipo.objectives?.length ?? 0) > 0;
  const hasPromoterHolding = Boolean(
    financialData?.promoterHoldingPreIssue && financialData?.promoterHoldingPostIssue
  );
  const hasAnchor = Boolean(anchorInvestor);
  const hasKpis = Boolean(financialData);
  const hasPeers = (peerCompanies?.length ?? 0) > 0;

  const hasCompanyOverview = Boolean(ipo.companyDescription) || riskFactorRows.length > 0;
  const hasDocuments = (documents?.length ?? 0) > 0;



  // Fact ribbon cells (spec D2 order)
  const fmtShortDate = (d: string | null) =>
    d
      ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
      : 'TBA';
  // Smallest retail application in lots: 1 mainboard, 2 SME from 2025-03-08 (regulatory_limits row).
  const minRetailLots = retailMinLots(minApplicationRows, ipo.segment, ipo.openDate ?? istDayIso(new Date()));
  const minInvestment =
    ipo.lotSize && ipo.priceRangeMax && minRetailLots !== null
      ? minRetailLots * ipo.lotSize * Number(ipo.priceRangeMax)
      : null;
  const ribbonCells = [
    {
      label: 'Price Band',
      value:
        ipo.priceRangeMin || ipo.priceRangeMax
          ? formatPriceBand(ipo.priceRangeMin, ipo.priceRangeMax)
          : 'TBA',
    },
    { label: 'Lot Size', value: ipo.lotSize ? `${ipo.lotSize}` : 'TBA' },
    {
      label: 'Min. Investment',
      value: minInvestment ? `₹${minInvestment.toLocaleString('en-IN')}` : 'TBA',
    },
    {
      label: 'Issue Size',
      value: formatIssueSizeCrores(ipo.issueSize).replace(' Crores', ' Cr'),
      mobileHidden: true,
    },
    ...(subscriptionValue !== null
      ? [{ label: 'Subscription', value: `${Number(subscriptionValue).toFixed(2)}x` }]
      : []),
    {
      label: 'Open–Close',
      value: `${fmtShortDate(ipo.openDate)} – ${fmtShortDate(ipo.closeDate)}`,
      mobileHidden: true,
    },
    { label: 'Listing', value: fmtShortDate(listingDateShown) },
  ];

  const faqInput = {
    companyName: ipo.companyName,
    status: ipo.status,
    openDate: ipo.openDate,
    closeDate: ipo.closeDate,
    allotmentDate: ipo.allotmentDate,
    listingDate: listingDateShown,
    priceRangeMin: ipo.priceRangeMin,
    priceRangeMax: ipo.priceRangeMax,
    lotSize: ipo.lotSize,
    retailMinLots: minRetailLots,
    registrarName: ipo.registrarRelation?.shortName || ipo.registrar || null,
    upiCutoffTime: ipoDetails?.upiCutoffTime ?? null,
  };
  const statusLabelFor = (st: string) =>
    ({ UPCOMING: 'Upcoming', OPEN: 'Open now', CLOSED: 'Closed', LISTED: 'Listed' } as Record<string, string>)[st] ?? st;
  const hasFaq = buildIpoFaq(faqInput).length > 0;

  // Sticky anchor nav (Screener pattern) — only sections that actually render
  const sectionNavItems = [
    { id: 'subscription', label: 'Subscription' },
    { id: 'timetable', label: 'Timetable' },
    { id: 'overview', label: 'Company' },
    { id: 'details', label: 'Issue details' },
    hasFinancials && { id: 'financials', label: 'Financials' },
    hasPeers && { id: 'peers', label: 'Peers' },
    { id: 'reference', label: 'Reference' },
    hasFaq && { id: 'faq', label: 'FAQ' },
  ].filter((i): i is { id: string; label: string } => Boolean(i));

  // Generate structured data using SEO utilities
  const financialProductSchema = generateFinancialProductSchema(ipo);
  const breadcrumbItems = generateIPODetailBreadcrumbs(ipo.companyName, slug);
  const breadcrumbSchema = generateBreadcrumbSchema(breadcrumbItems);

  return (
    <>
      {/* Structured Data for SEO */}
      <script
        id="financial-product-schema"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: toJsonLdScript(financialProductSchema),
        }}
      />
      <script
        id="breadcrumb-schema"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: toJsonLdScript(breadcrumbSchema),
        }}
      />

      {/* Track IPO view for personalization (Phase 5) */}
      <IPOViewTracker
        ipoId={ipo.id}
        slug={slug}
        companyName={ipo.companyName}
      />

      {/* Page Content */}
      <div className="min-h-screen bg-background">
        {/* Breadcrumbs Navigation */}
        <div className="border-b bg-muted/30">
          <div className="container mx-auto px-4 py-3">
            <Breadcrumbs
              items={[
                { label: 'Home', href: '/' },
                { label: 'IPOs', href: '/dashboard' },
                { label: ipo.companyName, href: `/ipos/${slug}` },
              ]}
            />
          </div>
        </div>

        <ZerodhaReferralBar source="ipo_detail" ipoId={ipo.id} />

        {/* Tier 1: Above Fold Content (SSR) */}
        <IPOHeader ipo={{ ...ipo, ipoDetails: ipoDetails ? { upiCutoffTime: ipoDetails.upiCutoffTime } : null }} listingNotConfirmed={listingNotConfirmed} />

        {/* Main Content */}
        <div className="container mx-auto px-4 py-8">
          <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-8">
          <div className="min-w-0 space-y-5">
            {/* #975 / OD-8: a WITHDRAWN or DELISTED row is frozen — the notice
                stays at the top, above every figure it applies to. */}
            <TerminalIpoNotice status={ipo.status} delistedAt={ipo.delistedAt} />
            <ListingNotConfirmedNotice show={listingNotConfirmed} />
            {admin && (
              <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="admin-edit-bar">
                <AdminEditButton section="all" label="Edit this IPO" />
                <IpoPageEditor
                  ipoId={ipo.id}
                  editTarget={typeof edit === 'string' ? edit : null}
                  editRowKey={typeof row === 'string' ? row : null}
                />
              </div>
            )}
            {/* Sticky section navigation — Screener puts it right under the
                header, before any section content (reference review round 7:
                'buried mid-page after ~5 sections'). */}
            <IPOSectionNav items={sectionNavItems} />

            {/* 2. Fact ribbon (spec D2/G4) — replaces the three stat cards */}
            <div className="space-y-5 lg:hidden">
              <FactRibbon cells={ribbonCells} />
              <FieldProvenanceLine provenance={provenanceFor('factRibbon')} />
            </div>

            <div className="flex flex-wrap gap-2">
              <ShareButton title={`${ipo.companyName} IPO`} />
              <WatchlistButton slug={ipo.slug} companyName={ipo.companyName} />
            </div>

            <InShortCard
              input={{
                companyName: ipo.companyName,
                segment: ipo.segment ?? null,
                issueSize: ipo.issueSize ? Number(ipo.issueSize) : null,
                issueType: ipoDetails?.issueType ?? null,
                freshIssue: ipoDetails?.freshIssue ? Number(ipoDetails.freshIssue) : null,
                ofsIssue: ipoDetails?.ofsIssue ? Number(ipoDetails.ofsIssue) : null,
                priceRangeMin: ipo.priceRangeMin,
                priceRangeMax: ipo.priceRangeMax,
                lotSize: ipo.lotSize,
                openDate: ipo.openDate,
                closeDate: ipo.closeDate,
                allotmentDate: ipo.allotmentDate,
                listingDate: listingDateShown,
                registrar: ipo.registrarRelation?.shortName || ipo.registrar || null,
                status: ipo.status,
                todayIst: istDayIso(new Date()),
              }}
            />

            {/* 10. Subscription Dashboard */}
            <section id="subscription" className="scroll-mt-28">
            <SubscriptionDashboard
              subscriptions={subscriptions || []}
              latestSubscription={latestSubscription ?? null}
              companyName={ipo.companyName}
              closeDate={ipo.closeDate ? new Date(ipo.closeDate) : null}
              status={ipo.status}
            />
            <LiveFigureAsAt label="Subscription" at={latestSubscription?.timestamp ?? null} />
            </section>

            <AllotmentChanceCard
              status={ipo.status}
              segment={ipo.segment ?? null}
              upiCutoffTime={ipoDetails?.upiCutoffTime ?? null}
              closeDate={ipo.closeDate ?? null}
              allotmentDate={ipo.allotmentDate ?? null}
              listingDate={listingDateShown ?? null}
              retailSubscription={latestSubscription?.retailSubscription ?? null}
              snapshotAt={latestSubscription?.timestamp ?? null}
            />

            {/* Apply CTA surfaced next to the key facts — was buried below every
                section at the page bottom (2026-07-02 UI review) */}
            {(ipo.status === 'OPEN' || ipo.status === 'UPCOMING') && (
              <AffiliateSection ipoId={ipo.id} companyName={ipo.companyName} status={ipo.status} openDate={ipo.openDate} todayIst={istDayIso(new Date())} />
            )}

            {/* Next step after bidding: allotment status, then the listing result below */}
            {(ipo.status === 'CLOSED' || ipo.status === 'LISTED') && (
              <AllotmentCheckerCard
                status={ipo.status}
                registrar={ipo.registrarRelation?.shortName || ipo.registrar || 'Registrar'}
                registrarUrl={ipo.registrarRelation?.allotmentCheckUrl || null}
                companyName={ipo.companyName}
              />
            )}
            {/* 1. IPO Timeline Widget */}
            <div id="timetable" className="scroll-mt-28">
            <IPOTimelineWidget
              ipo={{
                openDate: ipo.openDate,
                closeDate: ipo.closeDate,
                allotmentDate: ipo.allotmentDate,
                listingDate: listingDateShown,
                status: ipo.status,
              }}
              ipoDetails={
                ipoDetails
                  ? {
                      basisOfAllotmentDate: ipoDetails.basisOfAllotmentDate,
                      initiationOfRefundsDate: ipoDetails.initiationOfRefundsDate,
                      creditOfSharesDate: ipoDetails.creditOfSharesDate,
                    }
                  : null
              }
              anchorBidDate={anchorInvestor?.bidDate ?? null}
              rhpFilingDate={rhpFilingDate}
              upiCutoffTime={ipoDetails?.upiCutoffTime ?? null}
              bidWindows={
                (ipoDetails?.bidWindows as { activity: string; window: string }[] | null) ?? null
              }
            />

            </div>

            <AddToCalendar
              ipo={{
                slug: ipo.slug,
                companyName: ipo.companyName,
                status: ipo.status,
                openDate: ipo.openDate,
                closeDate: ipo.closeDate,
                allotmentDate: ipo.allotmentDate,
                refundDate: ipoDetails?.initiationOfRefundsDate,
                creditOfSharesDate: ipoDetails?.creditOfSharesDate,
                listingDate: listingDateShown,
                upiCutoffTime: ipoDetails?.upiCutoffTime ?? null,
              }}
            />

            {/* 4. About the company (risk factors ride inside it and hide when none exist) */}
            {hasCompanyOverview ? (
              <section id="overview" className="scroll-mt-28">
                <CompanyOverview
                  companyDescription={ipo.companyDescription || ''}
                  riskFactors={[]}
                  riskFactorItems={riskFactorRows.map((r) => ({
                    seq: r.seq,
                    heading: r.heading,
                    body: r.body,
                  }))}
                />
              </section>
            ) : (
              <OfferDocNote title="About the company" id="overview" />
            )}

            {/* 12. IPO Objectives Section */}
            {hasObjectives ? (
              <IPOObjectivesSection
                objectives={ipo.objectives}
                totalIssueSize={ipo.issueSize ? Number(ipo.issueSize) : undefined}
              />
            ) : (
              <OfferDocNote title="Objects of the issue" />
            )}

            {/* 2a. IPO Details Table */}
            <section id="details" className="scroll-mt-28">
            {admin && <div className="mb-2 flex justify-end"><AdminEditButton section="details" label="Edit details" /></div>}
            <IPODetailsTable
              issueSize={ipo.issueSize ? Number(ipo.issueSize) : null}
              issueType={ipoDetails?.issueType ?? null}
              faceValue={ipo.faceValue}
              freshIssueSize={ipoDetails?.freshIssue ? Number(ipoDetails.freshIssue) : null}
              offerForSaleSize={ipoDetails?.ofsIssue ? Number(ipoDetails.ofsIssue) : null}
            />
            <FieldProvenanceLine provenance={provenanceFor('ipoDetailsTable')} />
            </section>

            {/* 3. Issue Structure Section */}
            {hasIssueStructure && (
              <>
                <IssueStructureSection
                  ipoDetails={ipoDetails || null}
                  lotSize={ipo.lotSize}
                  priceRangeMax={ipo.priceRangeMax}
                  minRetailLots={minRetailLots}
                />
                <FieldProvenanceLine provenance={provenanceFor('issueStructure')} />
              </>
            )}

            {/* 13a. Category Reservation Section */}
            {hasReservationData && ipoDetails ? (
              <CategoryReservationSection
                reservationData={{
                  qibSharesOffered: ipoDetails.qibSharesOffered,
                  niiSharesOffered: ipoDetails.niiSharesOffered,
                  retailSharesOffered: ipoDetails.retailSharesOffered,
                  retailMaxAllottees: ipoDetails.retailMaxAllottees,
                  employeeSharesOffered: ipoDetails.employeeSharesOffered,
                  anchorSharesOffered: ipoDetails.anchorSharesOffered,
                }}
                allocationPct={allocationPct}
                designatedExchange={ipoDetails.designatedExchange ?? null}
              />
            ) : (
              <OfferDocNote title="Reservation" />
            )}

            {/* 3a. Lot Details Section */}
            <LotDetailsSection
              lotSize={ipo.lotSize}
              priceRangeMin={ipo.priceRangeMin}
              priceRangeMax={ipo.priceRangeMax}
              faceValue={ipo.faceValue}
              minBidQuantity={null}
              minRetailLots={minRetailLots}
            />
            <FieldProvenanceLine provenance={provenanceFor('lotDetails')} />

            {/* 18. Lot Size Calculator */}
            {ipo.priceRangeMax && ipo.lotSize && (
              <LotCalculator
                mode="embedded"
                ipoData={{
                  id: ipo.id,
                  companyName: ipo.companyName,
                  slug: ipo.slug,
                  priceRangeMax: ipo.priceRangeMax,
                  lotSize: ipo.lotSize,
                  minRetailLots,
                }}
                title="Calculate Your Investment"
                description="Find out how many lots you can buy with your investment amount"
              />
            )}

            {/* 9. Financial Performance Charts */}
            {(hasFinancials || financialStatementRows.length > 0) ? (
            <section id="financials" className="scroll-mt-28">
            {admin && <div className="mb-2 flex justify-end"><AdminEditButton section="financials" label="Edit financials" /></div>}
            <FinancialPerformanceCharts
              financialData={financialData}
              companyName={ipo.companyName}
              status={ipo.status}
              statements={financialStatementRows}
            />
            </section>
            ) : (
              <OfferDocNote title="Financials and key performance indicators" id="financials" />
            )}

            {/* 15. KPI Highlight Section */}
            {(hasKpis || financialStatementRows.length > 0 || concentrationKpis.length > 0) && (
            <KPIHighlightSection
              financialData={financialData ? {
                marketCap: financialData.marketCap ? Number(financialData.marketCap) : null,
                preIpoEps: financialData.preIpoEps ? Number(financialData.preIpoEps) : null,
                postIpoEps: financialData.postIpoEps ? Number(financialData.postIpoEps) : null,
                ronw: financialData.ronw ? Number(financialData.ronw) : null,
                roe: financialData.roe ? Number(financialData.roe) : null,
                netWorth: financialData.netWorth ? Number(financialData.netWorth) : null,
              } : null}
              ipoData={{
                priceRangeMax: ipo.priceRangeMax,
                issueSize: ipo.issueSize ? Number(ipo.issueSize) : null,
              }}
              statements={financialStatementRows}
              concentrationKpis={concentrationKpis}
            />
            )}

            {/* 14. Valuation: its own block, after financials and KPIs */}
            {valuation && (
              <ValuationSection
                valuation={valuation}
                faceValue={ipo.faceValue ?? null}
                peerAveragePe={peerAveragePe}
              />
            )}

            {/* 13. Promoter Holding Section */}
            {(hasPromoterHolding || promoterRows.length > 0 || acquisitionRangeRows.length > 0) ? (
              <PromoterHoldingSection
                promoterHoldingPreIssue={financialData?.promoterHoldingPreIssue ? Number(financialData.promoterHoldingPreIssue) : null}
                promoterHoldingPostIssue={financialData?.promoterHoldingPostIssue ? Number(financialData.promoterHoldingPostIssue) : null}
                promoters={promoterRows}
                acquisitionRanges={acquisitionRangeRows}
                preIpoPlacement={ipoDetails?.preIpoPlacement ?? null}
                promoterSharesHeld={ipoDetails?.promoterSharesHeld ?? null}
                promoterGroupTransactionsSinceDrhp={
                  (ipoDetails?.promoterGroupTransactionsSinceDrhp as
                    | { summary: string }[]
                    | null) ?? null
                }
              />
            ) : (
              <OfferDocNote title="Shareholding" />
            )}

            {/* 14. Anchor Investors Section */}
            {hasAnchor && (
            <AnchorInvestorsSection
              bidDate={anchorInvestor?.bidDate || null}
              totalSharesOffered={anchorInvestor?.totalSharesOffered ? Number(anchorInvestor.totalSharesOffered) : null}
              totalAmountRaised={anchorInvestor?.totalAmountRaised ? Number(anchorInvestor.totalAmountRaised) : null}
              anchorInvestorsCount={anchorInvestor?.anchorInvestorsCount || null}
              lockIn50PercentDate={anchorInvestor?.lockIn50PercentDate || null}
              lockInRemainingDate={anchorInvestor?.lockInRemainingDate || null}
              investorList={anchorInvestor?.investorList || null}
            />
            )}

            {/* 16. Peer Comparison */}
            {hasPeers && (
              <section id="peers" className="scroll-mt-28">
                <PeerComparisonSection
                  peerCompanies={peerCompanies}
                  companyName={ipo.companyName}
                />
              </section>
            )}

            {/* 5. Allotment & Listing details */}
            <section id="allotment" className="scroll-mt-28">
              <InfoSection ipo={ipo} ipoDetails={ipoDetails || null} />
            </section>

            {/* 6. IPO Score Section */}
            {hasScore && <IPOScoreSection score={scoreDisplay} />}

            {/* Post-Listing Performance - Conditional for LISTED IPOs */}
            {ipo.status === 'LISTED' &&
             listingPerformance &&
             listingPerformance.issuePrice !== null &&
             listingPerformance.listingPrice !== null &&
             listingPerformance.listingGainPercent !== null && (
              /* 16a. Listing Details Section */
              <>
              {admin && <div className="mb-2 flex justify-end"><AdminEditButton section="listing" label="Edit listing" /></div>}
              <ListingDetailsSection
                listingDate={listingDateShown}
                symbol={ipo.symbol}
                issuePrice={listingPerformance.issuePrice}
                listingPrice={listingPerformance.listingPrice}
                listingGainPercent={typeof listingPerformance.listingGainPercent === 'string'
                  ? parseFloat(listingPerformance.listingGainPercent)
                  : listingPerformance.listingGainPercent}
                listingOpenPrice={toNum(listingPerformance.listingOpenPrice)}
                listingHighPrice={toNum(listingPerformance.listingHighPrice)}
                listingLowPrice={toNum(listingPerformance.listingLowPrice)}
                listingClosePrice={toNum(listingPerformance.listingClosePrice)}
                lastTradedPrice={toNum(listingPerformance.lastTradedPrice)}
              />
              <FieldProvenanceLine provenance={provenanceFor('listingDetails')} />
              </>
            )}

            <ReferenceGroup>
            {/* 18b. Lead Managers & other intermediaries (W-86) — moved to the
                bottom of the page, immediately above the company contact block:
                the appointed intermediaries are reference detail, not something
                an investor reads before the offer's own numbers. */}
            {(ipoDetails?.leadManagers || intermediaryRows.length > 0) && (
              <LeadManagerSection
                leadManagers={ipoDetails?.leadManagers ?? null}
                intermediaries={intermediaryRows}
                brlmTrackRecords={brlmTrackRecordRows}
              />
            )}

            {/* 19. Company Contact Section */}
            <CompanyContactSection
              contactData={{
                companyAddress: ipoDetails?.companyAddress ?? null,
                companyPhone: ipoDetails?.companyPhone ?? null,
                companyEmail: ipoDetails?.companyEmail ?? null,
                companyCity: ipoDetails?.companyCity ?? null,
                companyState: ipoDetails?.companyState ?? null,
                companyPincode: ipoDetails?.companyPincode ?? null,
                complianceOfficer: ipoDetails?.complianceOfficer ?? null,
                complianceOfficerPhone: ipoDetails?.complianceOfficerPhone ?? null,
                complianceOfficerEmail: ipoDetails?.complianceOfficerEmail ?? null,
                cin: ipo.cin ?? null,
              }}
            />

            {/* 16b. Documents (was inside the removed tabs) */}
            {hasDocuments && (
              <section id="documents" className="scroll-mt-28">
                <div className="rounded-lg border bg-card p-6">
                  <h3 className="mb-4 text-lg font-semibold">Documents</h3>
                  <DocumentList documents={documents} />
                </div>
              </section>
            )}
            </ReferenceGroup>

            {/* Per-IPO FAQ: answers only from fields we hold; blank fields are left out */}
            <IpoFaq ipo={faqInput} />

            <LearnTheBasics isSme={ipo.segment === 'SME'} />

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
              <span className="text-lg font-semibold">Compare</span>
              <Link
                href={`/tools/compare?ipos=${encodeURIComponent(ipo.slug)}`}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md border px-4 text-sm font-medium hover:bg-muted"
              >
                Add {ipo.companyName} to Compare
              </Link>
            </div>

          </div>
          <IpoSummaryPanel
            statusLabel={statusLabelFor(ipo.status)}
            cells={ribbonCells}
            nextDate={nextDateLabel({
              status: ipo.status,
              openDate: ipo.openDate,
              closeDate: ipo.closeDate,
              allotmentDate: ipo.allotmentDate,
              listingDate: listingDateShown,
            })}
            links={sectionNavItems}
            applyIpoId={ipo.status === 'OPEN' || ipo.status === 'UPCOMING' ? ipo.id : undefined}
          />
          </div>
        </div>
      </div>
    </>
  );
}
