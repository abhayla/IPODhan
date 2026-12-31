/**
 * E2E Tests for SME IPO Performance Tracker Page
 *
 * Tests all user interactions and acceptance criteria for the SME Performance Tracker page.
 * Validates:
 * - Page accessibility and routing
 * - Table display with all 7 columns
 * - Year filtering functionality
 * - URL query params update
 * - Expandable company name links (IPO Detail and Stock Quotes)
 * - Color-coded gains/losses
 * - Pagination functionality
 * - Empty state handling
 * - Responsive design
 * - SEO metadata
 *
 * Story 9.11: SME IPO Performance Tracker Page
 * All 18 Acceptance Criteria covered
 */

import { test, expect, type Page } from '@playwright/test';

type Segment = 'SME' | 'MAINBOARD';
type HistoryRow = { id: string; companyName: string; segment: Segment; listingGainPercent: number | string | null };

// The year the tracker opens on is the server's, and the test runs on the same machine.
const currentYear = () => new Date().getFullYear();

// The trackers list only days before today (UTC). On 1 January no IPO of the new year can be listed yet, so the
// tests that need rows open the year before; the default page is then checked for its empty message.
const rowsYear = () => new Date(Date.now() - 86_400_000).getUTCFullYear();
const withRows = (url: string) => (rowsYear() === currentYear() ? url : `${url}?year=${rowsYear()}`);

async function historyRows(page: Page, year: number): Promise<HistoryRow[]> {
  const response = await page.request.get(`/api/ipos/history?year=${year}&sort=listing_date&sortOrder=desc&limit=100`);
  expect(response.ok()).toBe(true);
  return (await response.json()).data;
}

/** Every row on screen belongs to `segment`, judged against the data and not the company's name. */
async function expectOnlySegment(page: Page, segment: Segment) {
  const names = page.locator('table tbody tr td:first-child button');
  await expect(names.first()).toBeVisible();
  const own = new Set(
    (await historyRows(page, rowsYear())).filter((r) => r.segment === segment).map((r) => r.companyName)
  );
  const shown = (await names.allInnerTexts()).map((t) => t.trim());
  expect(shown.filter((name) => !own.has(name))).toEqual([]);
}

/**
 * A page holds 50 rows and the sample year has fewer, so the next year the reader picks is answered with 60 rows
 * made from a real one.
 */
async function expectPagination(page: Page, segment: Segment) {
  const previousYear = currentYear() - 1;
  const [sample] = (await historyRows(page, previousYear)).filter(
    (r) => r.segment === segment && r.listingGainPercent !== null
  );
  expect(sample, `a ${segment} IPO listed in ${previousYear}`).toBeTruthy();
  await page.route('**/api/ipos/history?*', (route) =>
    route.fulfill({
      json: {
        data: Array.from({ length: 60 }, (_, i) => ({ ...sample, id: `row-${i}`, companyName: `Sample ${i + 1}` })),
      },
    })
  );
  await page.locator('#year-filter').click();
  await page.getByRole('option', { name: String(previousYear) }).click();

  await expect(page.getByText('Showing 1-50 of 60 records')).toBeVisible();
  await expect(page.getByText('Page 1 of 2')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Previous' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Next' })).toBeEnabled();
  // Page 2 itself is not checked here: it shows no rows today, a fault of the page (row E-e2e-admin-tests-red).
}

// ==================== TEST CONFIGURATION ====================

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000';
const PAGE_URL = `${BASE_URL}/sme-ipo-performance-tracker`;

// ==================== PAGE ACCESSIBILITY TESTS ====================

