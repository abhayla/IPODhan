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

import { getPublicCategories, getSubscriptionFinality, getSubscriptionSource } from '@/lib/services/subscription-finality';
import { pageSubscriptionFinality } from '@/lib/ipo-detail/page-subscription-finality';
import { hasExchangeListingDay } from '@ipodhan/shared/utils/listing-day';
import { Metadata } from 'next';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { IPOHeader } from '@/components/ipo/IPOHeader';
import { IPOTimelineWidget } from '@/components/ipo/IPOTimelineWidget';
import { CompanyOverview } from '@/components/ipo/CompanyOverview';
import { CompanyStrengths } from '@/components/ipo-detail/CompanyStrengths';
import { SellingShareholders } from '@/components/ipo-detail/SellingShareholders';
import { sellersShown } from '@/lib/ipo-detail/sellers-shown';
import { SellingShareholderRepository, type SellingShareholderList } from '@/lib/repositories/selling-shareholder-repository';
import { computedUpiCutoff, netOfferShares, shownPrintedNetOffer } from '@/lib/ipo-detail/derived-fields';
import { isPulledStatus, listingDateForReader } from '@/lib/ipo-detail/pulled-status';
import { anchorBlockShown } from '@/lib/ipo-detail/anchor-shown';
import { IpoDetailsTiles } from '@/components/ipo-detail/IpoDetailsTiles';
import { IssueFactsCards } from '@/components/ipo-detail/IssueFactsCards';
import { BidLimitsTable } from '@/components/ipo-detail/BidLimitsTable';
import { MoreOnThisPage } from '@/components/ipo-detail/MoreOnThisPage';
import { expectedShares } from '@/lib/ipo-detail/expected-shares';
import { isFixedPriceIssue, priceLabel, saleType, shareSplitForSale } from '@/lib/ipo-detail/issue-facts';
import { formatPriceBand } from '@/lib/utils/kpi-formatters';
import { formatIssueSizeCrores } from '@/lib/utils';
import { ValuationSection } from '@/components/ipo/ValuationSection';
import { computeValuation, printedOrBackupPe } from '@ipodhan/shared/utils/valuation';
import { peSourceNote } from '@/lib/ipo-detail/pe-note';
import { printedValuation, shownValuation, withReadTimeValuation } from '@/lib/services/read-time-valuation';
import { IPOSectionNav } from '@/components/ipo-detail/IPOSectionNav';
import { DocumentList } from '@/components/ipo/DocumentList';
import { AllotmentCheckerCard } from '@/components/ipo/AllotmentCheckerCard';
import { AddToCalendar } from '@/components/ipo-detail/AddToCalendar';
import { AllotmentChanceCard } from '@/components/ipo-detail/AllotmentChanceCard';
import { maxNiiApplicants, shownRetailMaxAllottees } from '@/lib/utils/max-applicants';
import { IpoDetailsRepository } from '@/lib/repositories/ipo-details-repository';
import { switchOn } from '@ipodhan/shared/utils/slot-switches';
import { LotCalculator } from '@/components/tools/LotCalculator';
import { WatchlistButton } from '@/components/watchlist/WatchlistButton';
import { IpoSummaryPanel } from '@/components/ipo-detail/IpoSummaryPanel';
import { buildIpoFaq } from '@/lib/seo/ipo-faq';
import { ShareButton } from '@/components/ipo-detail/ShareButton';
import { Breadcrumbs } from '@/components/layout/Breadcrumbs';
import { AffiliateSection } from '@/components/affiliate/AffiliateSection';
import { ListingPerformance } from '@/components/ipo/ListingPerformance';
import { InfoSection } from '@/components/ipo/InfoSection';
import { blankLabels } from '@/lib/ipo-detail/blank-label';
import { loadBlankReasons } from '@/lib/services/blank-reasons-read';
import { BlankReasonsNote } from '@/components/ipo-detail/BlankReasonsNote';
import { PeerComparisonSection } from '@/components/ipo/PeerComparisonSection';
import { IndustryPeersSection } from '@/components/ipo/IndustryPeersSection';
import { loadIndustryPeers } from '@/lib/services/industry-peers';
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
import { hasFinancialsContent } from '@/components/ipo/charts/FinancialPerformanceCharts/utils';
import { isAdminFinal, YEAR_NAMED_FIELDS, type KpiPeriods } from '@ipodhan/shared/utils/kpi-period';
import { hasMinimumSubscriptionData } from '@/components/ipo/charts/SubscriptionDashboard/utils';
import { IPOObjectivesSection } from '@/components/ipo-detail/IPOObjectivesSection';
import { CompanyContactSection } from '@/components/ipo-detail/CompanyContactSection';
import { CategoryReservationSection } from '@/components/ipo-detail/CategoryReservationSection';
import { InShortCard } from '@/components/ipo-detail/InShortCard';
import { TerminalIpoNotice } from '@/components/ipo-detail/TerminalIpoNotice';
import { ListingNotConfirmedNotice } from '@/components/ipo-detail/ListingNotConfirmedNotice';
import { FieldSourcesRepository } from '@/lib/repositories/field-sources-repository';
import { FieldExtractionFailuresRepository } from '@/lib/repositories/field-extraction-failures-repository';
import { countsBlankInFiling } from '@/lib/ipo-detail/counts-blank';
import { readAboutSource } from '@/lib/ipo-detail/about-source';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { shareActionInForce } from '@ipodhan/shared/utils/share-action';
import { logger } from '@/lib/logger';
import { computeListingNotConfirmed } from '@/lib/services/listing-not-confirmed';
import { LotDetailsSection } from '@/components/ipo-detail/LotDetailsSection';
import { ListingDetailsSection } from '@/components/ipo-detail/ListingDetailsSection';
import { PriceSinceListingSection, ShareActionNotice } from '@/components/ipo-detail/PriceSinceListingSection';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { priceSinceListing, type PriceSinceListing } from '@ipodhan/shared/utils/price-since-listing';
import { IpoFaq } from '@/components/ipo-detail/IpoFaq';
import { LeadManagerSection } from '@/components/ipo-detail/LeadManagerSection';
import { registrarContactToShow } from '@/lib/registrars/sebi-registrar-contacts';
import { getSectorAverage } from '@/lib/utils/sector-averages';
import { cache } from 'react';
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { IpoValuationRepository } from '@ipodhan/shared/repositories/ipo-valuation-repository';
import { PromotersRepository } from '@ipodhan/shared/repositories/promoters-repository';
import { ShareholdingRepository } from '@ipodhan/shared/repositories/shareholding-repository';
import { isCompleteShareholding, ShareholdingSection, showPromoterSection } from '@/components/ipo/ShareholdingSection';
import { isShareholdingBlockEnabled } from '@/lib/config/feature-flags';
import { IpoIntermediariesRepository } from '@ipodhan/shared/repositories/ipo-intermediaries-repository';
import { RegulatoryLimitsRepository } from '@ipodhan/shared/repositories/regulatory-limits-repository';
import { individualCategory, retailMinLots } from '@ipodhan/shared/utils/retail-min-lots';
import { IpoRiskFactorsRepository } from '@ipodhan/shared/repositories/ipo-risk-factors-repository';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { gateFinancialData, gateStatements } from '@ipodhan/shared/utils/final-figures';
import { figureEvidenceOf } from '@/lib/services/final-figures-read';
import { withProvenReturns } from '@ipodhan/shared/utils/stated-returns';
import { DocumentFinancialTables } from '@/components/ipo-detail/DocumentFinancialTables';
import { documentFinancialTablesOn, hasStatementFigure, printableFinancials, statedReturns, withoutAdminFinal } from '@/lib/ipo-detail/document-financials';
import { BrlmTrackRecordRepository } from '@ipodhan/shared/repositories/brlm-track-record-repository';
import { SEARCH_CONFIG, SLUG_FALLBACK_MIN_SIMILARITY } from '@/lib/config/search';
import { LiveFigureAsAt, SourceLine } from '@/components/ipo-detail/FieldProvenanceLine';
import {
  IpoFieldPlanRepository,
  } from '@/lib/repositories/ipo-field-plan-repository';
