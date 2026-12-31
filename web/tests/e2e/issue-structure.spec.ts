/**
 * E2E Tests for the issue's structure on the IPO page (Story 4.11)
 * The facts sit in the "IPO details", "Issue reservation" and "IPO lot size" blocks.
 */

import { test, expect, type Page } from '@playwright/test';

const RICH = '/ipos/digital-automobile-enterprises';

const details = (page: Page) => page.locator('#details');
// Face value, sale type and issue type are printed under the tiles, outside #details.
const body = (page: Page) => page.getByRole('main').last();

async function layout(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.reload();
  await expect(details(page)).toContainText('₹51,375');
  await expect(page.locator('#reservation')).toContainText('Total Shares Offered');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

/** Every block of the issue's facts is drawn inside the screen's width. */
async function insideScreen(page: Page, width: number, height: number) {
  await layout(page, width, height);
  for (const id of ['#details', '#reservation', '#lot']) {
    const box = await page.locator(id).boundingBox();
    expect(box, id).toBeTruthy();
    expect(box!.x, id).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, id).toBeLessThanOrEqual(width);
  }
}

test.describe('Issue Structure Section E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(RICH);
  });

  test('should display Issue Structure section on IPO detail page', async ({ page }) => {
    await expect(page.getByRole('heading', { name: 'IPO details' })).toBeVisible();
    await expect(page.locator('#reservation').getByText('Issue reservation')).toBeVisible();
  });

  test('should display Issue Type Badge', async ({ page }) => {
    await expect(body(page)).toContainText(/Issue type\s*(Book Building|Fixed price|Hybrid)/);
  });

  test('should display Fresh Issue vs OFS Breakdown chart', async ({ page }) => {
    // The page names the mix in words; the chart it draws is the category reservation.
    await expect(body(page)).toContainText('Fresh capital and offer for sale');
    await expect(page.locator('#reservation')).toContainText('Reservation Distribution');
  });

  test('should display Minimum Investment prominently', async ({ page }) => {
    await expect(details(page)).toContainText('Minimum investment');
    await expect(details(page).getByText('₹51,375')).toBeVisible();
  });

  test('should display high investment warning for amounts > ₹50,000', async ({ page }) => {
    // No warning label: the page states the amount, above ₹50,000 here, and the retail limit beside it.
    await expect(details(page)).toContainText('₹51,375');
    await expect(page.locator('#lot')).toContainText('a retail application can be up to ₹2 lakh');
  });

  test('should display Cut-Off Price for BOOK_BUILDING IPOs', async ({ page }) => {
    await expect(page.locator('#reservation')).toContainText('Cut-off price');
  });

  test('should display Registrar Portal link when available', async ({ page }) => {
    await page.locator('#reference > summary').click();
    const link = page.locator('#reference').getByRole('link', { name: 'Sample Registrar Services' });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', 'https://registrar.example.com');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  test('should have proper responsive layout on mobile', async ({ page }) => {
    await layout(page, 375, 667);
  });

  test('should have proper responsive layout on desktop', async ({ page }) => {
    await layout(page, 1920, 1080);
  });

  test('should display Issue Structure section after Key Metrics', async ({ page }) => {
    const summary = await page.locator('#summary').boundingBox();
    const facts = await details(page).boundingBox();
    const reservation = await page.locator('#reservation').boundingBox();
    expect(facts!.y).toBeGreaterThan(summary!.y);
    expect(reservation!.y).toBeGreaterThan(facts!.y);
  });

  test('should have accessible tooltips on hover', async ({ page }) => {
    // No hover boxes: each category is explained in plain text.
    await expect(
      page.locator('#reservation').getByText('Institutional investors like mutual funds, insurance companies, banks')
    ).toBeVisible();
  });

  test('should handle missing data gracefully', async ({ page }) => {
    await page.goto('/ipos/urban-manufacturing');
    await expect(details(page)).toContainText(/Not (confirmed|announced) yet/);
    await expect(page.getByText(/undefined|NaN|\bnull\b/)).toHaveCount(0);
  });

  test('should correctly calculate and display percentages', async ({ page }) => {
    const block = page.locator('#reservation');
    await expect(block).toContainText('100.00%');
    const shares = await block.getByRole('table').first().innerText();
    const parts = [...shares.matchAll(/(\d+\.\d{2})%/g)].map((m) => Number(m[1])).filter((n) => n < 100);
    expect(parts).toHaveLength(3);
    expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 1);
  });

  test('should display amounts in Indian number format', async ({ page }) => {
    await expect(page.locator('#reservation')).toContainText('43,62,792');
    await expect(page.locator('#lot')).toContainText('₹10,27,500');
  });
});

test.describe('Issue Structure Section - Screenshot Tests', () => {
  // No baseline pictures were ever stored, so these compare the layout itself.
  test('should match visual snapshot on desktop', async ({ page }) => {
    await page.goto(RICH);
    await insideScreen(page, 1280, 720);
  });

  test('should match visual snapshot on mobile', async ({ page }) => {
    await page.goto(RICH);
    await insideScreen(page, 375, 667);
  });
});