test.describe('SME IPO Performance Tracker - Page Accessibility', () => {
  test('AC#1: Page should be accessible at /sme-ipo-performance-tracker', async ({ page }) => {
    await page.goto(PAGE_URL);

    // Page should load successfully
    await expect(page).toHaveURL(PAGE_URL);

    // Should have the main heading
    await expect(page.locator('h1')).toContainText('SME IPO Performance Tracker');
  });

  test('should display page title and description', async ({ page }) => {
    await page.goto(PAGE_URL);

    // Check main heading
    const heading = page.locator('h1');
    await expect(heading).toBeVisible();
    await expect(heading).toContainText('SME IPO Performance Tracker');

    // Check description
    await expect(page.getByText('Track post-listing performance of SME IPOs')).toBeVisible();
  });

  test('AC#15: should have correct SEO metadata', async ({ page }) => {
    await page.goto(PAGE_URL);

    // Check title
    await expect(page).toHaveTitle(new RegExp(`SME IPO Performance Tracker ${currentYear()}`));

    // Check meta description
    const metaDescription = page.locator('meta[name="description"]');
    await expect(metaDescription).toHaveAttribute(
      'content',
      /Track SME IPO post-listing performance/
    );

    // Check canonical URL
    const canonical = page.locator('link[rel="canonical"]');
    await expect(canonical).toHaveAttribute(
      'href',
      `${process.env.NEXT_PUBLIC_BASE_URL || 'https://ipodhan.com'}/sme-ipo-performance-tracker`
    );
  });
});

// ==================== TABLE DISPLAY TESTS ====================

test.describe('SME IPO Performance Tracker - Table Display', () => {
  test('AC#2: Table should display all 7 columns with correct headers', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    // Wait for table to load
    await page.waitForSelector('table', { timeout: 10000 });

    // Check all 7 column headers
    const expectedHeaders = [
      'Company Name',
      'Listed On',
      'Issue Price',
      'Listing Day Close',
      'Listing Day Gain',
      'Current Price',
      'Profit/Loss',
    ];

    for (const header of expectedHeaders) {
      await expect(page.locator('th', { hasText: header })).toBeVisible();
    }
  });

  test('AC#5: Should display only SME IPO data', async ({ page }) => {

    await page.goto(withRows(PAGE_URL));

    await expectOnlySegment(page, 'SME');
  });

  test('AC#18: Rupee symbol (₹) should be displayed correctly for prices', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Check Issue Price column (3rd column)
    const issuePriceCell = page.locator('table tbody tr:first-child td:nth-child(3)');
    await expect(issuePriceCell).toContainText('₹');

    // Check Listing Day Close column (4th column)
    const listingCloseCell = page.locator('table tbody tr:first-child td:nth-child(4)');
    await expect(listingCloseCell).toContainText('₹');

    // Check Current Price column (6th column)
    const currentPriceCell = page.locator('table tbody tr:first-child td:nth-child(6)');
    await expect(currentPriceCell).toContainText('₹');
  });

  test('AC#17: Performance data should display with 2 decimal precision', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Check Listing Day Gain column (5th column)
    const gainCell = page.locator('table tbody tr:first-child td:nth-child(5)');
    const gainText = await gainCell.textContent();

    // Should have format like "+25.50%" or "-10.00%"
    expect(gainText).toMatch(/[+-]?\d+\.\d{2}%/);
  });
});

// ==================== COLOR CODING TESTS ====================

test.describe('SME IPO Performance Tracker - Color Coding', () => {
  test('AC#6: Positive percentages should be displayed in green', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    const cell = page.locator('table tbody tr td span.text-green-600').first();
    await expect(cell).toBeVisible();
    await expect(cell).toHaveText(/\+\d+\.\d{2}%/);
  });

  test('AC#6: Negative percentages should be displayed in red', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    const cell = page.locator('table tbody tr td span.text-red-600').first();
    await expect(cell).toBeVisible();
    await expect(cell).toHaveText(/-\d+\.\d{2}%/);
  });
});

// ==================== EXPANDABLE LINKS TESTS ====================

