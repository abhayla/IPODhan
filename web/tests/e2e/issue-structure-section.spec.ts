/**
 * E2E Tests: the issue's structure on the IPO page (Story 4.11)
 *
 * The facts sit in the "IPO details", "Issue reservation" and "IPO lot size" blocks: issue type, sale type,
 * minimum investment, price, registrar, and what shows when a fact is missing.
 */

import { test, expect, type Page } from '@playwright/test';

const RICH = '/ipos/digital-automobile-enterprises';
const UPCOMING = '/ipos/urban-manufacturing';

async function details(page: Page, path = RICH) {
  await page.goto(path);
  const block = page.locator('#details');
  await expect(block).toBeVisible();
  return block;
}

async function fits(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  const block = await details(page);
  await expect(block).toContainText('₹51,375');
  await expect(page.locator('#reservation')).toContainText('Total Shares Offered');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test.describe('Issue Structure Section Display', () => {
  test('should display issue structure section with complete data', async ({ page }) => {
    const block = await details(page);
    for (const fact of ['Price band', '₹650 to ₹685', '75 shares']) {
      await expect(block).toContainText(fact);
    }
    for (const fact of ['Face value', 'Fresh capital and offer for sale', 'NSE + BSE']) {
      await expect(page.getByRole('main').last()).toContainText(fact);
    }
  });

  test('should display issue type with correct color coding', async ({ page }) => {
    // The issue type is plain text now, with no coloured badge.
    const block = await details(page);
    await expect(block).toBeVisible();
    await expect(page.getByRole('main').last()).toContainText(/Issue type\s*(Book Building|Fixed price|Hybrid)/);
  });

  test('should display minimum investment with amount', async ({ page }) => {
    const block = await details(page);
    await expect(block).toContainText('Minimum investment');
    await expect(block).toContainText('₹51,375');
    await expect(block).toContainText('1 lot at ₹685');
  });

  test('should display registrar portal link when available', async ({ page }) => {
    await page.goto(RICH);
    await page.locator('#reference > summary').click();
    const link = page.locator('#reference').getByRole('link', { name: 'Sample Registrar Services' });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', 'https://registrar.example.com');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  test('should handle missing data gracefully', async ({ page }) => {
    const block = await details(page, UPCOMING);
    await expect(block).toContainText(/Not (confirmed|announced) yet/);
    await expect(page.getByText(/undefined|NaN|\bnull\b/)).toHaveCount(0);
  });

  test('should be responsive on mobile viewport', async ({ page }) => {
    await fits(page, 375, 667);
  });

  test('should be responsive on tablet viewport', async ({ page }) => {
    await fits(page, 768, 1024);
  });

  test('should display issue breakdown chart with percentages', async ({ page }) => {
    await page.goto(RICH);
    const block = page.locator('#reservation');
    await expect(block).toContainText('Reservation Distribution');
    await expect(block.getByText('51.52%').first()).toBeVisible();
    await expect(block.getByText('15.15%').first()).toBeVisible();
    await expect(block.getByText('33.33%').first()).toBeVisible();
  });

  test('should display cut-off price for BOOK_BUILDING issues', async ({ page }) => {
    await page.goto(RICH);
    await expect(page.locator('#reservation')).toContainText('Cut-off price');
    await expect(page.locator('#lot')).toContainText('at upper band');
  });

  test('should show accessibility indicator for low minimum investment', async ({ page }) => {
    // No indicator: the amount and the lot it buys are written out.
    await page.goto(RICH);
    await expect(page.locator('#lot')).toContainText('The smallest application is 1 lot');
  });
});
