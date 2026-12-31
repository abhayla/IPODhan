import { parseNSESubscriptionTableRows } from './nse-subscription-parser.js';
import type { Browser } from 'puppeteer';
import { launchBrowser, createPage, closeBrowser, navigateToUrl, waitForSelector } from '../utils/browser.js';
import { assertNseUrl } from './nse-host-guard.js';
import logger from '../utils/logger.js';
import { config } from '../config.js';
import type { ScrapedIPO, ScrapedSubscription } from '../utils/validators.js';
import { scrapeNSEAPI, testNSEAPIConnection } from './nse-api-client.js';
import { notifyOwner } from '../services/owner-notify.js';
import { readNSEPageTables, type NSEPageTable } from './nse-page-rows.js';

const NSE_URL = config.scraper.nseUrl;

export interface NSEScrapeResult {
  ipos: ScrapedIPO[];
  subscriptions: ScrapedSubscription[];
  source?: 'api' | 'browser' | 'fallback';
  /** Why this cycle's list read failed. Rows that did arrive are still written. */
  readFailures?: string[];
}

/**
 * Scrape IPO data from NSE using browser automation (fallback method)
 * This is used when the API approach fails
 * @returns Promise<NSEScrapeResult> - Scraped IPO and subscription data
 */
async function scrapeNSEWithBrowser(): Promise<NSEScrapeResult> {
  const startTime = Date.now();
  let browser: Browser | null = null;

  try {
    logger.info({ url: NSE_URL }, 'Starting NSE scraper');

    browser = await launchBrowser();
    const page = await createPage(browser);

    // Set NSE-required headers
    await page.setExtraHTTPHeaders({
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.5',
    });

    await navigateToUrl(page, NSE_URL);
    assertLandedOnNse(page);

    // Wait for the page to load completely
    await new Promise(resolve => setTimeout(resolve, 3000));

    // Wait for IPO table/content to load
    try {
      await waitForSelector(page, '[data-tabid], .tab-content, table', 15000);
      logger.info('NSE page content loaded');
    } catch (error) {
      logger.warn('Tab content not found within timeout, attempting to scrape anyway');
    }

    // Task 8: Tab Navigation Implementation (AC5)
    // NSE All Upcoming Issues page has 3 tabs: CURRENT, PAST, UPCOMING
    const tables: NSEPageTable[] = [];

    logger.info('Starting tab navigation for NSE IPO scraping (AC5, Task 8)');

    // Iterate through all tabs (tab-1, tab-2, tab-3)
    for (let tabIndex = 1; tabIndex <= 3; tabIndex++) {
      try {
        logger.debug({ tabIndex }, `Clicking tab ${tabIndex}`);

        // Click the tab
        await page.click(`[data-tabid="tab-${tabIndex}"]`).catch(() => {
          logger.warn({ tabIndex }, `Tab ${tabIndex} not found, trying alternative selector`);
        });

        // Wait for tab content to load (2 seconds as per story requirements)
        await new Promise(resolve => setTimeout(resolve, 2000));

        // Only cell text leaves the page; see nse-page-rows.ts.
        const tabTables: NSEPageTable[] = await page.evaluate(() =>
          Array.from(document.querySelectorAll('table')).map((table) => ({
            headers: Array.from(table.querySelectorAll('th')).map((th) => th.textContent?.trim() ?? ''),
            rows: Array.from(table.querySelectorAll('tbody tr')).map((row) =>
              Array.from(row.querySelectorAll('td')).map((td) => td.textContent?.trim() ?? '')
            ),
          }))
        );

        tables.push(...tabTables);
        logger.info({ tabIndex, tablesFound: tabTables.length }, `Tab ${tabIndex} scraped successfully (AC5)`);

      } catch (error) {
        logger.error({
          tabIndex,
          error: error instanceof Error ? error.message : String(error)
        }, `Failed to scrape tab ${tabIndex}`);
      }
    }

    const { ipos: allIPOs, brokenRows, blankedCells, issueTables } = readNSEPageTables(tables);

    for (const brokenRow of brokenRows) logger.error(brokenRow);
    for (const blankedCell of blankedCells) logger.warn(blankedCell);
    if (issueTables === 0) {
      logger.warn(
        { headings: tables.map((t) => t.headers.join(' | ')) },
        'NSE page: no table with company, start date and end date headings'
      );
    }

    logger.info({ totalIPOs: allIPOs.length }, 'All tabs scraped, combining results (AC5, Task 8)');

    // Task 10: Browser Fallback Integration - Extract subscriptions for OPEN IPOs (AC5)
    const subscriptions: ScrapedSubscription[] = [];
    const openIPOs = allIPOs.filter(ipo => ipo.status === 'OPEN');

    logger.info({ openIPOCount: openIPOs.length }, 'Extracting subscription data for OPEN IPOs (AC5, Task 10)');

    for (const ipo of openIPOs) {
      if (!ipo.symbol) {
        logger.warn({ companyName: ipo.companyName }, 'IPO missing symbol, skipping subscription extraction');
        continue;
      }

      try {
        const subscription = await scrapeNSESubscriptions(browser, ipo.symbol, ipo.companyName);
        if (subscription) {
          subscriptions.push(subscription);
        }
      } catch (error) {
        logger.error({
          symbol: ipo.symbol,
          companyName: ipo.companyName,
          error: error instanceof Error ? error.message : String(error)
        }, 'Failed to extract subscription data for IPO');
      }
    }

    await closeBrowser(browser);
    browser = null;

    const duration = Date.now() - startTime;
    logger.info(
      {
        iposFound: allIPOs.length,
        subscriptionsFound: subscriptions.length,
        openIPOs: openIPOs.length,
        duration
      },
      'NSE browser scrape completed successfully (AC5, Task 10)'
    );

    return {
      ipos: allIPOs,
      subscriptions,
      source: 'browser' as const,
      ...(brokenRows.length > 0 && { readFailures: brokenRows }),
    };

  } catch (error) {
    logger.error(
      {
        error: error instanceof Error ? error.message : String(error),
        url: NSE_URL
      },
      'NSE browser scrape failed'
    );

    // Ensure browser is closed on error
    if (browser) {
      await closeBrowser(browser);
    }

    throw error;
  }
}

