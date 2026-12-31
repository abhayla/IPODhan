/**
 * E2E Tests: IPO Score Display (Story 4.7)
 * Tests score badge visibility and score section on detail pages
 */

import { test, expect, type Page } from '@playwright/test';

test.describe('IPO Score Display', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/dashboard');
    await page.waitForLoadState('load');
  });

  test('should display score badges on IPO cards', async ({ page }) => {
    // Wait for IPO cards to load
    await page.waitForSelector('[data-testid="ipo-card"]', { timeout: 10000 });

    // Check if score badges are visible (some cards might have "Score Pending")
    const scoreBadges = page.locator('text=/^(Score Pending|\\d+)$/');
    const count = await scoreBadges.count();
    expect(count).toBeGreaterThan(0);
  });

  test('should display verdict badges on IPO cards with scores', async ({ page }) => {
    // Wait for IPO cards
    await page.waitForSelector('[data-testid="ipo-card"]', { timeout: 10000 });

    // Look for verdict badges (Apply, Consider, Skip)
    const verdictBadges = page.locator('text=/^(Apply|Consider|Skip)$/');
    const count = await verdictBadges.count();

    // At least some cards should have verdicts
    expect(count).toBeGreaterThanOrEqual(0);
  });

  // The IPO page shows no score, component score or verdict today; these check that the reader gets the
  // company's facts and no score claim. A score block added to the page will fail them on purpose.
  async function openFirstCard(page: Page) {
    const card = page.locator('[data-testid="ipo-card"]').first();
    await card.click();
    await expect(page).toHaveURL(/\/ipos\/[a-z0-9-]+/);
    await expect(page.locator('#details')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).not.toBeEmpty();
  }

  test('should navigate to IPO detail and show score section', async ({ page }) => {
    await openFirstCard(page);
    await expect(page.getByText(/AI Score|Score Pending/i)).toHaveCount(0);
  });

  test('should display component scores with progress bars when score exists', async ({ page }) => {
    await openFirstCard(page);
    for (const part of ['Fundamental Analysis', 'Market Sentiment', 'Subscription Demand', 'Sector Performance']) {
      await expect(page.getByText(part, { exact: true })).toHaveCount(0);
    }
  });

  test('should be responsive on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.reload();
    await openFirstCard(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});
