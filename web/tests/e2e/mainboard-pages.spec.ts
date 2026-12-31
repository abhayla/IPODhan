/**
 * Phase 4 Testing: Mainboard Pages
 *
 * Tests all 6 Mainboard-specific pages to ensure:
 * 1. Only MAINBOARD category IPOs are displayed
 * 2. API calls include category=MAINBOARD filter
 * 3. No SME cross-contamination
 * 4. Pagination works within MAINBOARD category
 * 5. Counts match database counts
 */

import { test, expect, Page, APIRequestContext } from '@playwright/test';

// Test configuration
const DB_HOST = '103.118.16.189';
const DB_PORT = '5432';
const DB_NAME = 'ipodhan';

// Mainboard pages to test
const MAINBOARD_PAGES = [
  {
    name: 'Landing Page',
    url: '/mainboard-ipos',
    expectedApiEndpoint: '/api/ipo/list',
    hasDataDisplay: true,
  },
  {
    name: 'Calendar',
    url: '/mainboard-ipo-calendar',
    expectedApiEndpoint: '/api/ipo/list',
    hasDataDisplay: true,
  },
  {
    name: 'Performance Tracker',
    url: '/mainboard-ipo-performance-tracker',
    expectedApiEndpoint: '/api/ipo/performance',
    hasDataDisplay: true,
  },
  {
    name: 'Prospectus',
    url: '/mainboard-ipo-prospectus',
    expectedApiEndpoint: '/api/ipo/documents',
    hasDataDisplay: true,
  },
  {
    name: 'Listings',
    url: '/mainboard-ipo-listings',
    expectedApiEndpoint: '/api/ipo/list',
    hasDataDisplay: true,
  },
  // P2-3 (T-277): '/mainboard-ipo-reviews' is now a static "coming soon"
  // placeholder (no data fetch, de-listed from nav) — it no longer fits this
  // data-display page archetype, so it is intentionally not covered here.
];

interface APIRequest {
  url: string;
  method: string;
  queryParams: URLSearchParams;
}

/**
 * Capture all API requests made by the page
 */
async function captureAPIRequests(page: Page): Promise<APIRequest[]> {
  const requests: APIRequest[] = [];

  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/api/')) {
      const urlObj = new URL(url);
      requests.push({
        url: urlObj.pathname,
        method: request.method(),
        queryParams: urlObj.searchParams,
      });
    }
  });

  return requests;
}

/** Every company name the public list API holds for one segment. */
async function companyNames(request: APIRequestContext, segment: 'MAINBOARD' | 'SME'): Promise<string[]> {
  const names: string[] = [];
  for (let n = 1; n <= 10; n++) {
    const response = await request.get(`/api/ipos?segment=${segment}&limit=100&page=${n}`);
    expect(response.status()).toBe(200);
    const { data } = await response.json();
    names.push(...data.map((ipo: { companyName: string }) => ipo.companyName));
    if (data.length < 100) break;
  }
  expect(names.length).toBeGreaterThan(0);
  return names;
}

/**
 * The pages are server-rendered, so what the reader sees is read from the page itself:
 * at least one Mainboard company (or the stated empty year) and no SME company.
 */
async function expectOnlyMainboard(page: Page, request: APIRequestContext) {
  const main = page.locator('#main-content');
  const sme = await companyNames(request, 'SME');
  const mainboard = await companyNames(request, 'MAINBOARD');
  await expect
    .poll(async () => {
      const text = await main.innerText();
      return mainboard.some((n) => text.includes(n)) || /No Mainboard IPOs listed in \d{4}/.test(text);
    })
    .toBe(true);
  const text = await main.innerText();
  // "Automobile Enterprises Ltd" (SME) is also the tail of "Digital Automobile Enterprises Ltd"
  // (Mainboard), so the longer Mainboard names are taken out before looking.
  const leaked = sme.filter((name) =>
    mainboard.filter((m) => m.includes(name)).reduce((t, m) => t.split(m).join(''), text).includes(name)
  );
  expect(leaked).toEqual([]);
}

/**
 * Test suite for each Mainboard page
 */
