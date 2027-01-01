/**
 * E2E Tests for Historical IPOs Page
 *
 * Tests complete user journeys for the historical IPOs page
 */

import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/** Server-rendered controls ignore clicks until React has attached to them. */
async function waitForHydration(page: Page, selector: string) {
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps'));
  }, selector);
}

const SEARCH = 'input[placeholder="Search by company name..."]';

/** On narrow screens the same filters sit in a drawer. */
async function openHistoryFilters(page: Page) {
  await waitForHydration(page, SEARCH);
  if ((page.viewportSize()?.width ?? 1280) < 1024) {
    await page.getByRole('button', { name: /Filters/i }).click();
  }
}

/** The years come from the stored listing dates; take the oldest one offered. */
async function pickOldestYear(page: Page): Promise<string> {
  await openHistoryFilters(page);
  const boxes = page.locator('button[role="checkbox"][id^="year-"]:visible');
  const id = await boxes.last().getAttribute('id');
  const year = id!.replace('year-', '');
  expect(year).toMatch(/^\d{4}$/);
  await boxes.last().click();
  await expect(page).toHaveURL(new RegExp(`year=${year}`));
  return year;
}

const historyRows = (page: Page) => page.locator('table tbody tr');

async function shownCount(page: Page): Promise<number> {
  const text = await page.getByText(/^Showing [\d,]+ IPOs?/).innerText();
  return Number(text.match(/[\d,]+/)![0].replace(/,/g, ''));
}

/** Every row's listing date is in the year, and the count says how many there are. */
async function expectOnlyYear(page: Page, year: string) {
  await expect(page.getByText(/^Showing .*\(filtered\)/)).toBeVisible();
  const total = await shownCount(page);
  expect(total).toBeGreaterThan(0);
  await expect(historyRows(page)).toHaveCount(Math.min(total, 20));
  for (const date of await historyRows(page).locator('td:nth-child(2)').allInnerTexts()) {
    expect(date).toContain(year);
  }
}

async function listingGains(page: Page): Promise<number[]> {
  const cells = await historyRows(page).locator('td:nth-child(3)').allInnerTexts();
  return cells.filter((c) => c.includes('%')).map((c) => parseFloat(c.replace(/[^\d.+-]/g, '')));
}

test.describe('Historical IPOs Page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/history');
  });

  test('navigates to /history and displays historical IPOs', async ({ page }) => {
    await expect(page).toHaveURL(/\/history/);
    await expect(page.getByRole('heading', { name: /IPO History/i })).toBeVisible();
  });

  test('displays search bar', async ({ page }) => {
    await expect(
      page.getByPlaceholder('Search by company name...')
    ).toBeVisible();
  });

  test('displays filter button on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await expect(page.getByRole('button', { name: /Filters/i })).toBeVisible();
  });

  test('applies year filter and sees filtered results', async ({ page }) => {
    const year = await pickOldestYear(page);
    await expectOnlyYear(page, year);
  });

  test('applies sector filter and sees filtered results', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Apply Technology sector filter
    if (await page.locator('.lg\\:block').first().isVisible()) {
      await page.getByRole('checkbox', { name: 'Technology' }).click();
    } else {
      await page.getByRole('button', { name: /Filters/i }).click();
      await page.getByRole('checkbox', { name: 'Technology' }).click();
    }

    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(/sector=Technology/);
  });

  test('applies performance filter for positive gains', async ({ page }) => {
    await openHistoryFilters(page);
    await page.getByRole('radio', { name: 'Listed in gain' }).click();

    await expect(page).toHaveURL(/performance=Positive/);
    await expect(page.getByText(/^Showing .*\(filtered\)/)).toBeVisible();
    const gains = await listingGains(page);
    expect(gains.length).toBeGreaterThan(0);
    expect(gains.every((g) => g >= 0)).toBe(true);
  });

  test('searches by company name', async ({ page }) => {
    const searchInput = page.getByPlaceholder('Search by company name...');
    await searchInput.fill('Reliance');

    // Wait for debounce (500ms)
    await page.waitForTimeout(600);
    await page.waitForLoadState('networkidle');

    await expect(page).toHaveURL(/search=Reliance/);
  });

  test('sorts by listing gain percentage', async ({ page }) => {
    await waitForHydration(page, 'th');
    await page.locator('th', { hasText: 'Listing gain %' }).click();

    await expect(page).toHaveURL(/sort=listing_gain/);
    await expect(async () => {
      const gains = await listingGains(page);
      expect(gains.length).toBeGreaterThan(1);
      expect(gains).toEqual([...gains].sort((a, b) => b - a));
    }).toPass();
  });

  test('navigates to page 2 using pagination', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Check if pagination exists (only if there are multiple pages)
    const nextButton = page.getByRole('button', { name: /next/i });
    if (await nextButton.isVisible()) {
      await nextButton.click();
      await page.waitForLoadState('networkidle');
      await expect(page).toHaveURL(/page=2/);
    }
  });

  test('clicks on IPO and navigates to detail page', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Wait for table or cards to load
    const firstIPOLink = page.locator('a[href^="/ipos/"]').first();
    if (await firstIPOLink.isVisible()) {
      await firstIPOLink.click();
      await expect(page).toHaveURL(/\/ipos\/.+/);
    }
  });

  test('clears all filters using clear button', async ({ page }) => {
    const before = await shownCount(page);
    await pickOldestYear(page);
    await page.getByRole('button', { name: 'Clear All Filters' }).click();

    await expect(page).toHaveURL(/\/history$/);
    await expect(page.getByText(/\(filtered\)/)).toHaveCount(0);
    await expect.poll(() => shownCount(page)).toBe(before);
  });

  test('displays card layout on mobile viewport', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.waitForLoadState('networkidle');

    // Check that mobile card view is visible
    const mobileCards = page.locator('.lg\\:hidden');
    await expect(mobileCards.first()).toBeVisible();
  });

  test('displays table layout on desktop viewport', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForLoadState('networkidle');

    // Check that desktop table view is visible
    const desktopTable = page.locator('.hidden.lg\\:block table');
    if (await desktopTable.count() > 0) {
      await expect(desktopTable.first()).toBeVisible();
    }
  });

  test('displays results count', async ({ page }) => {
    await page.waitForLoadState('networkidle');

    // Look for results count text
    const resultsText = page.getByText(/Showing.*IPO/i);
    await expect(resultsText).toBeVisible();
  });

  test('shows empty state when no results match filters', async ({ page }) => {
    await waitForHydration(page, SEARCH);
    await page.getByPlaceholder('Search by company name...').fill('XYZ_NONEXISTENT_COMPANY_12345');

    await expect(page.getByRole('heading', { name: 'No Historical IPOs Found' })).toBeVisible();
    await expect(historyRows(page)).toHaveCount(0);
  });
});