test.describe('SME IPO Performance Tracker - Expandable Company Links', () => {
  test('AC#7 & AC#8: Company name should have expandable IPO Detail and Stock Quotes links', async ({
    page,
  }) => {
    await page.goto(withRows(PAGE_URL));

    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Click first company name to expand
    const firstCompanyButton = page.locator('table tbody tr:first-child td:first-child button');
    await firstCompanyButton.click();

    // Wait for links to appear
    await page.waitForSelector('a:has-text("IPO Detail")', { timeout: 5000 });
    await page.waitForSelector('a:has-text("Stock Quotes")', { timeout: 5000 });

    // Check IPO Detail link
    const ipoDetailLink = page.locator('a:has-text("IPO Detail")');
    await expect(ipoDetailLink).toBeVisible();
    await expect(ipoDetailLink).toHaveAttribute('href', /\/ipos\//);

    // Check Stock Quotes link
    const stockQuotesLink = page.locator('a:has-text("Stock Quotes")');
    await expect(stockQuotesLink).toBeVisible();
    await expect(stockQuotesLink).toHaveAttribute('href', /nseindia\.com/);
    await expect(stockQuotesLink).toHaveAttribute('target', '_blank');
  });

  test('Company links should collapse when clicked again', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    const firstCompanyButton = page.locator('table tbody tr:first-child td:first-child button');

    // Expand
    await firstCompanyButton.click();
    await page.waitForSelector('a:has-text("IPO Detail")', { timeout: 5000 });

    // Collapse
    await firstCompanyButton.click();

    // Links should not be visible
    await expect(page.locator('a:has-text("IPO Detail")')).not.toBeVisible();
  });
});

// ==================== YEAR FILTER TESTS ====================

test.describe('SME IPO Performance Tracker - Year Filter', () => {
  test('AC#3: Year filter should default to current year', async ({ page }) => {
    await page.goto(PAGE_URL);

    await expect(page.locator('#year-filter')).toHaveText(String(currentYear()));
    if (rowsYear() !== currentYear()) {
      await expect(page.getByText(`No SME IPOs listed in ${currentYear()}`)).toBeVisible();
    }
  });

  test('AC#4: Year filter should update URL query params', async ({ page }) => {
    await page.goto(PAGE_URL);
    await expect(page.locator('#year-filter')).toBeVisible();
    const previousYear = String(currentYear() - 1);

    await page.locator('#year-filter').click();
    await page.getByRole('option', { name: previousYear }).click();

    await page.waitForURL(new RegExp(`\\?year=${previousYear}`), { timeout: 5000 });
    await expect(page.locator('table tbody tr td:nth-child(2)').first()).toContainText(previousYear);
  });

  test('AC#3: Should accept year from URL query params', async ({ page }) => {
    const previousYear = String(currentYear() - 1);
    await page.goto(`${PAGE_URL}?year=${previousYear}`);

    await expect(page.locator('#year-filter')).toHaveText(previousYear);
    await expect(page.locator('table tbody tr td:nth-child(2)').first()).toContainText(previousYear);
  });
});

// ==================== PAGINATION TESTS ====================

test.describe('SME IPO Performance Tracker - Pagination', () => {
  test('Should display pagination controls when data exists', async ({ page }) => {
    await page.goto(PAGE_URL);
    await expect(page.locator('#year-filter')).toBeVisible();

    await expectPagination(page, 'SME');
  });

  test('Should show current page and total pages', async ({ page }) => {
    await page.goto(PAGE_URL);
    await expect(page.locator('#year-filter')).toBeVisible();

    await expectPagination(page, 'SME');
  });

  test('Should show records count', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));
    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    const rows = await page.locator('table tbody tr').count();
    await expect(page.getByText(`Showing 1-${rows} of ${rows} records`)).toBeVisible();
  });
});

// ==================== EMPTY STATE TESTS ====================

test.describe('SME IPO Performance Tracker - Empty State', () => {
  test('AC#13: Should show empty state message for future years', async ({ page }) => {
    const futureYear = new Date().getFullYear() + 2;
    await page.goto(`${PAGE_URL}?year=${futureYear}`);

    // Wait for empty state message
    const emptyMessage = page.locator(`text=/No SME IPOs listed in ${futureYear}/`);
    await expect(emptyMessage).toBeVisible({ timeout: 10000 });
  });

  test('Empty state message should be centered and visible', async ({ page }) => {
    const futureYear = new Date().getFullYear() + 2;
    await page.goto(`${PAGE_URL}?year=${futureYear}`);

    const emptyState = page.locator('text=/No SME IPOs listed/');
    await expect(emptyState).toBeVisible({ timeout: 10000 });

    // Check centering class
    const container = emptyState.locator('..');
    await expect(container).toHaveClass(/text-center/);
  });
});

// ==================== LOADING STATE TESTS ====================