/** The browser follows redirects by itself; refuse to read a page outside NSE. */
function assertLandedOnNse(page: { url?: () => string }): void {
  const landed = page.url?.();
  if (landed?.startsWith('http')) assertNseUrl(landed);
}

// Track consecutive API failures for fallback trigger (Task 11, AC2, AC5)
let consecutiveAPIFailures = 0;
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * Main function to scrape NSE IPO data
 * Enhanced for Story 11.3 - automatic browser fallback after 3 API failures (AC2, AC5, AC6, AC7, Task 11, Task 13)
 * Uses API-first approach, falls back to browser automation if needed
 * @returns Promise<NSEScrapeResult> - Scraped IPO and subscription data
 */
export async function scrapeNSEIPOs(): Promise<NSEScrapeResult> {
  const startTime = Date.now();
  const apiFailures: string[] = [];

  try {
    // Task 11: Check if browser fallback should be triggered (AC2, AC5)
    if (consecutiveAPIFailures >= MAX_CONSECUTIVE_FAILURES) {
      logger.warn({
        consecutiveFailures: consecutiveAPIFailures,
        maxFailures: MAX_CONSECUTIVE_FAILURES
      }, 'API failure threshold reached, activating browser fallback (AC5, Task 11)');

      // Fall back to browser immediately
      const browserResult = await scrapeNSEWithBrowser();

      const duration = Date.now() - startTime;
      const coverage = calculateSubscriptionCoverage(browserResult);

      // Task 13: Log monitoring metrics (AC6, AC7)
      logger.info(
        {
          iposFound: browserResult.ipos.length,
          subscriptionsFound: browserResult.subscriptions.length,
          openIPOs: browserResult.ipos.filter(ipo => ipo.status === 'OPEN').length,
          coverage: `${coverage.percentage.toFixed(2)}%`,
          source: 'browser',
          duration,
          fallbackTriggered: true
        },
        'NSE scrape completed using browser fallback (AC6, AC7, Task 13)'
      );

      reportSubscriptionYield(browserResult, 'browser');
      return browserResult;
    }

    // First, test if API is accessible
    const apiAvailable = await testNSEAPIConnection();

    if (apiAvailable) {
      logger.info('NSE API is available, using API-first approach');

      try {
        // Try to scrape using the API
        const apiResult = await scrapeNSEAPI();

        if (apiResult.ipos.length > 0) {
          // Reset failure count on successful API call (Task 11, AC2, AC5)
          consecutiveAPIFailures = 0;

          const duration = Date.now() - startTime;
          const coverage = calculateSubscriptionCoverage(apiResult);

          // Task 13: Log monitoring metrics (AC6, AC7)
          logger.info(
            {
              iposFound: apiResult.ipos.length,
              subscriptionsFound: apiResult.subscriptions.length,
              openIPOs: apiResult.ipos.filter(ipo => ipo.status === 'OPEN').length,
              coverage: `${coverage.percentage.toFixed(2)}%`,
              coverageTarget: '100%',
              source: 'api',
              duration,
              consecutiveFailures: consecutiveAPIFailures
            },
            'NSE scrape completed successfully using API (AC6, AC7, Task 13)'
          );

          reportSubscriptionYield(apiResult, 'api');
          return {
            ipos: apiResult.ipos,
            subscriptions: apiResult.subscriptions,
            source: 'api',
            ...(apiResult.readFailures && { readFailures: apiResult.readFailures }),
          };
        }
        apiFailures.push(...(apiResult.readFailures ?? []));
      } catch (apiError) {
        apiFailures.push(apiError instanceof Error ? apiError.message : String(apiError));
        // Increment failure counter (Task 11, AC2, AC5)
        consecutiveAPIFailures++;

        logger.warn(
          {
            error: apiError instanceof Error ? apiError.message : String(apiError),
            consecutiveFailures: consecutiveAPIFailures,
            maxFailures: MAX_CONSECUTIVE_FAILURES,
            willTriggerFallback: consecutiveAPIFailures >= MAX_CONSECUTIVE_FAILURES
          },
          'NSE API scraping failed, falling back to browser automation (AC5, Task 11)'
        );
      }
    } else {
      // Increment failure counter if API not available
      consecutiveAPIFailures++;
      apiFailures.push('NSE API connection test failed');
      logger.warn({
        consecutiveFailures: consecutiveAPIFailures,
        maxFailures: MAX_CONSECUTIVE_FAILURES
      }, 'NSE API not available (AC2)');
    }

    // Fall back to browser automation if API fails or returns no data
    logger.info('Using browser automation for NSE scraping');
    const browserResult = await scrapeNSEWithBrowser();

    const duration = Date.now() - startTime;
    const coverage = calculateSubscriptionCoverage(browserResult);

    // Task 13: Log monitoring metrics (AC6, AC7)
    logger.info(
      {
        iposFound: browserResult.ipos.length,
        subscriptionsFound: browserResult.subscriptions.length,
        openIPOs: browserResult.ipos.filter(ipo => ipo.status === 'OPEN').length,
        coverage: `${coverage.percentage.toFixed(2)}%`,
        source: 'browser',
        duration,
        consecutiveAPIFailures
      },
      'NSE scrape completed using browser automation (AC6, AC7, Task 13)'
    );

    reportSubscriptionYield(browserResult, 'browser');
    // The browser rescuing the cycle with rows is a successful read.
    const listFailures = browserResult.ipos.length === 0 ? apiFailures : [];
    const readFailures = [...listFailures, ...(browserResult.readFailures ?? [])];
    return readFailures.length > 0 ? { ...browserResult, readFailures } : browserResult;

  } catch (error) {
    // Increment failure counter on complete failure
    consecutiveAPIFailures++;

    const duration = Date.now() - startTime;
    logger.error(
      {
        error: error instanceof Error ? error.message : String(error),
        duration,
        consecutiveFailures: consecutiveAPIFailures
      },
      'NSE scraping failed completely (both API and browser methods) (AC7)'
    );

    // Return empty result instead of throwing
    return {
      ipos: [],
      subscriptions: [],
      source: undefined,
      readFailures: [...apiFailures, error instanceof Error ? error.message : String(error)],
    };
  }
}

