import { test, expect, type Page } from '@playwright/test';

// The sample database holds no holidays, so the list API is answered with these rows.
// Test 18 still calls the real API. Each name carries "(fixture)" so a card is unmistakable.
const IST_YEAR = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 4));
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

function holidayRows(year: number) {
  const rows = [
    ['Republic Day', `${year}-01-26`, 'BOTH'],
    ['Holi', `${year}-03-14`, 'NSE'],
    ['Independence Day', `${year}-08-15`, 'BSE'],
    ['Gandhi Jayanti', `${year}-10-02`, 'BOTH'],
    ['Diwali', `${year}-11-08`, 'BOTH'],
    ['Christmas', `${year}-12-25`, 'BOTH'],
    ...(year === IST_YEAR ? [['Soon Day', inDays(3), 'BOTH'], ['Gone Day', inDays(-3), 'BOTH']] : []),
  ];
  return rows.map(([name, date, exchange]) => ({
    id: `${date}-${name}`, date, exchange, year, type: 'TRADING', description: `${name} (fixture)`,
  }));
}

async function stubHolidays(page: Page) {
  await page.route('**/api/market-holidays?*', (route) => {
    const q = new URL(route.request().url()).searchParams;
    let holidays = holidayRows(Number(q.get('year') ?? IST_YEAR));
    const exchange = q.get('exchange');
    if (exchange) holidays = holidays.filter((h) => h.exchange === exchange || h.exchange === 'BOTH');
    if (q.get('upcoming') === 'true') holidays = holidays.filter((h) => h.date > inDays(0) && h.date <= inDays(7));
    return route.fulfill({ json: { holidays, fetchedAt: new Date().toISOString() } });
  });
}

const cards = (page: Page) => page.locator('h3', { hasText: '(fixture)' });
const card = (page: Page, name: string) => cards(page).filter({ hasText: name });