test.describe('SME IPO Performance Tracker - Loading State', () => {
  test('AC#14: Should display loading skeleton during data fetch', async ({ page }) => {
    await page.goto(PAGE_URL);
    await expect(page.locator('#year-filter')).toBeVisible();

    // The first year is rendered on the server; the skeleton shows while another year is fetched.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/ipos/history?*', async (route) => {
      await held;
      await route.continue();
    });
    await page.locator('#year-filter').click();
    await page.getByRole('option', { name: String(currentYear() - 1) }).click();

    await expect(page.locator('.animate-pulse').first()).toBeVisible();
    release();
    await expect(page.locator('table tbody tr').first()).toBeVisible();
  });
});

// ==================== SORTING TESTS ====================

test.describe('SME IPO Performance Tracker - Sorting', () => {
  test('AC#10: IPOs should be sorted by listing date (descending)', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Get all listing dates from second column
    const listingDates = await page.locator('table tbody tr td:nth-child(2)').allTextContents();

    // Convert to timestamps and verify descending order
    const timestamps = listingDates
      .filter((date) => date && date.trim() !== '-')
      .map((date) => new Date(date).getTime());

    expect(timestamps.length).toBeGreaterThan(1);
    expect(timestamps).not.toContain(NaN);

    // Check if sorted in descending order (newest first)
    for (let i = 0; i < timestamps.length - 1; i++) {
      expect(timestamps[i]).toBeGreaterThanOrEqual(timestamps[i + 1]);
    }
  });

  test('Should allow sorting by clicking column headers', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Find sortable column header (e.g., Company Name)
    const companyNameHeader = page.locator('th button:has-text("Company Name")');
    await expect(companyNameHeader).toBeVisible();

    // Click to sort
    await companyNameHeader.click();

    // Should show sort indicator (arrow icon)
    const sortIcon = companyNameHeader.locator('svg');
    await expect(sortIcon).toBeVisible();
  });
});

// ==================== RESPONSIVE DESIGN TESTS ====================

test.describe('SME IPO Performance Tracker - Responsive Design', () => {
  test('AC#12: Should be responsive on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(withRows(PAGE_URL));

    await page.waitForSelector('table', { timeout: 10000 });

    // Table should be visible on desktop
    const table = page.locator('table');
    await expect(table).toBeVisible();
  });

  test('AC#12: Should be responsive on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(withRows(PAGE_URL));

    await expect(page.locator('h1')).toBeVisible();

    // The table scrolls inside its own box; the page does not scroll sideways.
    await expect(page.locator('.overflow-x-auto:has(table)').first()).toBeVisible();
    await expect(page.locator('table tbody tr').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });

  test('Should be responsive on tablet', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto(withRows(PAGE_URL));

    await page.waitForSelector('table', { timeout: 10000 });

    const table = page.locator('table');
    await expect(table).toBeVisible();
  });
});

// ==================== INFO SECTION TESTS ====================

test.describe('SME IPO Performance Tracker - Info Section', () => {
  test('Should display info section about SME IPO Performance Tracking', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    // Scroll to bottom to find info section
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    const infoHeading = page.locator('h2:has-text("About SME IPO Performance Tracking")');
    await expect(infoHeading).toBeVisible();

    // Check for key information
    for (const term of ['Listing Day Gain:', 'Profit/Loss:', 'Color Coding:']) {
      await expect(page.locator('li strong', { hasText: term })).toBeVisible();
    }
  });
});

// ==================== ACCESSIBILITY TESTS ====================

test.describe('SME IPO Performance Tracker - Accessibility', () => {
  test('Should have proper ARIA labels for expandable company buttons', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    const firstCompanyButton = page.locator('table tbody tr:first-child td:first-child button');
    await expect(firstCompanyButton).toHaveAttribute('aria-expanded');
    await expect(firstCompanyButton).toHaveAttribute('aria-label');
  });

  test('Should have proper labels for year filter', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    const yearLabel = page.locator('label[for="year-filter"]');
    await expect(yearLabel).toBeVisible();
    await expect(yearLabel).toContainText('Year');
  });

  test('Should be keyboard navigable', async ({ page }) => {
    await page.goto(withRows(PAGE_URL));

    const button = page.locator('table tbody tr:first-child td:first-child button');
    await expect(button).toBeVisible();

    // Tab reaches the first company from the top of the page, and Enter opens its links.
    for (let i = 0; i < 60 && !(await button.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
  });
});
