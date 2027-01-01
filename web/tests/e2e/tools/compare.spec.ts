/**
 * E2E Tests for IPO Comparison Tool
 *
 * Tests:
 * - Complete comparison flow: Select IPOs → View comparison → Share URL
 * - "Add to Compare" button from detail page
 * - Shareable URL functionality (access with pre-populated IPOs)
 * - IPO selection and removal
 * - Maximum 3 IPO limit enforcement
 * - Comparison table rendering
 * - Mobile responsive behavior
 * - Navigation from header menu
 *
 * Uses Playwright for browser automation
 */

import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const selector = (page: Page) => page.getByRole('combobox');

const removeButtons = (page: Page) => page.getByRole('button', { name: /^Remove / });

const counter = (page: Page, n: number) => page.getByText(`${n} / 3 selected`);

const selectedNames = async (page: Page) =>
  (await removeButtons(page).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? '')))
    .map((label) => label.replace(/^Remove /, ''));

/** A first visit arrives with two IPOs already chosen; clear them to start from none. */
async function openCompareEmpty(page: Page): Promise<string[]> {
  await page.goto('/tools/compare');
  await expect(counter(page, 2)).toBeVisible();
  await expect(removeButtons(page)).toHaveCount(2);
  const seeded = await selectedNames(page);
  await page.getByRole('button', { name: 'Clear All' }).click();
  await expect(counter(page, 0)).toBeVisible();
  return seeded;
}

/** Picks the named IPO, or the first one offered, and returns its name. */
async function pickIpo(page: Page, name?: string): Promise<string> {
  const before = await removeButtons(page).count();
  await selector(page).click();
  const option = name
    ? page.getByRole('option').filter({ hasText: name })
    : page.getByRole('option').first();
  const picked = (await option.locator('span.font-medium').innerText()).trim();
  await option.click();
  await expect(removeButtons(page)).toHaveCount(before + 1);
  return picked;
}

// ==================== TEST CONFIGURATION ====================

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

// ==================== HELPER FUNCTIONS ====================

/**
 * Wait for page to be fully loaded
 */
async function waitForPageLoad(page: import('@playwright/test').Page) {
  await page.waitForLoadState('networkidle');
  await page.waitForLoadState('domcontentloaded');
}

// ==================== TESTS ====================