/**
 * Zero-yield anomaly (T-266).
 *
 * NSE reporting OPEN IPOs while the subscription parser returns nothing is
 * never normal - it means the payload shape changed under us. The pre-T-266
 * code logged exactly this state at INFO ("coverage: 0.00%") on every 30-minute
 * cycle for months and nobody saw it, while the site published BSE's partial
 * book as the whole-market figure. It must be loud.
 */
export function reportSubscriptionYield(
  result: NSEScrapeResult,
  scrapeSource: 'api' | 'browser'
): void {
  const coverage = calculateSubscriptionCoverage(result);
  if (coverage.openIPOs === 0 || coverage.withSubscriptions > 0) return;

  logger.error(
    {
      openIPOs: coverage.openIPOs,
      subscriptionsFound: 0,
      scrapeSource,
      symbols: result.ipos.filter(i => i.status === 'OPEN').map(i => i.symbol ?? i.companyName),
    },
    'ZERO-YIELD ANOMALY: NSE returned OPEN IPOs but zero subscription rows (T-266)'
  );

  notifyOwner('P1', 'IPODhan: NSE returned zero subscriptions for open IPOs', {
    body:
      `NSE reported ${coverage.openIPOs} OPEN IPO(s) via the ${scrapeSource} path and produced 0 ` +
      'subscription rows. The site will fall back to one exchange book and understate demand ' +
      '(the T-264 P1-2 failure mode).',
    type: 'scraper-zero-yield',
    dedupeKey: 'nse-subscription-zero-yield',
  });
}