import { advertHoldingRange, hasAnyHolding, provenHolding, readHoldingProvenance, withPromoterHoldingBasis } from '@/lib/ipo-detail/promoter-holding-basis';
import { blockSources, calculatedWords, listingSourceMap, sourceWords, statementCellKey, statementsNote, tableSource, writerSource } from '@/lib/services/provenance-field-groups';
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

const NO_SELLERS: SellingShareholderList = { rows: [], fromChittorgarh: false, hasChittorgarhRows: false };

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

  const { ipo, subscriptions, listingPerformance, ipoDetails, peerCompanies, financialData: storedFinancialData, anchorInvestor, documents } = data;

  // Latest subscription snapshot for the page's subscription figures
  const newestSubscription = subscriptions?.[0];
  const subscriptionMark = await getSubscriptionFinality(ipo.id, newestSubscription?.id);
  const publicCategories = await getPublicCategories(ipo.id, newestSubscription?.id);
  // A replacement is stored after the reading it replaces; the page prints the source's own time.
  const latestSubscription =
    newestSubscription && subscriptionMark.readAt ? { ...newestSubscription, timestamp: new Date(subscriptionMark.readAt) } : newestSubscription;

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
  const listingDateShown = listingNotConfirmed ? null : listingDateForReader(ipo.status, ipo.listingDate);

  const issuePriceForHistory = listingPerformance?.issuePrice ??
    (ipo.priceRangeMin === ipo.priceRangeMax ? ipo.priceRangeMax ?? null : null);
  let priceAfterListing: PriceSinceListing | null = null;
  const shareAction = listingPerformance?.shareActionExDate && shareActionInForce(listingPerformance.shareActionExDate, istDayIso())
    ? { exDate: listingPerformance.shareActionExDate, note: listingPerformance.shareActionNote ?? 'Bonus or share split' }
    : null;
  // The bonus/split record lives on the listing row: without one, nothing says the prices are comparable.
  if (ipo.status === 'LISTED' && !listingNotConfirmed && listingPerformance) {
    try {
      const closes = await new ListingPerformanceRepository(db, getRedisClient()).findDailyCloses(ipo.id);
      priceAfterListing = priceSinceListing(closes, { listingDate: ipo.listingDate, issuePrice: issuePriceForHistory, today: istDayIso(), shareAction });
    } catch (error) {
      logger.warn({ slug: ipo.slug, err: error instanceof Error ? error.message : String(error) }, '[ipo-page] price-after-listing read failed');
    }
  }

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

  // OD-331: a failed read of these two looks like "no diluted EPS stored", so no printed P/E then.
  let peEvidenceFailed = false;
  const loadPeEvidence = async <T,>(fn: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await fn();
    } catch {
      peEvidenceFailed = true;
      return [];
    }
  };

  // A41: everything below depends only on the IPO row, so it is awaited together, not one after another.
  const [
    admin,
    sectorAverageGain,
    valuationRows,
    promoterRows,
    acquisitionRangeRows,
    intermediaryRows,
    riskFactorRows,
    storedStatementRows,
    brlmTrackRecordRows,
    shareholdingRows,
    minApplicationRows,
    fieldProvenance,
    sellers,
    returnProofs,
    industryPeers,
    reservationRows,
  ] = await Promise.all([
    adminLookup,
    // Sector average for listed IPOs (Story 6.3)
    ipo.status === 'LISTED' && ipo.sector ? getSectorAverage(ipo.sector) : Promise.resolve(null),
    // §9.2 item 18 / §1.11: every child table the page reads directly hides the fields the IPO's
    // type makes not applicable, like the detail payload does (one helper, ipo-field-applicability).
    loadPeEvidence(async () => hideNotApplicableRows(ipo, 'ipo_valuation', await new IpoValuationRepository(db, redis).listByIpo(ipo.id))),
    safeLoad(async () => hideNotApplicableRows(ipo, 'promoters', await new PromotersRepository(db, redis).listPromotersByIpo(ipo.id)), []),
    safeLoad(async () => hideNotApplicableRows(ipo, 'promoter_acquisition_ranges', await new PromotersRepository(db, redis).listAcquisitionRangesByIpo(ipo.id)), []),
    safeLoad(async () => hideNotApplicableRows(ipo, 'ipo_intermediaries', await new IpoIntermediariesRepository(db, redis).listByIpo(ipo.id)), []),
    safeLoad(async () => hideNotApplicableRows(ipo, 'ipo_risk_factors', await new IpoRiskFactorsRepository(db, redis).listByIpo(ipo.id)), []),
    loadPeEvidence(async () => hideNotApplicableRows(ipo, 'financial_statements', await new FinancialStatementsRepository(db, redis).listByIpo(ipo.id))),
    safeLoad(async () => hideNotApplicableRows(ipo, 'brlm_track_record', await new BrlmTrackRecordRepository(db, redis).listBySourceIpo(ipo.id)), []),
    isShareholdingBlockEnabled() ? safeLoad(() => new ShareholdingRepository(db, redis).listByIpo(ipo.id), []) : Promise.resolve([]),
    // Empty on any failure: an SME page then shows its minimum application blank, never 1 lot.
    safeLoad(() => new RegulatoryLimitsRepository(db, redis).listByRule('min_application'), []),
    // Empty on any failure: a page that cannot say where a number came from
    // still shows the number. The provenance line is a caveat on the facts, not
    // a gate on them (safeLoad, same as every other block above).
    safeLoad(() => fieldPlanRepository.getIPOProvenanceMap(ipo.id, ipo.slug), {}),
    // Only while its switch is on; which list an SME page may show is sellersShown's rule (OD-336).
    switchOn('ENABLE_IPO_SELLING_SHAREHOLDERS')
      ? safeLoad(async () => sellersShown(ipo.segment, await new SellingShareholderRepository(db, redis).listByIpo(ipo.id)), NO_SELLERS)
      : Promise.resolve(NO_SELLERS),
    // Empty on any failure: an unproven ROE or RoNW stays blank.
    safeLoad(() => new FinancialStatementsRepository(db, redis).listReturnProofs(ipo.id), []),
    loadIndustryPeers(ipo),
    safeLoad(() => new IpoDetailsRepository(db, redis).listReservation(ipo.id), []),
  ]);

  // Once the final prospectus is out, a figure not tied to a final document is never shown as final.
  const evidence = await figureEvidenceOf(ipo);
  // An ROE or RoNW also needs a read by the current reader behind it (E-roe-tile-blank).
  const financialStatementRows = gateStatements(
    ipo,
    withProvenReturns(storedStatementRows, returnProofs, evidence.adminHeld),
    evidence
  );

  // A stored figure that fails the shared check is never printed.
  const printable = printableFinancials(gateFinancialData(ipo, storedFinancialData, evidence), financialStatementRows, ipo.priceRangeMax);
  // Market cap and P/E are worked out now from their inputs, never read from a stored figure (OD-284).
  const readTime = computeValuation({
    priceCap: ipo.priceRangeMax,
    priceFloor: ipo.priceRangeMin,
    sharesPreIssue: ipoDetails?.sharesPreIssue,
    printedPostEps: printable?.postIpoEps,
    issueSize: ipo.issueSize,
    sharesPostIssue: ipoDetails?.sharesPostIssue,
    printed: printedValuation(valuationRows),
    statements: financialStatementRows,
    todayIst: istDayIso(new Date()),
  });
  // OD-331: with no diluted EPS to divide by, a printed P/E only.
  const pagePe = peEvidenceFailed ? null : printedOrBackupPe({
    computedPe: readTime.peRatio,
    priceCap: ipo.priceRangeMax,
    statements: storedStatementRows,
    printed: valuationRows,
    backup: {
      pe: storedFinancialData?.backupPe,
      fiscalYear: storedFinancialData?.backupPeYear,
      priceCap: storedFinancialData?.backupPeCap,
    },
    todayIst: istDayIso(new Date()),
  });
  const peNote = pagePe ? peSourceNote(pagePe, documents) : undefined;
  // 4a: with the document tables on, the ratios printed below come from the document, never a refresh.
  // The KPI block also names where a stated return came from.
  const stated = withoutAdminFinal(statedReturns(financialStatementRows), storedFinancialData);
  // Promoter holding prints only when it is known to be promoter plus promoter group.
  const holdingProvenance = await readHoldingProvenance(
    () => new FieldSourcesRepository(db, redis).findByTable(ipo.id, 'financial_data'),
    { slug: ipo.slug },
    logger
  );
  const financialData = withReadTimeValuation(withPromoterHoldingBasis(printable, holdingProvenance), readTime);
  const aboutSource = ipo.companyDescription
    ? await readAboutSource(
        () => new FieldSourcesRepository(db, redis).findByField(ipo.id, 'ipos', 'companyDescription'),
        { slug: ipo.slug },
        logger
      )
    : null;
  // D106: whether the filing printed the category counts blank. Empty on any failure.
  const openFailures = await safeLoad(() => new FieldExtractionFailuresRepository(db, redis).findUnresolvedForIPO(ipo.id), []);
  // OD-312: why each blank on this page is blank, from stored evidence only.
  const blankReasons = await loadBlankReasons(
    { ...ipo, ipoDetails, documents, subscriptions, listingPerformance, anchorInvestor, peerCompanies },
    {
      financialData: pagePe ? { ...financialData, peRatio: String(pagePe.peRatio) } : financialData,
      statements: financialStatementRows,
      listingNotConfirmed,
      priceToBook: readTime.priceToBook,
    }
  );
  // 2B.15: the advert's floor-to-cap holding stands in until the price is fixed and no single figure is proven.
  const priceFixed = ipo.status === 'LISTED' || Boolean(listingPerformance?.issuePrice) ||
    (documents ?? []).some((d) => d.type === 'PROSPECTUS');
  const postIssueRange = financialData?.promoterHoldingPostIssue ? null : advertHoldingRange(
    valuationRows,
    await readHoldingProvenance(
      () => new FieldSourcesRepository(db, redis).findByTable(ipo.id, 'ipo_valuation'),
      { slug: ipo.slug },
      logger
    ),
    priceFixed,
    { floor: ipo.priceRangeMin, cap: ipo.priceRangeMax }
  );
  if (postIssueRange && financialData?.promoterHoldingPreIssue) delete blankReasons.promoterHolding;
  const blank = blankLabels(blankReasons);

  // Requirement 10.1: one line per block, read from the stored source of the values the block prints.
  // Marks kept per table or per row, not per field, join the field map under the keys the lines below use.
  const marksOf = async (table: string) => safeLoad(() => new FieldSourcesRepository(db, redis).findByTable(ipo.id, table), []);
  const [valuationMarks, statementSources, shareholdingMarks, anchorMarks] = await Promise.all(
    ['ipo_valuation', 'financial_statements', 'ipo_shareholding', 'anchor_investors'].map(marksOf)
  );
  const sourceMap = { ...fieldProvenance };
  const valuationEvent = printedValuation(valuationRows)?.pricingEvent;
  const valuationMark = valuationMarks.find((r) => r.fieldName === valuationEvent);
  if (valuationMark) sourceMap['ipo_valuation.total_shares_at_cap'] = { key: 'ipo_valuation.total_shares_at_cap', tableName: 'ipo_valuation', fieldName: 'total_shares_at_cap', ...writerSource(valuationMark.source, valuationMark.dataLineage) };
  // The EPS the P/E divides by: that year's own cell mark, else the table's.
  if (readTime.peFiscalYear) {
    const row = financialStatementRows.find((r) => r.fiscalYear === readTime.peFiscalYear && (!readTime.peBasis || (r.basis ?? '') === readTime.peBasis));
    const cellKey = statementCellKey(readTime.peFiscalYear, row?.basis, 'epsDiluted');
    const own = statementSources.find((r) => `${r.rowKey}|${r.fieldName}` === cellKey);
    const eps = own ? writerSource(own.source, own.dataLineage) : tableSource(statementSources);
    if (eps) sourceMap['financial_statements.eps_diluted'] = { key: 'financial_statements.eps_diluted', tableName: 'financial_statements', fieldName: 'eps_diluted', ...eps };
  }
  const sourcesFor = (shown: ReadonlyArray<readonly [string, unknown]>) =>
    blockSources(sourceMap, shown.filter(([, value]) => value !== null && value !== undefined && value !== '').map(([key]) => key));
  const calc = (...inputs: string[]) => calculatedWords(sourceMap, inputs);
  // 10.2: each worked-out figure is checked against its own inputs.
  const upperPriceKey = ipo.priceRangeMax ? 'ipos.price_range_max' : 'ipos.price_range_min';
  const lotWords = calc('ipos.lot_size', upperPriceKey);
  const marketCapInputs = ['ipo_details.shares_post_issue', 'ipos.price_range_max'];
  const valuationWords = calc(
    ...(readTime.marketCapCr !== null ? marketCapInputs : []),
    ...(readTime.peRatio !== null && !readTime.pePrinted ? ['ipos.price_range_max', 'financial_statements.eps_diluted'] : [])
  );
  const tileSources = sourcesFor([
    ['ipos.price_range_max', ipo.priceRangeMax ?? ipo.priceRangeMin],
    ['ipos.lot_size', ipo.lotSize],
    ['ipos.issue_size', ipo.issueSize ? Number(ipo.issueSize) : null],
  ]);
  // The label of each card row, the stored field behind it and its value.
  const isMainboardIpo = ipo.segment !== 'SME';
  const issueRows = [
    ['Face value', 'ipos.face_value', ipo.faceValue],
    ['Issue type', 'ipo_details.issue_type', ipoDetails?.issueType],
    ['Employee discount', 'ipo_details.employee_discount', isMainboardIpo ? ipoDetails?.employeeDiscount : null],
    ['Listing at', 'ipos.listing_exchanges', ipo.listingExchanges?.length ? ipo.listingExchanges : null],
    ['ISIN', 'ipos.isin', ipo.status === 'LISTED' ? ipo.isin ?? ipoDetails?.isin : null],
    ['Issue size', 'ipos.issue_size', ipo.issueSize],
    ['Fresh issue', 'ipo_details.fresh_issue', ipoDetails?.freshIssue],
    ['Offer for sale', 'ipo_details.ofs_issue', ipoDetails?.ofsIssue],
    // Worked out from the two amounts above, so it carries the mark of the one that decides it.
    ['Sale type', ipoDetails?.ofsIssue ? 'ipo_details.ofs_issue' : 'ipo_details.fresh_issue', ipoDetails?.ofsIssue ?? ipoDetails?.freshIssue],
    ...(switchOn('ENABLE_IPO_SHARE_COUNTS')
      ? ([
          ['Issue size in shares', 'ipo_valuation.total_shares_at_cap', printedValuation(valuationRows)?.totalSharesAtCap],
          ['Shares before the issue', 'ipo_details.shares_pre_issue', ipoDetails?.sharesPreIssue],
          ['Shares after the issue', 'ipo_details.shares_post_issue', ipoDetails?.sharesPostIssue],
        ] as const)
      : []),
  ] as const;
  const cardSources = sourcesFor(issueRows.map(([, key, value]) => [key, value] as const));
  const cardMarks = Object.fromEntries(issueRows.map(([label, key]) => [label, cardSources.marks[key] ?? '']));

  // 10.6: the exchange a listing-day price came from is the one its field_sources row names.
  const listingMap = listingSourceMap(
    fieldProvenance,
    listingPerformance
      ? await safeLoad(() => new FieldSourcesRepository(db, redis).findByTable(ipo.id, 'listing_performance'), [])
      : []
  );
  const listingSources = blockSources(
    listingMap,
    ([
      ['listing_performance.listing_price', listingPerformance?.listingPrice],
      ['listing_performance.listing_close_price', listingPerformance?.listingClosePrice],
      ['listing_performance.listing_high_price', listingPerformance?.listingHighPrice],
      ['listing_performance.listing_low_price', listingPerformance?.listingLowPrice],
    ] as const).filter(([, value]) => value !== null && value !== undefined).map(([key]) => key)
  );
  const subscriptionSource = latestSubscription
    ? await getSubscriptionSource(ipo.id, newestSubscription?.id, (latestSubscription as { scope?: string | null }).scope)
    : null;
  const statementsLine = statementsNote(statementSources);

  // The prospectus supersedes the price-band ad when both were extracted.
  const valuation = printedValuation(valuationRows, { priceFloor: ipo.priceRangeMin, priceCap: ipo.priceRangeMax });

  // OD-364: the offer document's own row.
  const printedNetOffer = shownPrintedNetOffer({
    stored: ipoDetails?.netOfferShares,
    documents,
    issueShares: toNum(valuation?.totalSharesAtCap ?? null),
    marketMaker: toNum(ipoDetails?.marketMakerShares ?? null),
    employee: toNum(ipoDetails?.employeeSharesOffered ?? null),
  });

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
  // W-151: an `ipo_details` row now exists for every IPO with a persisted
  // filing, so row-existence no longer means "there is reservation data".
  // Gate on the VALUES, not on row existence.
  const hasReservationData = Boolean(
    ipoDetails &&
      (ipoDetails.qibSharesOffered ||
        ipoDetails.niiSharesOffered ||
        ipoDetails.retailSharesOffered ||
        ipoDetails.employeeSharesOffered ||
        ipoDetails.anchorSharesOffered ||
        (allocationPct && Object.keys(allocationPct).length > 0))
  );
  const hasObjectives = (ipo.objectives?.length ?? 0) > 0;
  const hasPromoterHolding = hasAnyHolding(financialData) || postIssueRange !== null;
  const showPromoter = showPromoterSection({
    hasPromoterHolding,
    promoterRows: promoterRows.length,
    acquisitionRanges: acquisitionRangeRows.length,
    shareholding: shareholdingRows,
  });
  const hasKpis = Boolean(financialData);
  const hasPeers = (peerCompanies?.length ?? 0) > 0;
  // ipos.lead_managers is the home of this list; the ipo_details copy is no longer planned (OD-311).
  // An empty list is an answer (an admin emptied it, 8.5); only a column never written falls back.
  const leadManagers = ipo.leadManagers ? (ipo.leadManagers.length > 0 ? ipo.leadManagers : null) : (ipoDetails?.leadManagers ?? null);
  const registrarName = ipo.registrar || ipo.registrarRelation?.name || null;
  const registrarContact = registrarContactToShow(registrarName, intermediaryRows, ipo.companyName);

  const hasDocuments = (documents?.length ?? 0) > 0;



  // Fact ribbon cells (spec D2 order)
  const fmtShortDate = (d: string | null) =>
    d
      ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
      : 'TBA';
  // Smallest retail application in lots: 1 mainboard, 2 SME from 2025-03-08 (regulatory_limits row).
  const minRetailLots = retailMinLots(minApplicationRows, ipo.segment, ipo.openDate ?? istDayIso(new Date()));
  const applicationCategory = individualCategory(minApplicationRows, ipo.segment, ipo.openDate ?? istDayIso(new Date()));
  const minInvestment =
    ipo.lotSize && ipo.priceRangeMax && minRetailLots !== null
      ? minRetailLots * ipo.lotSize * Number(ipo.priceRangeMax)
      : null;
  const isMainboard = ipo.segment !== 'SME';
  const isFrozen = ipo.status === 'WITHDRAWN' || ipo.status === 'DELISTED';
  const hasNoTimetable = isPulledStatus(ipo.status);
  const showSubscription = ipo.status === 'OPEN' || ipo.status === 'CLOSED' || ipo.status === 'LISTED';
  const fixedPrice = isFixedPriceIssue(ipoDetails?.issueType ?? null, ipo.priceRangeMin, ipo.priceRangeMax);
  const ribbonCells = [
    {
      label: priceLabel(fixedPrice),
      value:
        ipo.priceRangeMin || ipo.priceRangeMax
          ? formatPriceBand(ipo.priceRangeMin, ipo.priceRangeMax)
          : 'TBA',
    },
    { label: 'Lot Size', value: ipo.lotSize ? `${Number(ipo.lotSize).toLocaleString('en-IN')} shares` : 'TBA' },
    {
      label: 'Min. Investment',
      value: minInvestment ? `₹${minInvestment.toLocaleString('en-IN')}` : 'TBA',
    },
    {
      label: 'Issue Size',
      value: formatIssueSizeCrores(ipo.issueSize).replace(' Crores', ' Cr'),
    },
    ...(subscriptionValue !== null
      ? [{ label: 'Subscription', value: `${Number(subscriptionValue).toFixed(2)}x` }]
      : []),
    {
      label: 'Open–Close',
      value: hasNoTimetable ? 'No dates' : `${fmtShortDate(ipo.openDate)} – ${fmtShortDate(ipo.closeDate)}`,
    },
    { label: 'Listing', value: hasNoTimetable ? 'No dates' : fmtShortDate(listingDateShown) },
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
    category: applicationCategory,
    fixedPrice,
    registrarName: ipo.registrarRelation?.shortName || ipo.registrar || null,
    upiCutoffTime: ipoDetails?.upiCutoffTime ?? null,
  };
  const statusLabelFor = (st: string) =>
    ({ UPCOMING: 'Upcoming', OPEN: 'Open now', CLOSED: 'Closed', LISTED: 'Listed', WITHDRAWN: 'Withdrawn', POSTPONED: 'Postponed', DELISTED: 'Delisted' } as Record<string, string>)[st] ?? st;
  const hasFaq = buildIpoFaq(faqInput).length > 0;

  // A section and its tab share one condition, so a tab never opens onto nothing.
  // An admin's saved figure is final (OD-102) and is shown with no year named.
  const adminFinalFigures = YEAR_NAMED_FIELDS.filter((field) => {
    const stored = storedFinancialData as (Partial<Record<typeof field, unknown>> & { kpiPeriods?: KpiPeriods | null }) | null | undefined;
    const value = stored?.[field];
    return value !== null && value !== undefined && isAdminFinal(field, Number(value), stored?.kpiPeriods);
  });
  const showFinancials = hasFinancialsContent(financialData, financialStatementRows, ipo.priceRangeMax, adminFinalFigures, documentFinancialTablesOn());
  const hasSubscriptionContent = showSubscription && hasMinimumSubscriptionData(subscriptions || []);

  // Sticky anchor nav (Screener pattern) — only sections that actually render
  const sectionNavItems = [
    { id: 'summary', label: 'Summary' },
    !isFrozen && { id: 'details', label: 'IPO details' },
    !hasNoTimetable && { id: 'timetable', label: 'Timetable' },
    ipo.companyDescription && { id: 'overview', label: 'Company' },
    !isFrozen && hasReservationData && { id: 'reservation', label: 'Reservation' },
    !hasNoTimetable && { id: 'lot', label: 'Lot size' },
    hasSubscriptionContent && { id: 'subscription', label: 'Subscription' },
    showFinancials && { id: 'financials', label: 'Financials' },
    hasPeers && { id: 'peers', label: 'Peers' },
    !isFrozen && hasFaq && { id: 'faq', label: 'FAQ' },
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
      <div className="min-h-screen">
        {/* Breadcrumbs Navigation */}
        <div className="border-b bg-card">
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

        {/* Tier 1: Above Fold Content (SSR) */}
        <IPOHeader ipo={{ ...ipo, ipoDetails: ipoDetails ? { upiCutoffTime: ipoDetails.upiCutoffTime } : null, listingDate: listingDateShown }} listingNotConfirmed={listingNotConfirmed} />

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
            <div className="flex flex-wrap gap-2">
              <ShareButton title={`${ipo.companyName} IPO`} />
              <WatchlistButton slug={ipo.slug} companyName={ipo.companyName} />
            </div>

            <IPOSectionNav items={sectionNavItems} />

            {/* 1. Summary: about 100 words written from the fields below */}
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
                minRetailLots,
                category: applicationCategory,
                leadManager: leadManagers?.[0] ?? null,
                openDate: ipo.openDate,
                closeDate: ipo.closeDate,
                allotmentDate: ipo.allotmentDate,
                listingDate: listingDateShown,
                registrar: ipo.registrarRelation?.shortName || ipo.registrar || null,
                status: ipo.status,
                todayIst: istDayIso(new Date()),
                blank,
              }}
            />

            {/* 2. Apply row while the reader can still act; the allotment check afterwards */}
            {(ipo.status === 'OPEN' || ipo.status === 'UPCOMING') && (
              <AffiliateSection ipoId={ipo.id} companyName={ipo.companyName} status={ipo.status} openDate={ipo.openDate} todayIst={istDayIso(new Date())} closeDate={ipo.closeDate} upiCutoffTime={ipoDetails?.upiCutoffTime ?? null} />
            )}
            {(ipo.status === 'CLOSED' || ipo.status === 'LISTED') && (
              <AllotmentCheckerCard
                status={ipo.status}
                registrar={ipo.registrarRelation?.shortName || ipo.registrar || 'Registrar'}
                registrarUrl={ipo.registrarRelation?.allotmentCheckUrl || null}
                companyName={ipo.companyName}
              />
            )}

            {/* 3. IPO details: five tiles; an empty one says whose gap it is */}
            {!isFrozen && (
              <>
                <IpoDetailsTiles
                  priceMin={ipo.priceRangeMin}
                  priceMax={ipo.priceRangeMax}
                  issueType={ipoDetails?.issueType ?? null}
                  lotSize={ipo.lotSize}
                  minRetailLots={minRetailLots}
                  issueSize={ipo.issueSize ? Number(ipo.issueSize) : null}
                  marketCap={readTime.marketCapCr}
                  blank={blank}
                  marks={{
                    price: tileSources.marks['ipos.price_range_max'],
                    lot: tileSources.marks['ipos.lot_size'],
                    issueSize: tileSources.marks['ipos.issue_size'],
                  }}
                  minInvestmentWords={lotWords}
                  marketCapWords={calc(...marketCapInputs)}
                />
                <SourceLine line={tileSources.line} />
              </>
            )}

            {/* 3b. Share price after listing (listed only) */}
            {priceAfterListing && <PriceSinceListingSection price={priceAfterListing} />}
            {!priceAfterListing && shareAction && ipo.status === 'LISTED' && !listingNotConfirmed && (
              <ShareActionNotice action={shareAction} />
            )}

            {ipo.status === 'LISTED' &&
             listingPerformance &&
             hasExchangeListingDay(listingPerformance) &&
             listingPerformance.listingPrice !== null && (
              <>
              {admin && <div className="mb-2 flex justify-end"><AdminEditButton section="listing" label="Edit listing" /></div>}
              <ListingDetailsSection
                listingDate={listingDateShown}
                symbol={ipo.symbol}
                issuePrice={listingPerformance.issuePrice}
                listingPrice={listingPerformance.listingPrice}
                listingGainPercent={toNum(listingPerformance.listingGainPercent)}
                listingOpenPrice={toNum(listingPerformance.listingOpenPrice)}
                listingHighPrice={toNum(listingPerformance.listingHighPrice)}
                listingLowPrice={toNum(listingPerformance.listingLowPrice)}
                listingClosePrice={toNum(listingPerformance.listingClosePrice)}
                priceExchange={sourceWords(listingMap['listing_performance.listing_price']?.chosenSource)}
                closeExchange={sourceWords(listingMap['listing_performance.listing_close_price']?.chosenSource)}
                marks={{
                  close: listingSources.marks['listing_performance.listing_close_price'],
                  high: listingSources.marks['listing_performance.listing_high_price'],
                  low: listingSources.marks['listing_performance.listing_low_price'],
                  price: listingSources.marks['listing_performance.listing_price'],
                }}
              />
              <SourceLine line={listingSources.line} />
              </>
            )}

            {/* 4a / 4b. Issue and Size and structure */}
            <div>
              {admin && <div className="mb-2 flex justify-end"><AdminEditButton section="details" label="Edit details" /></div>}
              <IssueFactsCards
                segment={ipo.segment ?? null}
                issueSize={ipo.issueSize ? Number(ipo.issueSize) : null}
                issueType={ipoDetails?.issueType ?? null}
                faceValue={ipo.faceValue}
                freshIssueSize={ipoDetails?.freshIssue ? Number(ipoDetails.freshIssue) : null}
                offerForSaleSize={ipoDetails?.ofsIssue ? Number(ipoDetails.ofsIssue) : null}
                marketMakerShares={ipoDetails?.marketMakerShares ?? null}
                capPrice={ipo.priceRangeMax}
                fixedPrice={fixedPrice}
                employeeDiscount={toNum(ipoDetails?.employeeDiscount ?? null)}
                exchanges={ipo.listingExchanges ?? null}
                shareCounts={
                  // Off by default: switched on after live IPOs are checked against their documents.
                  switchOn('ENABLE_IPO_SHARE_COUNTS')
                    ? {
                        issue: toNum(valuation?.totalSharesAtCap ?? null),
                        preIssue: toNum(ipoDetails?.sharesPreIssue ?? null),
                        postIssue: toNum(ipoDetails?.sharesPostIssue ?? null),
                      }
                    : null
                }
                expected={
                  switchOn('ENABLE_IPO_SHARE_COUNTS') && !valuation?.freshSharesAtCap && !valuation?.sharesAtCap &&
                  // A corrigendum can revise the amounts and counts, so nothing is worked out while one is on file.
                  !(documents ?? []).some((d) => d.type === 'CORRIGENDUM' || /corrigend/i.test(d.url ?? ''))
                    ? expectedShares({
                        issueSize: toNum(ipo.issueSize ?? null),
                        freshIssue: toNum(ipoDetails?.freshIssue ?? null),
                        offerForSale: toNum(ipoDetails?.ofsIssue ?? null),
                        // A fixed-price issue has no upper price to expect counts at.
                        upperPrice: isFixedPriceIssue(ipoDetails?.issueType ?? null, ipo.priceRangeMin, ipo.priceRangeMax) ? null : ipo.priceRangeMax,
                        marketMakerShares: ipoDetails?.marketMakerShares ?? null,
                        preIssueShares: toNum(ipoDetails?.sharesPreIssue ?? null),
                        postIssueShares: toNum(ipoDetails?.sharesPostIssue ?? null),
                        employeeDiscount: toNum(ipoDetails?.employeeDiscount ?? null),
                        employeeShares: toNum(ipoDetails?.employeeSharesOffered ?? ipoDetails?.maxEmployeeSubscription ?? null),
                        preIpoPlacement: ipoDetails?.preIpoPlacement ?? null,
                      })
                    : null
                }
                netOfferShares={printedNetOffer ?? netOfferShares({
                    segment: ipo.segment ?? null,
                    issueShares: toNum(valuation?.totalSharesAtCap ?? null),
                    issueSizeInr: toNum(ipo.issueSize ?? null),
                    capPrice: ipo.priceRangeMax,
                    qib: toNum(ipoDetails?.qibSharesOffered ?? null),
                    nii: toNum(ipoDetails?.niiSharesOffered ?? null),
                    retail: toNum(ipoDetails?.retailSharesOffered ?? null),
                    anchor: toNum(ipoDetails?.anchorSharesOffered ?? null),
                    employee: toNum(ipoDetails?.employeeSharesOffered ?? null),
                    marketMaker: toNum(ipoDetails?.marketMakerShares ?? null),
                })}
                netOfferPrinted={printedNetOffer !== null}
                netOfferPrintedSource={sourceWords(sourceMap['ipo_details.net_offer_shares']?.chosenSource, sourceMap['ipo_details.net_offer_shares']?.chosenDocumentType)}
                marks={cardMarks}
                calculatedWords={calc(
                  'ipo_valuation.total_shares_at_cap',
                  ...(ipoDetails?.marketMakerShares ? ['ipo_details.market_maker_shares'] : []),
                  ...(ipoDetails?.employeeSharesOffered ? ['ipo_details.employee_shares_offered'] : [])
                )}
                isin={ipo.status === 'LISTED' ? ipo.isin ?? ipoDetails?.isin ?? null : null}
              />
              <SourceLine line={cardSources.line} />
            </div>

            {/* 5. IPO timetable (a pulled offer has no schedule) */}
            {!hasNoTimetable && (
              <>
                <div id="timetable" className="scroll-mt-28">
                <IPOTimelineWidget
                  awaitedLabel={blank.dates}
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
                  computedUpiCutoffTime={computedUpiCutoff({
                    offeringType: ipo.offeringType,
                    openDate: ipo.openDate,
                    closeDate: ipo.closeDate,
                    stored: ipoDetails?.upiCutoffTime ?? null,
                  })}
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
              </>
            )}

            {/* 6. About the company (hides when empty) */}
            {ipo.companyDescription && (
              <section id="overview" className="scroll-mt-28">
                <CompanyOverview companyName={ipo.companyName} companyDescription={ipo.companyDescription} descriptionSource={aboutSource} riskFactors={[]} riskFactorItems={[]} />
              </section>
            )}

            {/* 6b. The company's own strengths, only while its switch is on (hides when empty) */}
            {switchOn('ENABLE_IPO_STRENGTHS') && (
              <CompanyStrengths strengths={(ipoDetails?.competitiveStrengths as string[] | null) ?? []} />
            )}

            {/* 7. Issue reservation, with the bid limits on a mainboard issue (hides when empty) */}
            {!isFrozen && hasReservationData && ipoDetails && (
              <section id="reservation" className="scroll-mt-28 space-y-5">
                <CategoryReservationSection
                  reservationData={{
                    qibSharesOffered: ipoDetails.qibSharesOffered,
                    niiSharesOffered: ipoDetails.niiSharesOffered,
                    retailSharesOffered: ipoDetails.retailSharesOffered,
                    // Off by default: switched on after live IPOs are checked against their documents.
                    retailMaxAllottees: shownRetailMaxAllottees(
                      ipoDetails.retailMaxAllottees,
                      { retailShares: ipoDetails.retailSharesOffered, lotSize: ipo.lotSize, minRetailLots },
                      switchOn('ENABLE_IPO_MAX_APPLICANTS')
                    ),
                    employeeSharesOffered: ipoDetails.employeeSharesOffered,
                    anchorSharesOffered: ipoDetails.anchorSharesOffered,
                  }}
                  allocationPct={allocationPct}
                  category={applicationCategory}
                  niiMaxAllottees={
                    switchOn('ENABLE_IPO_MAX_APPLICANTS') && !fixedPrice
                      ? maxNiiApplicants({
                          niiShares: ipoDetails.niiSharesOffered,
                          rows: reservationRows,
                          lotSize: ipo.lotSize,
                          capPrice: toNum(ipo.priceRangeMax),
                          minRetailLots,
                          category: applicationCategory,
                        })
                      : null
                  }
                  niiAllotteesUnconfirmed={switchOn('ENABLE_IPO_MAX_APPLICANTS') && !fixedPrice}
                  retailWorkedOut={ipoDetails.retailMaxAllottees == null}
                  marketMakerShares={isMainboard || !switchOn('ENABLE_IPO_SHARE_COUNTS') ? null : ipoDetails.marketMakerShares ?? null}
                  designatedExchange={ipoDetails.designatedExchange ?? null}
                  countsBlankInFiling={countsBlankInFiling(openFailures, documents)}
                  noAnchorPortion={blankReasons.noAnchorStated === true}
                  fixedPrice={fixedPrice}
                  anchorNotApplicable={blankReasons.anchor === 'NOT_APPLICABLE'}
                />
                {!hasNoTimetable && isMainboard && !fixedPrice && <BidLimitsTable />}
              </section>
            )}

            {/* 8. IPO lot size. With no lot it says whose gap it is; a pulled offer takes no application. */}
            {!hasNoTimetable && (ipo.lotSize && ipo.priceRangeMax ? (
              <section id="lot" className="scroll-mt-28 space-y-5">
                <LotDetailsSection
                  lotSize={ipo.lotSize}
                  priceRangeMin={ipo.priceRangeMin}
                  priceRangeMax={ipo.priceRangeMax}
                  faceValue={ipo.faceValue}
                  minBidQuantity={null}
                  minRetailLots={minRetailLots}
                  mainboard={isMainboard}
                  category={applicationCategory}
                  fixedPrice={fixedPrice}
                />
                <SourceLine line={lotWords} />
                <LotCalculator
                  mode="embedded"
                  ipoData={{
                    id: ipo.id,
                    companyName: ipo.companyName,
                    slug: ipo.slug,
                    priceRangeMax: ipo.priceRangeMax,
                    lotSize: ipo.lotSize,
                    applicationCategory,
                    minRetailLots,
                    fixedPrice,
                  }}
                  title="Calculate Your Investment"
                  description="Find out how many lots you can buy with your investment amount"
                />
              </section>
            ) : (
              <section id="lot" className="ds-card scroll-mt-28">
                <h2 className="ds-card-title">IPO lot size</h2>
                <p className="text-sm italic text-muted-foreground">
                  {`${ipo.lotSize ? blank.price : blank.lot}. The lot table appears here once we have the lot size and price.`}
                </p>
              </section>
            ))}

            {/* 8b. Anchor investors: hides when there is no anchor round (SME rule in anchorBlockShown) */}
            {anchorBlockShown({ segment: ipo.segment ?? null, frozen: hasNoTimetable, anchor: anchorInvestor }) && (
            <AnchorInvestorsSection
              bidDate={anchorInvestor?.bidDate || null}
              totalSharesOffered={anchorInvestor?.totalSharesOffered ? Number(anchorInvestor.totalSharesOffered) : null}
              totalAmountRaised={anchorInvestor?.totalAmountRaised ? Number(anchorInvestor.totalAmountRaised) : null}
              amountWithheld={(anchorInvestor as { amountWithheld?: boolean } | null)?.amountWithheld}
              rowAmountsWithheld={(anchorInvestor as { rowAmountsWithheld?: boolean } | null)?.rowAmountsWithheld}
              anchorInvestorsCount={anchorInvestor?.anchorInvestorsCount ?? null}
              fromSecondSite={(anchorInvestor as { fromSecondSite?: boolean } | null)?.fromSecondSite}
              fromReport={anchorMarks.some((r) => (r.dataLineage as { method?: string } | null)?.method === 'ANCHOR_ALLOCATION_REPORT')}
              lockIn50PercentDate={anchorInvestor?.lockIn50PercentDate || null}
              lockInRemainingDate={anchorInvestor?.lockInRemainingDate || null}
              lockInSplitApplies={(anchorInvestor as { lockInSplitApplies?: boolean } | null)?.lockInSplitApplies}
              investorList={anchorInvestor?.investorList || null}
            />
            )}

            {/* 9 and 10. Subscription beside the restated financials on a wide screen */}
            <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
              {showSubscription && (
                <div className="min-w-0 space-y-5">
                  {hasSubscriptionContent && (
                  <section id="subscription" className="scroll-mt-28">
                  <SubscriptionDashboard
                    subscriptions={subscriptions || []}
                    latestSubscription={latestSubscription ?? null}
                    companyName={ipo.companyName}
                    closeDate={ipo.closeDate ? new Date(ipo.closeDate) : null}
                    status={ipo.status}
                    bothExchanges={(ipo.listingExchanges?.length ?? 0) > 1}
                    isSme={ipo.segment === 'SME'}
                    individualLabel={applicationCategory === 'sme_individual' ? 'Individual' : 'Retail'}
                    finality={pageSubscriptionFinality(subscriptionMark, ipo.closeDate)}
                    publicCategories={publicCategories}
                    fixedPrice={fixedPrice}
                    priceBand={
                      ipo.priceRangeMin && ipo.priceRangeMax
                        ? { min: Number(ipo.priceRangeMin), max: Number(ipo.priceRangeMax) }
                        : null
                    }
                  />
                  <SourceLine line={sourceWords(subscriptionSource)} />
                  <LiveFigureAsAt label="Subscription" at={latestSubscription?.timestamp ?? null} />
                  </section>
                  )}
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
                </div>
              )}
              {(showFinancials || admin) && (
                <section id="financials" className="scroll-mt-28 min-w-0">
                {admin && <div className="mb-2 flex justify-end"><AdminEditButton section="financials" label="Edit financials" /></div>}
                <FinancialPerformanceCharts
                  financialData={financialData}
                  companyName={ipo.companyName}
                  status={ipo.status}
                  statements={financialStatementRows}
                  priceCap={ipo.priceRangeMax}
                  adminFinal={adminFinalFigures}
                  documentTables={documentFinancialTablesOn()}
                  sourceNote={statementsLine}
                />
                </section>
              )}
            </div>

            {/* 10b. Who is selling in the offer for sale (hides when empty) */}
            <SellingShareholders sellers={sellers.rows} fromChittorgarh={sellers.fromChittorgarh} fixedPrice={fixedPrice} />

            {/* 11 and 12. Objects of the issue beside the key performance indicators */}
            {(hasObjectives || hasKpis || pagePe || stated || financialStatementRows.some(hasStatementFigure) || concentrationKpis.length > 0) && (
              <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
                {hasObjectives && (
                  <IPOObjectivesSection
                    objectives={ipo.objectives}
                    totalIssueSize={ipo.issueSize ? Number(ipo.issueSize) : undefined}
                  />
                )}
                {(hasKpis || pagePe || stated || financialStatementRows.some(hasStatementFigure) || concentrationKpis.length > 0) && (
                  <KPIHighlightSection
                    financialData={financialData || pagePe || readTime.marketCapCr !== null || readTime.peRatio !== null || readTime.priceToBook !== undefined ? {
                      ...readTime,
                      marketCap: readTime.marketCapCr,
                      peRatio: readTime.peRatio ?? pagePe?.peRatio ?? null,
                      peNote,
                      preIpoEps: financialData?.preIpoEps ? Number(financialData.preIpoEps) : null,
                      postIpoEps: financialData?.postIpoEps ? Number(financialData.postIpoEps) : null,
                      ronw: financialData?.ronw ? Number(financialData.ronw) : null,
                      roe: financialData?.roe ? Number(financialData.roe) : null,
                      netWorth: financialData?.netWorth ? Number(financialData.netWorth) : null,
                      periodYears: { ...financialData?.periodYears, peRatio: readTime.peFiscalYear },
                    } : null}
                    ipoData={{
                      priceRangeMax: ipo.priceRangeMax,
                      issueSize: ipo.issueSize ? Number(ipo.issueSize) : null,
                    }}
                    statements={financialStatementRows}
                    fixedPrice={fixedPrice}
                    stated={stated}
                    concentrationKpis={concentrationKpis}
                  />
                )}
              </div>
            )}

            {!isFrozen && <ShareholdingSection rows={shareholdingRows} fixedPrice={fixedPrice} sourceNote={sourceWords(tableSource(shareholdingMarks)?.chosenSource, tableSource(shareholdingMarks)?.chosenDocumentType)} />}

            {!isFrozen && documentFinancialTablesOn() && <DocumentFinancialTables rows={financialStatementRows} sources={statementSources} />}

            {/* 13 and 14. Valuation beside the shareholding */}
            {(valuation || showPromoter) && !isFrozen && (
              <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
                {valuation && (
                  <ValuationSection
                    calculatedWords={valuationWords}
                    valuation={shareSplitForSale(
                      shownValuation(valuation, readTime, ipo.priceRangeMax, ipo.issueSize),
                      saleType(
                        ipo.issueSize ? Number(ipo.issueSize) : null,
                        ipoDetails?.freshIssue ? Number(ipoDetails.freshIssue) : null,
                        ipoDetails?.ofsIssue ? Number(ipoDetails.ofsIssue) : null
                      )
                    )}
                    peFiscalYear={readTime.peFiscalYear}
                    printedPe={pagePe && peNote ? { value: pagePe.peRatio, note: peNote } : undefined}
                    faceValue={ipo.faceValue ?? null}
                    fixedPrice={fixedPrice}
                  />
                )}
                {showPromoter && (
                  <PromoterHoldingSection
                    fixedPrice={fixedPrice}
                    promoterHoldingPreIssue={!isCompleteShareholding(shareholdingRows) && financialData?.promoterHoldingPreIssue ? Number(financialData.promoterHoldingPreIssue) : null}
                    promoterHoldingPostIssue={!isCompleteShareholding(shareholdingRows) && financialData?.promoterHoldingPostIssue ? Number(financialData.promoterHoldingPostIssue) : null}
                    postIssueRange={isCompleteShareholding(shareholdingRows) ? null : postIssueRange}
                    {...provenHolding(holdingProvenance)}
                    postIssueExpected={ipo.status !== 'LISTED'}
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
                )}
              </div>
            )}

            {/* 15. Recently listed peers */}
            {hasPeers && (
              <section id="peers" className="scroll-mt-28">
                <PeerComparisonSection
                  peerCompanies={peerCompanies}
                  companyName={ipo.companyName}
                />
              </section>
            )}

            {!isFrozen && (
              <IndustryPeersSection
                sector={ipo.sector}
                companyName={ipo.companyName}
                peRatio={readTime.peRatio}
                listed={ipo.status === 'LISTED'}
                peers={industryPeers}
              />
            )}

            {/* 16 and 17. Registrar and lead manager beside the company contact */}
            <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
              {(leadManagers || intermediaryRows.length > 0 || registrarContact) && (
                <LeadManagerSection
                  registrarContact={registrarContact}
                  registrarName={registrarName}
                  leadManagers={leadManagers}
                  intermediaries={intermediaryRows}
                  brlmTrackRecords={brlmTrackRecordRows}
                  combinedRecord={ipoDetails?.leadManagersCombinedRecord ?? null}
                />
              )}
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
                  website: ipo.companyWebsite ?? null,
                }}
              />
            </div>

            <BlankReasonsNote reasons={blankReasons} status={ipo.status} />

            {/* 18. Questions about this IPO (a withdrawn offer has none to answer) */}
            {!isFrozen && <IpoFaq ipo={faqInput} />}

            {/* 19. More on this page: risk factors, listing facts, documents, guides; all collapsed */}
            <MoreOnThisPage
              isSme={ipo.segment === 'SME'}
              risks={riskFactorRows.length > 0 ? (
                <CompanyOverview
                  companyDescription=""
                  riskFactors={[]}
                  riskFactorItems={riskFactorRows.map((r) => ({ seq: r.seq, heading: r.heading, body: r.body }))}
                />
              ) : null}
              reference={(
                <>
                  <InfoSection ipo={{ ...ipo, listingDate: listingDateShown }} ipoDetails={ipoDetails || null} blank={blank} category={applicationCategory} />
                  {hasDocuments && (
                    <section id="documents" className="scroll-mt-28">
                      <div className="ds-card">
                        <h3 className="ds-card-title">Documents</h3>
                        <DocumentList documents={documents} />
                      </div>
                    </section>
                  )}
                </>
              )}
            />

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
            links={sectionNavItems}
            applyIpoId={ipo.status === 'OPEN' || ipo.status === 'UPCOMING' ? ipo.id : undefined}
            closeDate={ipo.closeDate}
            upiCutoffTime={ipoDetails?.upiCutoffTime ?? null}
          />
          </div>
        </div>
      </div>
    </>
  );
}