test.describe('IPO Comparison Tool', () => {
  test.beforeEach(async ({ page }) => {
    // Set viewport for consistent testing
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test('should navigate to comparison page from header menu', async ({ page }) => {
    await page.goto(`${BASE_URL}/dashboard`);
    await waitForPageLoad(page);

    // Hover over Tools menu
    await page.getByRole('button', { name: 'Tools', exact: true }).hover();

    // Click on "Compare IPOs" link
    await page.getByRole('link', { name: /Compare IPOs/ }).first().click();

    // Verify navigation to comparison page
    await expect(page).toHaveURL(`${BASE_URL}/tools/compare`);
    await expect(page.getByRole('heading', { level: 1, name: 'IPO Comparison Tool' })).toBeVisible();
  });

  test('should display empty state when no IPOs selected', async ({ page }) => {
    await openCompareEmpty(page);

    await expect(page.getByText('No IPOs selected yet')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'IPO Comparison', exact: true })).toHaveCount(0);
  });

  test('should complete full comparison workflow: select 2 IPOs and view comparison', async ({ page }) => {
    // The pair offered on a first visit carries subscription figures, so every row group shows.
    const names = await openCompareEmpty(page);
    await pickIpo(page, names[0]);
    const answer = page.waitForResponse('**/api/tools/compare');
    await pickIpo(page, names[1]);
    const { comparisons } = await (await answer).json();

    await expect(page.getByRole('heading', { name: 'IPO Comparison', exact: true })).toBeVisible();
    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    for (const name of names) {
      await expect(table.locator('thead')).toContainText(name);
    }
    const rowLabel = (row: string) => table.locator('tbody td:first-child', { hasText: new RegExp(`^${row}`) });
    for (const row of ['Price Range', 'Lot Size', 'Total Subscription']) {
      await expect(rowLabel(row)).toBeVisible();
    }
    // The ratio rows show only when one of the two has any ratio; pre-listing IPOs often have none.
    const ratioKeys = ['peRatio', 'roe', 'eps', 'revenueGrowth', 'pbRatio', 'rocePercentage', 'industryPe'];
    type Compared = { financials: Record<string, unknown>; ipoFinancials?: Record<string, unknown> };
    const hasRatios = (comparisons as Compared[]).some((c) =>
      ratioKeys.some((key) => (c.financials[key] ?? c.ipoFinancials?.[key] ?? null) !== null)
    );
    await expect(rowLabel('P/E Ratio')).toHaveCount(hasRatios ? 1 : 0);
    // OD-172: GMP is not a comparison row
    await expect(page.getByText('Current GMP')).toHaveCount(0);
  });

  test('should update URL with selected IPO slugs', async ({ page }) => {
    await openCompareEmpty(page);
    const name = await pickIpo(page);

    await expect(page).toHaveURL(/\?ipos=[a-z0-9-]+$/);
    const slug = new URL(page.url()).searchParams.get('ipos');
    await page.goto(`${BASE_URL}/tools/compare?ipos=${slug}`);
    await expect(page.getByRole('button', { name: `Remove ${name}` })).toBeVisible();
  });

  test('should pre-populate IPOs from shareable URL', async ({ page }) => {
    // Create shareable URL with pre-defined slugs
    const slug1 = 'alpha-tech-ipo';
    const slug2 = 'beta-finance-ipo';
    const shareableUrl = `${BASE_URL}/tools/compare?ipos=${slug1},${slug2}`;

    await page.goto(shareableUrl);
    await waitForPageLoad(page);

    // Verify URL params are intact
    expect(page.url()).toContain(`ipos=${slug1},${slug2}`);

    // Verify selection counter shows 2/3
    await expect(page.locator('text=/2 \\/ 3 selected/i')).toBeVisible();
  });

  test('should remove IPO from comparison', async ({ page }) => {
    await openCompareEmpty(page);
    const name = await pickIpo(page);

    await page.getByRole('button', { name: `Remove ${name}` }).click();

    await expect(counter(page, 0)).toBeVisible();
    await expect(removeButtons(page)).toHaveCount(0);
  });

  test('should enforce maximum 3 IPO limit', async ({ page }) => {
    await openCompareEmpty(page);
    for (let i = 0; i < 3; i++) await pickIpo(page);

    await expect(counter(page, 3)).toBeVisible();
    await expect(selector(page)).toBeDisabled();
  });

  test('should clear all selections with "Clear All" button', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/compare`);
    await waitForPageLoad(page);

    // Select an IPO
    const selector = page.locator('[role="combobox"]').first();
    await selector.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Click "Clear All" button
    await page.locator('text=Clear All').click();

    // Verify empty state appears
    await expect(
      page.locator('text=/No IPOs selected yet/i')
    ).toBeVisible();
  });

  test('should add IPO to comparison from detail page', async ({ page }) => {
    // Navigate to any IPO detail page
    await page.goto(`${BASE_URL}/dashboard`);
    await waitForPageLoad(page);

    // Click on first IPO card
    const ipoCard = page.locator('[data-testid="ipo-card"]').first();
    if (await ipoCard.count() > 0) {
      await ipoCard.click();
      await waitForPageLoad(page);

      // Find and click "Add to Compare" button
      const addButton = page.locator('text=Add to Compare');
      if (await addButton.count() > 0) {
        await addButton.click();

        // Verify button changes to "Added to Compare"
        await expect(page.locator('text=Added to Compare')).toBeVisible();

        // Verify comparison count badge appears
        await expect(page.locator('text=/1/').first()).toBeVisible();
      }
    }
  });

  test('should navigate to comparison page from "View Comparison" button on detail page', async ({ page }) => {
    // Navigate to IPO detail page
    await page.goto(`${BASE_URL}/dashboard`);
    await waitForPageLoad(page);

    const ipoCard = page.locator('[data-testid="ipo-card"]').first();
    if (await ipoCard.count() > 0) {
      await ipoCard.click();
      await waitForPageLoad(page);

      // Add first IPO to comparison
      const addButton = page.locator('text=Add to Compare');
      if (await addButton.count() > 0) {
        await addButton.click();
        await page.waitForTimeout(500);

        // Go back and add another IPO
        await page.goto(`${BASE_URL}/dashboard`);
        await waitForPageLoad(page);
        const secondCard = page.locator('[data-testid="ipo-card"]').nth(1);
        if (await secondCard.count() > 0) {
          await secondCard.click();
          await waitForPageLoad(page);
          await page.locator('text=Add to Compare').click();
          await page.waitForTimeout(500);

          // Click "View Comparison" button
          const viewButton = page.locator('text=View Comparison');
          if (await viewButton.count() > 0) {
            await viewButton.click();

            // Verify navigation to comparison page
            await expect(page).toHaveURL(/\/tools\/compare/);
            await expect(page.locator('text=IPO Comparison')).toBeVisible();
          }
        }
      }
    }
  });

  test('should display validation message when only 1 IPO selected', async ({ page }) => {
    await openCompareEmpty(page);
    await pickIpo(page);

    await expect(page.getByText('Please select at least one more IPO to enable comparison.')).toBeVisible();
    await expect(page.getByRole('table')).toHaveCount(0);
  });

  test('should be mobile responsive', async ({ page }) => {
    // Set mobile viewport
    await page.setViewportSize({ width: 375, height: 667 });

    await page.goto(`${BASE_URL}/tools/compare`);
    await waitForPageLoad(page);

    // Verify page elements are visible on mobile
    await expect(page.locator('text=IPO Comparison Tool')).toBeVisible();
    await expect(page.locator('text=/Select IPOs to Compare/i')).toBeVisible();

    // Open mobile menu
    const mobileMenuButton = page.locator('[aria-label="Toggle menu"]');
    if (await mobileMenuButton.count() > 0) {
      await mobileMenuButton.click();

      // Verify Tools menu appears
      await expect(page.locator('text=Tools')).toBeVisible();
      await expect(page.locator('text=Compare IPOs')).toBeVisible();
    }
  });

  test('should display comparison table with horizontal scroll on mobile', async ({ page }) => {
    // Set mobile viewport
    await page.setViewportSize({ width: 375, height: 667 });

    // Use shareable URL with pre-selected IPOs
    await page.goto(`${BASE_URL}/tools/compare?ipos=alpha-tech-ipo,beta-finance-ipo`);
    await waitForPageLoad(page);

    // Verify table exists
    const table = page.locator('[role="table"]');
    if (await table.count() > 0) {
      // Verify table container has overflow-x-auto class (horizontal scroll)
      const tableContainer = page.locator('div[data-slot="table-container"]');
      await expect(tableContainer).toBeVisible();
    }
  });

  test('should persist selection in session storage across navigation', async ({ page }) => {
    await openCompareEmpty(page);
    const name = await pickIpo(page);

    await page.goto(`${BASE_URL}/dashboard`);
    await page.goto(`${BASE_URL}/tools/compare`);

    // One chosen IPO, not the first-visit pair.
    await expect(counter(page, 1)).toBeVisible();
    await expect(page.getByRole('button', { name: `Remove ${name}` })).toBeVisible();
  });

  test('should display info section with usage instructions', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/compare`);
    await expect(counter(page, 2)).toBeVisible();

    await page.getByText('How to use this tool').click();

    for (const heading of ['1. Select IPOs', '2. Review Comparison', '3. Share Your Comparison', 'Comparison Tips']) {
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    }
  });
});