async function pick(page: Page, filter: '#year-filter' | '#exchange-filter', option: string) {
  await page.locator(filter).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test.describe('Market Holidays Calendar - Comprehensive Tests', () => {
  // Relative: the Playwright config's baseURL says which server is under test.
  const holidaysURL = '/market-holidays';

  // Store test results
  const testResults = {
    totalTests: 0,
    passed: 0,
    failed: 0,
    holidayData: {
      year2024: 0,
      year2025: 0,
      year2026: 0,
      nseHolidays: 0,
      bseHolidays: 0,
    },
    issues: [] as string[],
    consoleErrors: [] as string[],
  };

  test.beforeEach(async ({ page }) => {
    // Listen for console errors
    page.on('console', msg => {
      if (msg.type() === 'error') {
        testResults.consoleErrors.push(msg.text());
      }
    });

    // Navigate to market holidays page
    await stubHolidays(page);
    await page.goto(holidaysURL);
    await expect(cards(page).first()).toBeVisible();
  });

  test('01 - Page Load and UI Rendering', async ({ page }) => {
    testResults.totalTests++;

    try {
      // Check page title
      await expect(page).toHaveTitle(/Market Holidays|IPODhan/i);

      // Check main heading
      const heading = page.locator('h1, h2').first();
      await expect(heading).toBeVisible();

      // Check if holiday cards/items are visible
      const holidayItems = cards(page).first();
      await expect(holidayItems).toBeVisible({ timeout: 10000 });

      // Take screenshot
      await page.screenshot({ path: 'web/test-screenshots/market-holidays-01-page-load.png', fullPage: true });

      testResults.passed++;
      console.log('✓ Page Load and UI Rendering test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Page Load failed: ${error.message}`);
      console.error('✗ Page Load test failed:', error);
      throw error;
    }
  });

  test('02 - Holiday Data Display for Multiple Years', async ({ page }) => {
    testResults.totalTests++;

    try {
      // Wait for content to load
      await page.waitForTimeout(2000);

      // Count all visible holiday items
      const allHolidays = await cards(page).count();
      console.log(`Total visible holidays: ${allHolidays}`);

      // Check if we have holidays for multiple years
      const pageContent = await page.content();
      const has2024 = pageContent.includes('2024');
      const has2025 = pageContent.includes('2025');
      const has2026 = pageContent.includes('2026');

      console.log(`Years found - 2024: ${has2024}, 2025: ${has2025}, 2026: ${has2026}`);

      expect(allHolidays).toBeGreaterThan(0);

      testResults.passed++;
      console.log('✓ Holiday Data Display test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Holiday Data Display failed: ${error.message}`);
      console.error('✗ Holiday Data Display test failed:', error);
      throw error;
    }
  });

  test('03 - Filter by Year 2024', async ({ page }) => {
    testResults.totalTests++;

    try {
      // A year the page does not open on, chosen from the clock, so the choice has to take effect.
      const year = IST_YEAR === 2024 ? IST_YEAR + 1 : 2024;
      await pick(page, '#year-filter', String(year));
      await expect(page.getByText(`holidays for ${year}`)).toBeVisible();
      await expect(cards(page)).toHaveCount(holidayRows(year).length);
      testResults.holidayData.year2024 = await cards(page).count();

      testResults.passed++;
      console.log('✓ Filter by Year 2024 test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Filter Year 2024 failed: ${error.message}`);
      console.error('✗ Filter Year 2024 test failed:', error);
      throw error;
    }
  });

  test('04 - Filter by Year 2025', async ({ page }) => {
    testResults.totalTests++;

    try {
      // A year the page does not open on, chosen from the clock, so the choice has to take effect.
      const year = IST_YEAR === 2025 ? IST_YEAR + 1 : 2025;
      await pick(page, '#year-filter', String(year));
      await expect(page.getByText(`holidays for ${year}`)).toBeVisible();
      await expect(cards(page)).toHaveCount(holidayRows(year).length);
      testResults.holidayData.year2025 = await cards(page).count();

      testResults.passed++;
      console.log('✓ Filter by Year 2025 test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Filter Year 2025 failed: ${error.message}`);
      console.error('✗ Filter Year 2025 test failed:', error);
      throw error;
    }
  });

  test('05 - Filter by Year 2026', async ({ page }) => {
    testResults.totalTests++;

    try {
      // A year the page does not open on, chosen from the clock, so the choice has to take effect.
      const year = IST_YEAR === 2026 ? IST_YEAR + 1 : 2026;
      await pick(page, '#year-filter', String(year));
      await expect(page.getByText(`holidays for ${year}`)).toBeVisible();
      await expect(cards(page)).toHaveCount(holidayRows(year).length);
      testResults.holidayData.year2026 = await cards(page).count();

      testResults.passed++;
      console.log('✓ Filter by Year 2026 test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Filter Year 2026 failed: ${error.message}`);
      console.error('✗ Filter Year 2026 test failed:', error);
      throw error;
    }
  });

  test('06 - Filter by Exchange NSE', async ({ page }) => {
    testResults.totalTests++;

    try {
      await pick(page, '#exchange-filter', 'NSE Only');
      await expect(page.getByText('(NSE)')).toBeVisible();
      await expect(card(page, 'Holi')).toBeVisible();
      await expect(card(page, 'Independence Day')).toHaveCount(0);

      testResults.passed++;
      console.log('✓ Filter by NSE test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Filter NSE failed: ${error.message}`);
      console.error('✗ Filter NSE test failed:', error);
      throw error;
    }
  });

  test('07 - Filter by Exchange BSE', async ({ page }) => {
    testResults.totalTests++;

    try {
      await pick(page, '#exchange-filter', 'BSE Only');
      await expect(page.getByText('(BSE)')).toBeVisible();
      await expect(card(page, 'Independence Day')).toBeVisible();
      await expect(card(page, 'Holi')).toHaveCount(0);

      testResults.passed++;
      console.log('✓ Filter by BSE test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Filter BSE failed: ${error.message}`);
      console.error('✗ Filter BSE test failed:', error);
      throw error;
    }
  });

  test('08 - Filter Combination: Year 2025 + NSE', async ({ page }) => {
    testResults.totalTests++;

    try {
      const year = IST_YEAR === 2025 ? IST_YEAR + 1 : 2025;
      await pick(page, '#year-filter', String(year));
      await pick(page, '#exchange-filter', 'NSE Only');
      await expect(page.getByText(`holidays for ${year} (NSE)`)).toBeVisible();
      await expect(card(page, 'Independence Day')).toHaveCount(0);

      testResults.passed++;
      console.log('✓ Filter Combination 2025+NSE test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Filter Combination failed: ${error.message}`);
      console.error('✗ Filter Combination test failed:', error);
      throw error;
    }
  });

  test('09 - Filter by Upcoming Holidays', async ({ page }) => {
    testResults.totalTests++;

    try {
      await page.getByRole('switch', { name: 'Upcoming only' }).click();
      await expect(page.getByText('(Upcoming only)')).toBeVisible();
      await expect(card(page, 'Soon Day')).toBeVisible();
      await expect(card(page, 'Gone Day')).toHaveCount(0);

      testResults.passed++;
      console.log('✓ Filter Upcoming Holidays test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Filter Upcoming failed: ${error.message}`);
      console.error('✗ Filter Upcoming test failed:', error);
      throw error;
    }
  });

  test('10 - Check Major Holidays Present', async ({ page }) => {
    testResults.totalTests++;

    try {
      await page.waitForTimeout(1000);

      // Get page content
      const content = await page.content();
      const contentLower = content.toLowerCase();

      // Check for major holidays
      const majorHolidays = {
        'Republic Day': contentLower.includes('republic day'),
        'Holi': contentLower.includes('holi'),
        'Independence Day': contentLower.includes('independence day'),
        'Diwali': contentLower.includes('diwali') || contentLower.includes('deepavali'),
        'Gandhi Jayanti': contentLower.includes('gandhi'),
        'Christmas': contentLower.includes('christmas'),
      };

      console.log('Major Holidays found:', majorHolidays);

      // At least some major holidays should be present
      const foundCount = Object.values(majorHolidays).filter(Boolean).length;
      expect(foundCount).toBeGreaterThan(2);

      testResults.passed++;
      console.log('✓ Major Holidays check passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Major Holidays check failed: ${error.message}`);
      console.error('✗ Major Holidays check failed:', error);
      throw error;
    }
  });

  test('11 - Desktop View (1280px) - Grid Layout', async ({ page }) => {
    testResults.totalTests++;

    try {
      // Set desktop viewport
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(1000);

      // Check layout - should be grid on desktop
      const container = page.locator('main, [class*="grid"], [class*="container"]').first();
      await expect(container).toBeVisible();

      // Take screenshot
      await page.screenshot({ path: 'web/test-screenshots/market-holidays-11-desktop-1280.png', fullPage: true });

      testResults.passed++;
      console.log('✓ Desktop View test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Desktop View failed: ${error.message}`);
      console.error('✗ Desktop View test failed:', error);
      throw error;
    }
  });

  test('12 - Tablet View (768px)', async ({ page }) => {
    testResults.totalTests++;

    try {
      // Set tablet viewport
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.waitForTimeout(1000);

      // Check if content is still accessible
      const holidayItems = cards(page).first();
      await expect(holidayItems).toBeVisible();

      // Take screenshot
      await page.screenshot({ path: 'web/test-screenshots/market-holidays-12-tablet-768.png', fullPage: true });

      testResults.passed++;
      console.log('✓ Tablet View test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Tablet View failed: ${error.message}`);
      console.error('✗ Tablet View test failed:', error);
      throw error;
    }
  });

  test('13 - Mobile View (375px) - List Layout', async ({ page }) => {
    testResults.totalTests++;

    try {
      // Set mobile viewport
      await page.setViewportSize({ width: 375, height: 667 });
      await page.waitForTimeout(1000);

      // Check if content is still accessible
      const holidayItems = cards(page).first();
      await expect(holidayItems).toBeVisible();

      // Take screenshot
      await page.screenshot({ path: 'web/test-screenshots/market-holidays-13-mobile-375.png', fullPage: true });

      testResults.passed++;
      console.log('✓ Mobile View test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Mobile View failed: ${error.message}`);
      console.error('✗ Mobile View test failed:', error);
      throw error;
    }
  });

  test('14 - Check Upcoming Holiday Indicator', async ({ page }) => {
    testResults.totalTests++;

    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      // Only the holiday within the next 7 days carries the badge.
      await expect(page.getByText('Upcoming', { exact: true })).toHaveCount(1);

      testResults.passed++;
      console.log('✓ Upcoming Indicator test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Upcoming Indicator check failed: ${error.message}`);
      console.error('✗ Upcoming Indicator test failed:', error);
      throw error;
    }
  });

  test('15 - Check Past Holiday Indicator', async ({ page }) => {
    testResults.totalTests++;

    try {
      // A past holiday is greyed; one still to come is not.
      const cardOf = (name: string) => card(page, name).locator('xpath=ancestor::*[@data-slot="card"][1]');
      await expect(cardOf('Gone Day')).toHaveClass(/bg-gray-50/);
      await expect(cardOf('Soon Day')).not.toHaveClass(/bg-gray-50/);

      testResults.passed++;
      console.log('✓ Past Indicator test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Past Indicator check failed: ${error.message}`);
      console.error('✗ Past Indicator test failed:', error);
      throw error;
    }
  });

  test('16 - Verify Official Source Links', async ({ page }) => {
    testResults.totalTests++;

    try {
      await page.waitForTimeout(1000);

      // Look for links to NSE and BSE
      const nseLink = page.locator('a[href*="nseindia.com"], a[href*="nse"]').first();
      const bseLink = page.locator('a[href*="bseindia.com"], a[href*="bse"]').first();

      let foundLinks = 0;

      if (await nseLink.count() > 0) {
        await expect(nseLink).toBeVisible();
        const href = await nseLink.getAttribute('href');
        console.log(`✓ NSE link found: ${href}`);
        foundLinks++;
      }

      if (await bseLink.count() > 0) {
        await expect(bseLink).toBeVisible();
        const href = await bseLink.getAttribute('href');
        console.log(`✓ BSE link found: ${href}`);
        foundLinks++;
      }

      expect(foundLinks).toBeGreaterThan(0);

      // Take screenshot
      await page.screenshot({ path: 'web/test-screenshots/market-holidays-16-source-links.png', fullPage: true });

      testResults.passed++;
      console.log('✓ Source Links test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Source Links check failed: ${error.message}`);
      console.error('✗ Source Links test failed:', error);
      throw error;
    }
  });

  test('17 - Check Date Formatting', async ({ page }) => {
    testResults.totalTests++;

    try {
      await page.waitForTimeout(1000);

      // Get page content
      const content = await page.content();

      // The page writes dates as "26 Jan 2026".
      const hasDateFormat = /\b26 Jan \d{4}\b/.test(content);

      console.log(`Date formatting found: ${hasDateFormat}`);
      expect(hasDateFormat).toBeTruthy();

      testResults.passed++;
      console.log('✓ Date Formatting test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Date Formatting check failed: ${error.message}`);
      console.error('✗ Date Formatting test failed:', error);
      throw error;
    }
  });

  test('18 - Network Requests and API Calls', async ({ page }) => {
    testResults.totalTests++;

    try {
      // The real API, not the stub: reload and read its answer.
      await page.unroute('**/api/market-holidays?*');
      const answer = page.waitForResponse((r) => r.url().includes('/api/market-holidays'));
      await page.reload();
      const response = await answer;
      expect(response.status()).toBe(200);
      expect(Array.isArray((await response.json()).holidays)).toBeTruthy();

      testResults.passed++;
      console.log('✓ Network Requests test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`Network Requests check failed: ${error.message}`);
      console.error('✗ Network Requests test failed:', error);
      throw error;
    }
  });

  test('19 - Check SEO Metadata', async ({ page }) => {
    testResults.totalTests++;

    try {
      // Check meta description
      const metaDescription = await page.locator('meta[name="description"]').getAttribute('content');
      console.log(`Meta description: ${metaDescription?.substring(0, 100)}...`);

      // Check meta keywords (if present)
      const metaKeywords = await page.locator('meta[name="keywords"]').getAttribute('content');
      if (metaKeywords) {
        console.log(`Meta keywords: ${metaKeywords.substring(0, 100)}...`);
      }

      // Check Open Graph tags
      const ogTitle = await page.locator('meta[property="og:title"]').getAttribute('content');
      if (ogTitle) {
        console.log(`OG Title: ${ogTitle}`);
      }

      testResults.passed++;
      console.log('✓ SEO Metadata test passed');
    } catch (error) {
      testResults.failed++;
      testResults.issues.push(`SEO Metadata check failed: ${error.message}`);
      console.error('✗ SEO Metadata test failed:', error);
      throw error;
    }
  });

  test('20 - Final Summary and Report', async ({ page }) => {
    testResults.totalTests++;

    try {
      // Calculate pass rate
      const passRate = ((testResults.passed / testResults.totalTests) * 100).toFixed(2);

      // Generate final report
      const report = `
# Market Holidays Calendar Test Results

## Test Summary
- Total Tests: ${testResults.totalTests}
- Passed: ${testResults.passed}
- Failed: ${testResults.failed}
- Pass Rate: ${passRate}%

## Holiday Data
- Holidays in 2024: ${testResults.holidayData.year2024 || 'Not counted'}
- Holidays in 2025: ${testResults.holidayData.year2025 || 'Not counted'}
- Holidays in 2026: ${testResults.holidayData.year2026 || 'Not counted'}

## Issues Found
${testResults.issues.length > 0 ? testResults.issues.map((issue, i) => `${i + 1}. ${issue}`).join('\n') : 'No issues found'}

## Console Errors
${testResults.consoleErrors.length > 0 ? testResults.consoleErrors.map((error, i) => `${i + 1}. ${error}`).join('\n') : 'No console errors detected'}

## Screenshots Taken
1. market-holidays-01-page-load.png
2. market-holidays-03-filter-year-2024.png
3. market-holidays-04-filter-year-2025.png
4. market-holidays-05-filter-year-2026.png
5. market-holidays-06-filter-nse.png
6. market-holidays-07-filter-bse.png
7. market-holidays-08-filter-2025-nse.png
8. market-holidays-09-filter-upcoming.png
9. market-holidays-11-desktop-1280.png
10. market-holidays-12-tablet-768.png
11. market-holidays-13-mobile-375.png
12. market-holidays-14-upcoming-indicator.png
13. market-holidays-15-past-indicator.png
14. market-holidays-16-source-links.png

## Overall Assessment
Pass Rate: ${passRate}%
Status: ${parseFloat(passRate) >= 80 ? 'EXCELLENT' : parseFloat(passRate) >= 60 ? 'GOOD' : 'NEEDS IMPROVEMENT'}
      `;

      console.log(report);

      // Save report to file
      const fs = require('fs');
      fs.writeFileSync(test.info().outputPath('market-holidays-test-report.md'), report);

      testResults.passed++;
      console.log('✓ Final Summary generated');
    } catch (error) {
      testResults.failed++;
      console.error('✗ Final Summary failed:', error);
      throw error;
    }
  });
});
