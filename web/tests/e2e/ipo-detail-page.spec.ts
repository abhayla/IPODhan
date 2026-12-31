/**
 * E2E Tests for IPO Detail Page
 *
 * Tests:
 * - Navigate to detail page from dashboard
 * - Page loads in <2 seconds
 * - Tier 1 data renders immediately
 * - Section links and folded content (the page has sections, not tabs)
 * - URL updates when a section link is used
 * - Breadcrumbs navigation
 * - Invalid slug redirects to 404
 *
 * Uses Playwright for browser automation
 */

import { test, expect, type Page } from '@playwright/test';

// ==================== TEST CONFIGURATION ====================

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
// A sample IPO with every block, its subscription rows added by scripts/tests/refresh-sample-dates.sql.
const VALID_IPO_SLUG = 'digital-automobile-enterprises';
const NAME = 'Digital Automobile Enterprises';
const URL_OF_IPO = `${BASE_URL}/ipos/${VALID_IPO_SLUG}`;
const INVALID_IPO_SLUG = 'non-existent-ipo-slug-12345';

/**
 * Wait for page to be fully loaded
 */
async function waitForPageLoad(page: Page) {
  await page.waitForLoadState('load');
}

/** The section links are shown below the large-screen width only. */
async function openOnPhone(page: Page) {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(URL_OF_IPO);
  await waitForPageLoad(page);
  return page.getByRole('navigation', { name: 'Page sections' });
}

async function goToSection(page: Page, label: string, id: string, timeout = 5000) {
  await page.getByRole('navigation', { name: 'Page sections' }).getByRole('link', { name: label }).click();
  await expect(page).toHaveURL(`${URL_OF_IPO}#${id}`);
  await expect(page.locator(`#${id}`)).toBeInViewport({ timeout });
}

test.describe('IPO Detail Page', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test('should navigate to detail page from dashboard', async ({ page }) => {
    await page.goto(`${BASE_URL}/dashboard`);
    await page.locator('[data-testid="ipo-card"]').first().click();
    await expect(page).toHaveURL(/\/ipos\/[a-z0-9-]+/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('#details')).toBeVisible();
  });

  test('should load detail page in less than 2 seconds', async ({ page }) => {
    const startTime = Date.now();
    await page.goto(URL_OF_IPO);
    await page.locator('h1').waitFor({ state: 'visible' });
    await page.locator('#details').waitFor({ state: 'visible' });
    await page.locator('#lot').waitFor({ state: 'visible' });
    expect(Date.now() - startTime).toBeLessThan(2000);
  });

  test('should render Tier 1 data immediately', async ({ page }) => {
    await page.goto(URL_OF_IPO);
    await expect(page.locator('h1')).toContainText(NAME);
    await expect(page.locator('#details')).toContainText('₹650 to ₹685');
    await expect(page.locator('#details')).toContainText('75 shares');
    await expect(page.locator('#details')).toContainText('₹51,375');
  });

  test('should display breadcrumbs with correct navigation', async ({ page }) => {
    await page.goto(URL_OF_IPO);
    await waitForPageLoad(page);
    const breadcrumbs = page.getByRole('navigation', { name: /breadcrumb/i }).first();
    await expect(breadcrumbs).toContainText('Home');
    await expect(breadcrumbs).toContainText('IPOs');
    await expect(breadcrumbs).toContainText(NAME);
    await breadcrumbs.getByRole('link', { name: 'Home' }).click();
    await expect(page).toHaveURL(`${BASE_URL}/`);
  });

  test('should display tabs and switch between them', async ({ page }) => {
    const nav = await openOnPhone(page);
    for (const label of ['Summary', 'Lot size', 'Reservation', 'Subscription', 'Peers']) {
      await expect(nav.getByRole('link', { name: label })).toBeVisible();
    }
    await goToSection(page, 'Subscription', 'subscription');
    await goToSection(page, 'Summary', 'summary');
  });

  test('should update URL when switching tabs', async ({ page }) => {
    await openOnPhone(page);
    await goToSection(page, 'Lot size', 'lot');
    await goToSection(page, 'Subscription', 'subscription');
    await goToSection(page, 'Peers', 'peers');
  });

  test('should load tab content progressively', async ({ page }) => {
    // The reference block at the foot of the page starts folded and opens on a tap.
    await openOnPhone(page);
    const fold = page.locator('#reference');
    await expect(fold.getByText('Allotment & Listing Details')).toBeHidden();
    await fold.locator('> summary').click();
    await expect(fold.getByText('Allotment & Listing Details')).toBeVisible();
  });

  test('should handle tab transitions smoothly (<500ms)', async ({ page }) => {
    await openOnPhone(page);
    await goToSection(page, 'Reservation', 'reservation', 500);
  });

  test('should redirect to 404 for invalid IPO slug', async ({ page }) => {
    // Navigate to invalid slug
    await page.goto(`${BASE_URL}/ipos/${INVALID_IPO_SLUG}`);
    await waitForPageLoad(page);

    // Verify 404 page is displayed
    await expect(page.locator('h1:has-text("IPO Not Found")')).toBeVisible();
    await expect(
      page.locator('text=The IPO you\'re looking for doesn\'t exist')
    ).toBeVisible();

    // Verify "Browse All IPOs" button is present
    await expect(
      page.locator('a:has-text("Browse All IPOs")')
    ).toBeVisible();
  });

  test('should navigate from 404 page to dashboard', async ({ page }) => {
    // Navigate to invalid slug
    await page.goto(`${BASE_URL}/ipos/${INVALID_IPO_SLUG}`);
    await waitForPageLoad(page);

    // Click "Browse All IPOs" button
    await page.locator('a:has-text("Browse All IPOs")').click();
    await waitForPageLoad(page);

    // Verify redirected to dashboard
    await expect(page).toHaveURL(`${BASE_URL}/dashboard`);
  });

  test('should display SEO metadata in page head', async ({ page }) => {
    await page.goto(URL_OF_IPO);
    await expect(page).toHaveTitle(new RegExp(`${NAME}.*IPO`));
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', new RegExp(NAME));
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', new RegExp(NAME));
  });

  test('should display JSON-LD structured data', async ({ page }) => {
    await page.goto(`${BASE_URL}/ipos/${VALID_IPO_SLUG}`);
    await waitForPageLoad(page);

    // Verify JSON-LD script tags exist
    const jsonLdScripts = await page.locator('script[type="application/ld+json"]').count();
    expect(jsonLdScripts).toBeGreaterThan(0);

    // Verify JSON-LD content
    const jsonLdContent = await page
      .locator('script[type="application/ld+json"]')
      .first()
      .textContent();
    expect(jsonLdContent).toBeTruthy();

    const jsonLd = JSON.parse(jsonLdContent!);
    expect(jsonLd['@context']).toBe('https://schema.org');
    expect(['FinancialProduct', 'BreadcrumbList']).toContain(jsonLd['@type']);
  });
});

// ==================== MOBILE TESTS ====================

test.describe('IPO Detail Page - Mobile', () => {
  test.beforeEach(async ({ page }) => {
    // Set mobile viewport
    await page.setViewportSize({ width: 375, height: 667 });
  });

  test('should render mobile-responsive layout', async ({ page }) => {
    const nav = await openOnPhone(page);
    await expect(page.locator('h1')).toContainText(NAME);
    await expect(page.locator('#details')).toBeVisible();
    await expect(nav).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });

  test('should allow tab switching on mobile', async ({ page }) => {
    await openOnPhone(page);
    await goToSection(page, 'Subscription', 'subscription');
    await expect(page.locator('#subscription')).toContainText('11.22x');
  });
});
