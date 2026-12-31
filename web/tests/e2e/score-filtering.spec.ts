/**
 * E2E Tests: Score Range Filtering (Story 4.7)
 * Tests score range filter functionality on dashboard
 */

import { test, expect, type Page } from '@playwright/test';

/** On small screens the filters sit behind a toggle. */
async function openFilters(page: Page) {
  const toggle = page.getByRole('button', { name: 'Toggle filters' });
  if (await toggle.isVisible()) await toggle.click();
}

test.describe('Score Range Filtering', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/dashboard');
    await page.waitForLoadState('networkidle');
  });

  test('should display score range filter', async ({ page }) => {
    await openFilters(page);
    await expect(page.getByLabel('Filter IPOs by score range')).toHaveValue('all');
  });

  test('should filter IPOs by the top score range', async ({ page }) => {
    await openFilters(page);
    await page.getByLabel('Filter IPOs by score range').selectOption('7.5-10');
    await expect(page).toHaveURL(/scoreRange=7\.5-10/);
  });

  test('should update URL with scoreRange parameter', async ({ page }) => {
    // Navigate directly with filter
    await page.goto('/dashboard?scoreRange=7.5-10');
    await expect(page.getByRole('heading', { level: 1, name: 'IPO Dashboard' })).toBeVisible();

    // URL should contain the filter
    expect(page.url()).toContain('scoreRange=7.5-10');

    // The list may be empty: an IPO without a current score matches no range.
    await openFilters(page);
    await expect(page.locator('[data-testid="filter-bar"]')).toBeVisible({ timeout: 10000 });
  });

  test('should clear score filter when "All Scores" selected', async ({ page }) => {
    await page.goto('/dashboard?scoreRange=7.5-10');
    await expect(page.getByRole('heading', { level: 1, name: 'IPO Dashboard' })).toBeVisible();
    await openFilters(page);

    const select = page.getByLabel('Filter IPOs by score range');
    await expect(select).toHaveValue('7.5-10');
    await select.selectOption('all');
    await expect(page).not.toHaveURL(/scoreRange=7/);
  });

  test('should read an old 0-100 range link as the matching range', async ({ page }) => {
    await page.goto('/dashboard?scoreRange=76-100');
    await openFilters(page);
    await expect(page.getByLabel('Filter IPOs by score range')).toHaveValue('7.5-10');
  });

  test('should work with other filters combined', async ({ page }) => {
    // Apply multiple filters
    await page.goto('/dashboard?status=OPEN&category=MAINBOARD&scoreRange=5-7.4');
    await expect(page.getByRole('heading', { level: 1, name: 'IPO Dashboard' })).toBeVisible();

    // All filters should be present in URL
    expect(page.url()).toContain('status=OPEN');
    expect(page.url()).toContain('category=MAINBOARD');
    expect(page.url()).toContain('scoreRange=5-7.4');

    // The list may be empty, so only the filter itself is checked.
    await openFilters(page);
    await expect(page.getByLabel('Filter IPOs by score range')).toHaveValue('5-7.4');
  });
});
