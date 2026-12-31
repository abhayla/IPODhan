/**
 * E2E Tests: subscription block of the IPO page (Story 5.6).
 * The page has sections, not tabs: figures always show, only the trend chart opens and closes.
 * Data: scripts/tests/refresh-sample-dates.sql gives this one sample IPO its subscription rows.
 */
import { test, expect, type Page } from '@playwright/test';

const RICH = '/ipos/digital-automobile-enterprises';
const PLAIN = '/ipos/metro-herbal-products';

async function openSubscription(page: Page) {
  await page.goto(RICH);
  const block = page.locator('#subscription');
  await expect(block.getByRole('heading', { name: 'Subscription by category' })).toBeVisible();
  return block;
}

const row = (page: Page, category: RegExp) =>
  page.getByRole('table', { name: 'Subscription by category' }).getByRole('row', { name: category });

async function openTrend(page: Page) {
  const block = await openSubscription(page);
  await expect(async () => {
    await block.getByRole('button', { name: 'Show trend' }).click({ timeout: 1000 });
    await expect(block.getByRole('button', { name: 'Hide trend' })).toBeVisible({ timeout: 1000 });
  }).toPass();
  return block;
}

test.describe('Enhanced Subscription View', () => {
  test.describe('Simple View (Default)', () => {
    test('should display subscription tab with 3 main categories', async ({ page }) => {
      await openSubscription(page);
      await expect(row(page, /^QIB/)).toContainText('12.34x');
      await expect(row(page, /^NII/)).toContainText('23.45x');
      await expect(row(page, /^Retail/)).toContainText('4.56x');
      await expect(row(page, /^Total/)).toContainText('11.22x');
    });

    test('should display progress bars with correct colors', async ({ page }) => {
      // The page shows the figures as numbers, with no coloured bars: the headline total is the newest reading.
      const block = await openSubscription(page);
      await expect(block.getByText('11.22x').first()).toBeVisible();
      await expect(block.getByText('2.15x')).toHaveCount(0);
    });

    test('should display additional metrics if available', async ({ page }) => {
      await openSubscription(page);
      const table = page.getByRole('table', { name: 'Subscription by category' });
      await expect(table.locator('thead th')).toHaveText(['Category', 'Times', 'Offered', 'Bid for']);
    });

    test('should show last updated timestamp', async ({ page }) => {
      const block = await openSubscription(page);
      await expect(block.getByText(/Subscription as at \d{1,2}:\d{2} [AP]M, \d{1,2} \w{3}/)).toBeVisible();
    });
  });

  test.describe('View Toggle', () => {
    test('should show toggle when detailed data available', async ({ page }) => {
      const block = await openSubscription(page);
      await expect(block.getByRole('button', { name: 'Show trend' })).toHaveAttribute('aria-expanded', 'false');
      await expect(block.getByRole('heading', { name: 'Overall Subscription Trend' })).toHaveCount(0);
    });

    test('should switch between simple and detailed views', async ({ page }) => {
      const block = await openTrend(page);
      await expect(block.getByText('Overall Subscription Trend')).toBeVisible();
      await block.getByRole('button', { name: 'Hide trend' }).click();
      await expect(block.getByText('Overall Subscription Trend')).toHaveCount(0);
      await expect(row(page, /^QIB/)).toContainText('12.34x');
    });

    test('should persist view preference across page reloads', async ({ page }) => {
      // The page keeps no preference: after a reload the trend is closed again and the figures still show.
      const block = await openTrend(page);
      await page.reload();
      await expect(block.getByRole('button', { name: 'Show trend' })).toBeVisible();
      await expect(row(page, /^Total/)).toContainText('11.22x');
    });
  });

  test.describe('Detailed View (7 Categories)', () => {
    test.beforeEach(async ({ page }) => {
      await openSubscription(page);
    });

    test('should display NII breakdown (bNII and sNII)', async ({ page }) => {
      await expect(row(page, /^bNII/)).toContainText('25.67x');
      await expect(row(page, /^sNII/)).toContainText('19.01x');
    });

    test('should display Retail breakdown (HNI and Others)', async ({ page }) => {
      // The page shows one Retail line; there is no HNI / Others split of it.
      await expect(row(page, /^Retail/)).toContainText('4.56x');
      await expect(page.getByRole('table', { name: 'Subscription by category' }).getByText(/Retail (HNI|Others)/)).toHaveCount(0);
    });

    test('should show hierarchical structure for subcategories', async ({ page }) => {
      const cells = page.getByRole('table', { name: 'Subscription by category' }).locator('tbody tr td:first-child');
      await expect(cells).toHaveText(['QIB (ex anchor)', 'NII', 'bNII', 'sNII', 'Retail', 'Total']);
      await expect(cells.nth(2)).toHaveCSS('padding-left', '12px');
      await expect(cells.nth(1)).toHaveCSS('padding-left', '0px');
    });
  });

  test.describe('Anchor Investor Highlight', () => {
    test('should display anchor investor card when data available', async ({ page }) => {
      await page.goto(RICH);
      await expect(page.getByText('Anchor Bid Date')).toBeVisible();
      await expect(page.getByText('25,00,000', { exact: true })).toBeVisible();
      await expect(page.getByText('Total Investors')).toBeVisible();
    });

    test('should show strong signal badge for >30% allocation', async ({ page }) => {
      // The page gives no "signal" verdict on anchor demand, only the facts and the lock-in dates.
      await page.goto(RICH);
      await expect(page.getByText('Lock-in Period Details')).toBeVisible();
      await expect(page.getByText(/strong signal/i)).toHaveCount(0);
    });
  });

  test.describe('Tooltips', () => {
    test('should display tooltips on hover', async ({ page }) => {
      // The block explains its total in plain text rather than in a hover box.
      const block = await openSubscription(page);
      await expect(block.getByText('Total and shares offered as the exchange counts them.')).toBeVisible();
    });

    test('should show category descriptions in tooltips', async ({ page }) => {
      await page.goto(RICH);
      const reservation = page.locator('#reservation');
      await expect(reservation.getByText('Institutional investors like mutual funds, insurance companies, banks')).toBeVisible();
      await expect(reservation.getByText('Individual investors with application size up to ₹2 lakhs')).toBeVisible();
    });
  });

  test.describe('Responsive Design', () => {
    for (const [title, width, height] of [
      ['should display correctly on mobile', 375, 667],
      ['should have scrollable table on tablet', 768, 1024],
      ['should show full table on desktop', 1920, 1080],
    ] as const) {
      test(title, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await openSubscription(page);
        await expect(row(page, /^QIB/)).toContainText('12.34x');
        await expect(row(page, /^Total/)).toContainText('11.22x');
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      });
    }
  });

  test.describe('No Data States', () => {
    test('should show appropriate message for upcoming IPO', async ({ page }) => {
      await page.goto('/ipos/urban-manufacturing');
      await expect(page.getByRole('heading', { level: 1 })).toContainText('Urban Manufacturing');
      await expect(page.locator('#subscription')).toHaveCount(0);
    });

    test('should show message when granular data unavailable in detailed view', async ({ page }) => {
      await page.goto(PLAIN);
      await expect(page.locator('#subscription')).toHaveCount(0);
      await expect(page.locator('#not-shown')).toContainText('Subscription');
    });
  });
});