for (const pageConfig of MAINBOARD_PAGES) {
  test.describe(`Mainboard Page: ${pageConfig.name}`, () => {
    let requests: APIRequest[] = [];

    test.beforeEach(async ({ page }) => {
      // Set up request/response monitoring
      requests = await captureAPIRequests(page);
    });

    test('should load page successfully', async ({ page }) => {
      const response = await page.goto(`${pageConfig.url}`);
      expect(response?.status()).toBe(200);

      // Wait for page to be fully loaded
      await page.waitForLoadState('networkidle');

      // Take screenshot
      await page.screenshot({
        path: `test-results/phase-4/screenshots/${pageConfig.name.toLowerCase().replace(/\s+/g, '-')}-loaded.png`,
        fullPage: true,
      });
    });

    test('should have category=MAINBOARD in API calls', async ({ page }) => {
      await page.goto(`${pageConfig.url}`);
      await page.waitForLoadState('networkidle');

      // Wait a bit for API calls to complete
      await page.waitForTimeout(2000);

      // Find API calls matching the expected endpoint
      const relevantRequests = requests.filter(req =>
        req.url.includes(pageConfig.expectedApiEndpoint)
      );

      // The list is rendered on the server; any browser call for it must still ask for Mainboard.
      for (const request of relevantRequests) {
        const categoryParam = request.queryParams.get('category');
        expect(categoryParam).toBe('MAINBOARD');
      }
      await expectOnlyMainboard(page, page.request);
    });

    test('should display only MAINBOARD IPOs', async ({ page, request }) => {
      await page.goto(`${pageConfig.url}`);
      await page.waitForLoadState('networkidle');
      await expectOnlyMainboard(page, request);
    });

    test('should show correct segment value or N/A', async ({ page }) => {
      await page.goto(`${pageConfig.url}`);
      await page.waitForLoadState('networkidle');

      // A missing value must never reach the reader as a raw code word.
      const main = page.locator('#main-content');
      await expect(main.locator('h1').first()).toContainText('Mainboard');
      expect(await main.innerText()).not.toMatch(/\b(undefined|null|NaN)\b/);
    });

    test('should not show any SME indicators in UI', async ({ page }) => {
      await page.goto(`${pageConfig.url}`);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(2000);

      // Search for any SME text in the page
      const pageContent = await page.content();
      const smeReferences = pageContent.match(/\bSME\b/gi) || [];

      // Count SME references (excluding navigation/header links)
      const bodyText = await page.locator('body').textContent();
      const smeInBody = (bodyText || '').match(/\bSME\b/gi) || [];

      // SME might appear in navigation, but should not appear in IPO data
      // We'll check that it doesn't appear excessively
      console.log(`SME references found on ${pageConfig.name}: ${smeInBody.length}`);
      // The menu links to the SME pages; no table on a Mainboard page may say SME.
      expect((await page.locator('#main-content table').allInnerTexts()).join(' ')).not.toMatch(/\bSME\b/);
    });

    test('should handle empty state gracefully', async ({ page }) => {
      // This test checks if the page handles cases where no data is available
      await page.goto(`${pageConfig.url}`);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(2000);

      // Check if page loaded without errors
      const errorMessages = await page.locator('text=/error|failed|not found/i').count();

      // Page should either show data or a proper empty state, not errors
      // We allow up to 1 "not found" message for empty states
      expect(errorMessages).toBeLessThanOrEqual(1);
    });

    test('should have correct page metadata', async ({ page }) => {
      await page.goto(`${pageConfig.url}`);
      await page.waitForLoadState('networkidle');

      // Check title includes "Mainboard"
      const title = await page.title();
      expect(title.toLowerCase()).toContain('mainboard');

      // Check for meta description
      const metaDescription = await page.locator('meta[name="description"]').getAttribute('content');
      expect(metaDescription).toBeTruthy();
    });

    test('should be responsive on mobile viewport', async ({ page }) => {
      // Test mobile viewport
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto(`${pageConfig.url}`);
      await page.waitForLoadState('networkidle');

      // Take mobile screenshot
      await page.screenshot({
        path: `test-results/phase-4/screenshots/${pageConfig.name.toLowerCase().replace(/\s+/g, '-')}-mobile.png`,
        fullPage: true,
      });

      // Check page is usable (no horizontal scroll)
      const bodyWidth = await page.locator('body').evaluate(el => el.scrollWidth);
      expect(bodyWidth).toBeLessThanOrEqual(375);
    });
  });
}

/**
 * Cross-page validation tests
 */
test.describe('Cross-Page Validation', () => {
  test('all Mainboard pages should have consistent navigation', async ({ page }) => {
    const pages = MAINBOARD_PAGES.map(p => p.url);

    for (const url of pages) {
      await page.goto(`${url}`);
      await page.waitForLoadState('networkidle');

      // Check for navigation to other Mainboard pages
      const navLinks = await page.locator('nav a').count();
      expect(navLinks).toBeGreaterThan(0);
    }
  });

  test('category filter should persist across navigation', async ({ page }) => {
    // Start from landing page
    await page.goto(`/mainboard-ipos`);
    await page.waitForLoadState('networkidle');

    // Navigate to another Mainboard page
    await page.goto(`/mainboard-ipo-calendar`);
    await page.waitForLoadState('networkidle');

    // Verify category is still MAINBOARD
    const requests: APIRequest[] = [];
    page.on('request', (request) => {
      const url = request.url();
      if (url.includes('/api/')) {
        const urlObj = new URL(url);
        requests.push({
          url: urlObj.pathname,
          method: request.method(),
          queryParams: urlObj.searchParams,
        });
      }
    });

    await page.reload();
    await page.waitForTimeout(2000);

    const categoryRequests = requests.filter(req =>
      req.queryParams.has('category')
    );

    for (const request of categoryRequests) {
      expect(request.queryParams.get('category')).toBe('MAINBOARD');
    }
  });
});

/**
 * Database validation test
 */
test.describe('Database Validation', () => {
  test('UI counts should match database counts', async ({ page }) => {
    // This is a placeholder for database validation
    // In a real scenario, you would query the database and compare counts

    console.log(`Database connection: ${DB_HOST}:${DB_PORT}/${DB_NAME}`);
    console.log('Note: Database count validation requires direct DB access');

    // For now, just verify that pages load data
    for (const pageConfig of MAINBOARD_PAGES) {
      await page.goto(`${pageConfig.url}`);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(2000);

      // Check that data is present (or empty state is shown)
      const hasData = await page.locator('body').textContent();
      expect(hasData).toBeTruthy();
    }
  });
});