/**
 * Calculate subscription coverage percentage
 * Task 13: Monitoring metrics (AC6, AC7)
 * @param result - Scrape result with IPOs and subscriptions
 * @returns Coverage statistics
 */
export function calculateSubscriptionCoverage(result: NSEScrapeResult): {
  openIPOs: number;
  withSubscriptions: number;
  percentage: number;
} {
  const openIPOs = result.ipos.filter(ipo => ipo.status === 'OPEN');
  const openIPOCount = openIPOs.length;
  // W-131: count only ATTACHABLE subscriptions - ones whose symbol matches an
  // IPO row that actually made it into `result.ipos`. Raw `result.subscriptions.length`
  // let a subscription for a symbol dropped from the final IPO list (the
  // W-130 bug) silently mask a zero-yield anomaly, or conversely count a
  // subscription that can never reach the persister as "coverage".
  const openSymbols = new Set(openIPOs.map(ipo => ipo.symbol).filter((s): s is string => !!s));
  const subscriptionsCount = result.subscriptions.filter(
    sub => sub.ipoSymbol && openSymbols.has(sub.ipoSymbol)
  ).length;

  const percentage = openIPOCount > 0 ? (subscriptionsCount / openIPOCount) * 100 : 0;

  return {
    openIPOs: openIPOCount,
    withSubscriptions: subscriptionsCount,
    percentage
  };
}

/**
 * Extract subscription data for a specific IPO from NSE detail page
 * Enhanced for Story 11.3 - browser fallback for subscription data (AC5, Task 9)
 * @param browser - Puppeteer browser instance
 * @param symbol - IPO symbol
 * @param companyName - IPO company name
 * @returns Promise<ScrapedSubscription | null>
 */
async function scrapeNSESubscriptions(
  browser: Browser,
  symbol: string,
  companyName: string
): Promise<ScrapedSubscription | null> {
  try {
    logger.debug({ symbol, companyName }, 'Scraping subscription data from NSE detail page (AC5)');

    const page = await createPage(browser);

    // Navigate to NSE IPO detail page
    const detailUrl = `https://www.nseindia.com/companies-listing/corporate-filings-ipo-detail?symbol=${symbol}`;
    await navigateToUrl(page, detailUrl);
    assertLandedOnNse(page);

    // Wait for subscription table to load
    await new Promise(resolve => setTimeout(resolve, 3000));

    // Extract the subscription table's rows; parseNSESubscriptionTableRows reads them
    const rows = await page.evaluate(() => {
      for (const table of Array.from(document.querySelectorAll('table'))) {
        const text = table.textContent || '';
        if (!['QIB', 'NII', 'Retail', 'Qualified Institutional', 'Non Institutional'].some((k) => text.includes(k))) continue;
        return Array.from(table.querySelectorAll('tbody tr')).flatMap((row) => {
          const cells = row.querySelectorAll('td');
          if (cells.length < 2) return [];
          return [{ category: cells[0]?.textContent || '', value: cells[cells.length - 1]?.textContent || '' }];
        });
      }
      return [];
    });
    const subscriptionData = parseNSESubscriptionTableRows(rows, symbol, companyName);

    await page.close();

    if (!subscriptionData) {
      logger.warn({ symbol, companyName }, 'No subscription data found on NSE detail page');
      return null;
    }

    logger.debug({
      symbol,
      qib: subscriptionData.qibSubscription,
      nii: subscriptionData.niiSubscription,
      retail: subscriptionData.retailSubscription,
      total: subscriptionData.totalSubscription
    }, 'Subscription data scraped from browser (AC5)');

    return subscriptionData;

  } catch (error) {
    logger.error({
      symbol,
      companyName,
      error: error instanceof Error ? error.message : String(error)
    }, 'Failed to scrape subscription data from NSE detail page');
    return null;
  }
}
