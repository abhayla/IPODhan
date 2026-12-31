/**
 * GET /api/ipos/listings API Route
 *
 * Provides IPO listings with comprehensive performance data including
 * subscription and listing performance metrics.
 *
 * @route GET /api/ipos/listings
 *
 * @queryparam {string} [category] - Filter by category (MAINBOARD, SME, RIGHTS, NCD)
 * @queryparam {string} [year] - Filter by listing year
 * @queryparam {number} [page=1] - Page number
 * @queryparam {number} [limit=50] - Results per page
 * @queryparam {string} [sortBy=listingDate] - Sort field
 * @queryparam {string} [sortOrder=desc] - Sort direction
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db/index';
import { ipos, listingPerformance, subscriptions, fieldSources } from '@/lib/db';
import { eq, and, gte, lte, desc, asc, sql, inArray, notInArray } from 'drizzle-orm';
import { notApplicableColumns } from '@/lib/ipo-field-applicability';
import { publicIpoVisible } from '@/lib/repositories/public-ipo-visibility';
import { servedCurrentQuotes } from '@ipodhan/shared/utils/current-quote';
import { attachHeldCurrentPrices } from '@ipodhan/shared/services/held-current-price';
import { servedListingDay } from '@ipodhan/shared/utils/listing-day';
import { readerVisibleSubscription } from '@ipodhan/shared/utils/subscription-book';
import { servedGainSql, servedListingGainSql } from '@/lib/repositories/served-gain-sql';
import { loadListingNotConfirmedIds } from '@/lib/services/listing-not-confirmed-rows';

// Validation schemas
// Note: Category accepts both segments (MAINBOARD, SME) and offering types (FPO, RIGHTS, NCD)
// The filter logic (lines 87-94) correctly maps these to segment OR offeringType filters
const CategorySchema = z.enum(['MAINBOARD', 'SME', 'RIGHTS', 'NCD', 'FPO']);
const SortFieldSchema = z.enum(['listingDate', 'listingDayGain', 'currentGain', 'issueSize', 'companyName']);
const SortOrderSchema = z.enum(['asc', 'desc']);

const QueryParamsSchema = z.object({
  category: CategorySchema.optional(),
  year: z.string().regex(/^\d{4}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  sortBy: SortFieldSchema.default('listingDate'),
  sortOrder: SortOrderSchema.default('desc'),
});

type QueryParams = z.infer<typeof QueryParamsSchema>;

function parseQueryParams(searchParams: URLSearchParams): Record<string, unknown> {
  const params: Record<string, unknown> = {};

  const category = searchParams.get('category');
  if (category) params.category = category;

  const year = searchParams.get('year');
  if (year) params.year = year;

  const page = searchParams.get('page');
  if (page) params.page = page;

  const limit = searchParams.get('limit');
  if (limit) params.limit = limit;

  const sortBy = searchParams.get('sortBy');
  if (sortBy) params.sortBy = sortBy;

  const sortOrder = searchParams.get('sortOrder');
  if (sortOrder) params.sortOrder = sortOrder;

  return params;
}

export async function GET(request: NextRequest) {
  try {
    // Parse and validate query parameters
    const { searchParams } = new URL(request.url);
    const rawParams = parseQueryParams(searchParams);

    let validatedParams: QueryParams;
    try {
      validatedParams = QueryParamsSchema.parse(rawParams);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { error: 'Invalid query parameters', details: error.issues },
          { status: 400 }
        );
      }
      throw error;
    }

    // Build where conditions
    const whereConditions = [];

    // Filter by category - map to segment OR offeringType based on category
    if (validatedParams.category) {
      if (validatedParams.category === 'MAINBOARD' || validatedParams.category === 'SME') {
        // MAINBOARD and SME are segments - filter by segment AND offeringType=IPO
        whereConditions.push(eq(ipos.segment, validatedParams.category));
        whereConditions.push(eq(ipos.offeringType, 'IPO'));
      } else {
        // FPO, RIGHTS, NCD are offering types - filter by offeringType
        whereConditions.push(eq(ipos.offeringType, validatedParams.category));
      }
    }

    // Filter by year
    if (validatedParams.year) {
      const yearNum = parseInt(validatedParams.year);
      whereConditions.push(
        sql`EXTRACT(YEAR FROM ${ipos.listingDate}) = ${yearNum}`
      );
    }

    // Only include listed IPOs
    whereConditions.push(eq(ipos.status, 'LISTED'));
    // §9.2 item 23: a hidden row is in no reader list.
    whereConditions.push(publicIpoVisible());

    // OD-234: a list of listed IPOs does not hold one whose listing is not confirmed (rows and count alike).
    const unconfirmed = await loadListingNotConfirmedIds(db);
    if (unconfirmed.size > 0) whereConditions.push(notInArray(ipos.id, [...unconfirmed]));

    // Combine conditions
    const whereClause = whereConditions.length > 0
      ? and(...whereConditions)
      : undefined;

    // Determine sort order
    const sortOrder = validatedParams.sortOrder === 'asc' ? asc : desc;
    let orderByClause;

    switch (validatedParams.sortBy) {
      case 'listingDate':
        orderByClause = sortOrder(ipos.listingDate);
        break;
      case 'listingDayGain':
        orderByClause = sql`${servedListingGainSql()} ${sql.raw(validatedParams.sortOrder === 'asc' ? 'ASC' : 'DESC')} NULLS LAST`;
        break;
      case 'currentGain':
        // The gain a reader sees is the stored gain only while a fresh quote is served; sort on
        // that same value, so rows whose quote went stale or has no as-of are blank and sort last.
        orderByClause = sql`${servedGainSql(new Date())} ${sql.raw(validatedParams.sortOrder === 'asc' ? 'ASC' : 'DESC')} NULLS LAST`;
        break;
      case 'issueSize':
        orderByClause = sortOrder(ipos.issueSize);
        break;
      case 'companyName':
        orderByClause = sortOrder(ipos.companyName);
        break;
      default:
        orderByClause = desc(ipos.listingDate);
    }

    // Calculate pagination
    const offset = (validatedParams.page - 1) * validatedParams.limit;

    // Fetch total count
    const countResult = await db
      .select({ count: sql<number>`count(*)` })
      .from(ipos)
      .where(whereClause);

    const total = Number(countResult[0]?.count || 0);

    // Fetch IPO listings with related data
    const ipoListings = await db
      .select({
        // IPO fields
        id: ipos.id,
        companyName: ipos.companyName,
        slug: ipos.slug,
        segment: ipos.segment,
        offeringType: ipos.offeringType,
        listingExchanges: ipos.listingExchanges,
        openDate: ipos.openDate,
        closeDate: ipos.closeDate,
        listingDate: ipos.listingDate,
        // #597: the SAME substitution as ipo-repository.findListings had - the price
        // BAND cap published as the price the issue sold at, while this query already
        // joins listing_performance. Worse here than on the listings page: `issuePrice`
        // feeds the marketCap estimate below, so MARUTI INTERIOR's market cap was
        // computed with 10 (its face value) instead of 55 - overstating it ~5.5x.
        // COALESCE is for DISPLAY; checks still read the raw column (see the note in
        // ipo-repository.ts and audit-substance-plausibility.mjs).
        issuePrice: sql<number | null>`coalesce(${listingPerformance.issuePrice}, ${ipos.priceRangeMax})`,
        issueSize: ipos.issueSize,
        lotSize: ipos.lotSize,
        allotmentDate: ipos.allotmentDate,

        // Listing performance fields
        listingPrice: listingPerformance.listingPrice,
        listingOpenPrice: listingPerformance.listingOpenPrice,
        listingClosePrice: listingPerformance.listingClosePrice,
        listingGainPercent: listingPerformance.listingGainPercent,
        currentPrice: listingPerformance.currentPrice,
        currentPriceBSE: listingPerformance.currentPriceBse,
        currentPriceNSE: listingPerformance.currentPriceNse,
        currentPriceBseAsOf: listingPerformance.currentPriceBseAsOf,
        currentPriceNseAsOf: listingPerformance.currentPriceNseAsOf,
        currentGainPercent: listingPerformance.currentGainPercent,
        shareActionExDate: listingPerformance.shareActionExDate,
      })
      .from(ipos)
      .leftJoin(listingPerformance, eq(ipos.id, listingPerformance.ipoId))
      .where(whereClause)
      .orderBy(orderByClause)
      .limit(validatedParams.limit)
      .offset(offset);

    // Fetch subscription data for these IPOs
    const ipoIds = ipoListings.map((ipo) => ipo.id);

    let subscriptionData: any[] = [];

    if (ipoIds.length > 0) {
      // Fetch latest subscription data for each IPO
      subscriptionData = await db
        .select({
          ipoId: subscriptions.ipoId,
          totalSubscription: subscriptions.totalSubscription,
          qibSubscription: subscriptions.qibSubscription,
          niiSubscription: subscriptions.niiSubscription,
          retailSubscription: subscriptions.retailSubscription,
        })
        .from(subscriptions)
        .where(and(inArray(subscriptions.ipoId, ipoIds), readerVisibleSubscription()))
        .orderBy(desc(subscriptions.timestamp));
    }

    // 10.6: the exchange each listing-day price came from, as its field_sources row names it.
    const exchangeRows = ipoIds.length > 0
      ? await db
          .select({ ipoId: fieldSources.ipoId, fieldName: fieldSources.fieldName, source: fieldSources.source })
          .from(fieldSources)
          .where(and(
            inArray(fieldSources.ipoId, ipoIds),
            eq(fieldSources.tableName, 'listing_performance'),
            inArray(fieldSources.fieldName, ['listingPrice', 'listingClosePrice']),
            inArray(fieldSources.source, ['NSE', 'BSE'])
          ))
      : [];
    const exchangeOf = new Map(exchangeRows.map((r) => [`${r.ipoId}|${r.fieldName}`, r.source]));

    // Create maps for quick lookup
    const subscriptionMap = new Map();
    subscriptionData.forEach((sub) => {
      if (!subscriptionMap.has(sub.ipoId)) {
        subscriptionMap.set(sub.ipoId, sub);
      }
    });


    // Combine data
    // §9.2 item 18 / §1.11: a field the row's (possibly corrected) type makes not applicable is
    // null in the list, as on the detail page. `issuePrice` displays the price band's cap as its
    // fallback, so it is hidden with `ipos.price_range_max`.
    const now = new Date();
    const data = (await attachHeldCurrentPrices(db, ipoListings, (r) => r.id)).map((raw) => {
      const subscription = subscriptionMap.get(raw.id);
      const naIpos = new Set(notApplicableColumns(raw, 'ipos'));
      const naListing = new Set(notApplicableColumns(raw, 'listing_performance'));
      const ipo = {
        ...servedListingDay(raw),
        openDate: naIpos.has('openDate') ? null : raw.openDate,
        closeDate: naIpos.has('closeDate') ? null : raw.closeDate,
        listingDate: naIpos.has('listingDate') ? null : raw.listingDate,
        issuePrice: naIpos.has('priceRangeMax') ? null : raw.issuePrice,
        issueSize: naIpos.has('issueSize') ? null : raw.issueSize,
        lotSize: naIpos.has('lotSize') ? null : raw.lotSize,
        allotmentDate: naIpos.has('allotmentDate') ? null : raw.allotmentDate,
        listingPrice: naListing.has('listingPrice') ? null : servedListingDay(raw).listingPrice,
        currentPriceBSE: naListing.has('currentPriceBse') ? null : raw.currentPriceBSE,
        currentPriceNSE: naListing.has('currentPriceNse') ? null : raw.currentPriceNSE,
      };

      const quotes = servedCurrentQuotes(
        {
          currentPriceBse: ipo.currentPriceBSE,
          currentPriceNse: ipo.currentPriceNSE,
          currentPriceBseAsOf: ipo.currentPriceBseAsOf,
          currentPriceNseAsOf: ipo.currentPriceNseAsOf,
          currentGainPercent: raw.currentGainPercent,
          shareActionExDate: raw.shareActionExDate,
          heldPrice: raw.heldPrice,
        },
        now,
      );

      return {
        id: ipo.id,
        companyName: ipo.companyName,
        slug: ipo.slug,
        segment: ipo.segment,
        offeringType: ipo.offeringType,
        openDate: ipo.openDate,
        closeDate: ipo.closeDate,
        listingDate: ipo.listingDate,
        issuePrice: ipo.issuePrice ? Number(ipo.issuePrice) : null,
        issueSize: ipo.issueSize ? Number(ipo.issueSize) : null,
        lotSize: ipo.lotSize,
        allotmentDate: ipo.allotmentDate,

        // Subscription data
        subscriptionOverall: subscription?.totalSubscription ? Number(subscription.totalSubscription) : null,
        subscriptionQIB: subscription?.qibSubscription ? Number(subscription.qibSubscription) : null,
        subscriptionNII: subscription?.niiSubscription ? Number(subscription.niiSubscription) : null,
        subscriptionRetail: subscription?.retailSubscription ? Number(subscription.retailSubscription) : null,

        // Listing performance
        // Listing price = the opening price on listing day; the close is shown beside it.
        listingPrice: ipo.listingPrice ? Number(ipo.listingPrice) : null,
        listingDayClosePrice: ipo.listingClosePrice ? Number(ipo.listingClosePrice) : null,
        listingPriceExchange: ipo.listingPrice ? (exchangeOf.get(`${ipo.id}|listingPrice`) ?? null) : null,
        listingCloseExchange: ipo.listingClosePrice ? (exchangeOf.get(`${ipo.id}|listingClosePrice`) ?? null) : null,
        listingDayGainPercent: ipo.listingGainPercent ? Number(ipo.listingGainPercent) : null,
        // OD-246: a quote is served only with a fresh exchange as-of, which is served with it.
        currentPriceBSE: quotes.priceBse,
        currentPriceNSE: quotes.priceNse,
        currentPriceAsOf: quotes.asOf,
        currentPriceBSEAsOf: quotes.priceBseAsOf,
        currentPriceNSEAsOf: quotes.priceNseAsOf,
        currentGainPercent: quotes.gainPercent,
        // Blank until market cap is computed from shares after issue: issue size x price is not market cap.
        marketCap: null,
      };
    });

    // Calculate stats
    const gains = data.flatMap((ipo) => (ipo.listingDayGainPercent === null ? [] : [ipo.listingDayGainPercent]));
    const avgListingGain = gains.length > 0 ? gains.reduce((sum, g) => sum + g, 0) / gains.length : null;

    const totalGainers = data.filter((ipo) => (ipo.listingDayGainPercent || 0) > 0).length;
    const totalLosers = data.filter((ipo) => (ipo.listingDayGainPercent || 0) < 0).length;

    const response = {
      data,
      pagination: {
        page: validatedParams.page,
        limit: validatedParams.limit,
        total,
        hasMore: offset + data.length < total,
      },
      stats: {
        totalIPOs: total,
        avgListingGain,
        totalGainers,
        totalLosers,
      },
    };

    return NextResponse.json(response, {
      status: 200,
      headers: {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
      },
    });
  } catch (error) {
    console.error('Error fetching IPO listings:', error);
    return NextResponse.json(
      { error: 'Failed to fetch IPO listings' },
      { status: 500 }
    );
  }
}
