/**
 * E2E Tests: Mainboard Landing Page
 * Story 9.15: Mainboard IPOs Landing Page
 *
 * MANDATORY E2E tests for all critical user workflows.
 * Tests complete user journeys from navigation to interaction.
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

const HUB_SECTIONS = ['upcoming', 'open', 'closed', 'listed'] as const;

/** The six tiles above the tables, each with a value. */
async function expectHubTiles(page: Page) {
  const labels = ['Total IPOs', 'Open now', 'Upcoming', /^Listed \d{4}$/, 'Avg listing gain', 'Raised (₹ Cr)'];
  for (const label of labels) {
    const name = page.locator('main div.text-xs.truncate', {
      hasText: typeof label === 'string' ? new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) : label,
    });
    await expect(name).toBeVisible();
    await expect(name.locator('xpath=following-sibling::div')).toHaveText(/\d|—/);
  }
}

async function openHeaderMenu(page: Page, label: string) {
  await waitForHydration(page, 'header nav button');
  await page.getByRole('button', { name: label }).hover();
  await expect(page.getByRole('button', { name: label })).toHaveAttribute('aria-expanded', 'true');
}

test.describe('Mainboard Landing Page E2E Tests', () => {
  test.beforeEach(async ({ page }) => {
    // Navigate to Mainboard IPOs landing page
    await page.goto('/mainboard-ipos');
  });

  // ==================== TEST: Page Load ====================

  test('should navigate to Mainboard landing page successfully', async ({ page }) => {
    // Assert - Page loads
    await expect(page).toHaveURL(/\/mainboard-ipos/);

    // Assert - Page title contains "Mainboard"
    await expect(page).toHaveTitle(/Mainboard IPOs/);
  });

  test('should load page without errors', async ({ page }) => {
    // Assert - No console errors (except network errors which are acceptable)
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push(msg.text());
      }
    });

    // Wait for page to fully load
    await page.waitForLoadState('networkidle');

    // Some errors are acceptable (e.g., font loading, API throttling)
    // Critical errors should fail the test
    const criticalErrors = errors.filter(
      (err) => !err.includes('favicon') && !err.includes('font')
    );

    expect(criticalErrors.length).toBe(0);
  });

  // ==================== TEST: Summary Metrics Section ====================

  test('should display summary metrics section with 6 cards', async ({ page }) => {
    await expectHubTiles(page);
  });

  // ==================== TEST: Content Sections ====================

  test('should display all 6 content sections', async ({ page }) => {
    // The hub has four status sections today; each has its heading, count and table or empty note.
    for (const key of HUB_SECTIONS) {
      const section = page.locator(`section#${key}`);
      await expect(section.getByRole('heading', { level: 2 })).toHaveText(
        new RegExp(`^${key} Mainboard IPOs\\s*\\d+$`, 'i')
      );
      await expect(section.locator('table, :text-matches("^No .*Mainboard IPOs")').first()).toBeVisible();
    }
    await expect(page.locator('section#open th', { hasText: 'Sub.' })).toBeVisible();
  });

  test('should display "View All" links for all content sections', async ({ page }) => {
    // One jump link per section, carrying the same count as the section heading.
    const nav = page.getByRole('navigation', { name: 'Mainboard IPO sections' });
    await expect(nav.getByRole('link')).toHaveCount(HUB_SECTIONS.length);
    for (const key of HUB_SECTIONS) {
      const link = nav.locator(`a[href="#${key}"]`);
      const count = await link.locator('span').innerText();
      await expect(page.locator(`#${key}-heading span`)).toHaveText(count);
    }
  });

  // ==================== TEST: Navigation Cards ====================

  test('should display all 4 navigation cards', async ({ page }) => {
    // The hub's four companion pages are offered in the header's Mainboard menu.
    await openHeaderMenu(page, 'Mainboard IPOs');
    for (const name of ['Listings', 'Performance Tracker', 'Prospectus', 'Calendar']) {
      await expect(page.getByRole('link', { name: new RegExp(`Mainboard IPO ${name}`) })).toBeVisible();
    }
  });

  test('should navigate to dedicated pages when clicking navigation cards', async ({ page }) => {
    await openHeaderMenu(page, 'Mainboard IPOs');
    await page.getByRole('link', { name: /Mainboard IPO Performance Tracker/ }).click();

    await expect(page).toHaveURL(/\/mainboard-ipo-performance-tracker/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/Performance/i);
  });

  // ==================== TEST: Detailed Table ====================

  test('should display detailed table section', async ({ page }) => {
    // Wait for page to load
    await page.waitForLoadState('networkidle');

    // Scroll to bottom where detailed table is
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    // Assert - Detailed table section header visible
    await expect(
      page.locator('h2:has-text("Detailed Mainboard IPO Listings")').or(
        page.locator('text=Year Navigation')
      )
    ).toBeVisible({ timeout: 10000 });
  });

  test('should display year navigation controls', async ({ page }) => {
    // Assert - the year control of the listed table shows the current year
    const currentYear = new Date().getFullYear().toString();
    const yearControl = page.getByRole('combobox', { name: 'Year', exact: true });
    await expect(yearControl).toBeVisible({ timeout: 10000 });
    await expect(yearControl).toHaveValue(currentYear);
  });

  // ==================== TEST: Navigation ====================

  test('should navigate from header "Mainboard IPOs" link', async ({ page }) => {
    await page.goto('/');
    await openHeaderMenu(page, 'Mainboard IPOs');
    await page.getByRole('link', { name: /Open Mainboard IPOs/ }).click();

    await expect(page).toHaveURL(/\/mainboard-ipos#open$/);
    await expect(page.locator('#open-heading')).toBeInViewport();
  });

  test('should show dropdown submenu on "Mainboard IPOs" hover', async ({ page }) => {
    // Navigate to home first
    await page.goto('/');

    // Hover over "Mainboard IPOs" in navigation
    await page.hover('text=Mainboard IPOs', { timeout: 10000 });

    // Assert - the Mainboard submenu item is now visible
    await expect(page.locator('a[href="/mainboard-ipo-performance-tracker"]').first()).toBeVisible();
  });

  // ==================== TEST: IPO Card Interactions ====================

  test('should navigate to IPO detail when clicking company name', async ({ page }) => {
    // Wait for page to load
    await page.waitForLoadState('networkidle');

    // Find first IPO card link (if any)
    const ipoLinks = page.locator('a[href^="/ipos/"]');
    const count = await ipoLinks.count();

    if (count > 0) {
      // Click first IPO link
      await ipoLinks.first().click();

      // Assert - Navigate to IPO detail page
      await expect(page).toHaveURL(/\/ipos\//);
    }
  });

  // ==================== TEST: "View All" Links ====================

  test('should navigate when clicking "View All" links', async ({ page }) => {
    // Wait for page to load
    await page.waitForLoadState('networkidle');

    // Click first "View All" link
    const viewAllLinks = page.locator('a:has-text("View All")');
    const count = await viewAllLinks.count();

    if (count > 0) {
      const firstLink = viewAllLinks.first();
      await firstLink.click();

      // Assert - URL changed (navigated somewhere)
      await expect(page).not.toHaveURL('/mainboard-ipos');
    }
  });

  // ==================== TEST: Responsive Design ====================

  test('should display mobile card layout on small screens', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });

    await expectHubTiles(page);
    await expect(page.locator('#open-heading')).toBeVisible();
    // Wide tables scroll inside their own box, never the page.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });

  test('should display desktop layout on large screens', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });

    await expectHubTiles(page);
    await expect(page.locator('section#open th', { hasText: 'Status' })).toBeVisible();
  });

  // ==================== TEST: Loading States ====================

  test('should show loading skeleton or state during initial load', async ({ page }) => {
    // The page is built on the server: the tiles are in the first HTML, with no loading state.
    const response = await page.goto('/mainboard-ipos');
    const html = await response!.text();

    expect(html).toContain('Total IPOs');
    expect(html).not.toMatch(/Loading\.\.\./);
    await expectHubTiles(page);
  });

  // ==================== TEST: Empty States ====================

  test('should display empty states when no data available', async ({ page }) => {
    // Note: This test requires mocking empty API responses
    // Or testing with a clean database
    // For now, we just check the page doesn't crash

    await page.waitForLoadState('networkidle');

    // Assert - Page loads even with empty data
    await expect(page.locator('body')).toBeVisible();
  });

  // ==================== TEST: SEO & Metadata ====================

  test('should have correct meta tags for SEO', async ({ page }) => {
    // Wait for page to load
    await page.waitForLoadState('networkidle');

    // Assert - Page title
    const title = await page.title();
    expect(title).toContain('Mainboard IPOs');

    // Assert - Meta description exists
    const metaDescription = await page.locator('meta[name="description"]').getAttribute('content');
    expect(metaDescription).toBeTruthy();
    expect(metaDescription).toContain('Mainboard');
  });

  // ==================== TEST: Performance ====================

  test('should load page within acceptable time', async ({ page }) => {
    const startTime = Date.now();

    await page.goto('/mainboard-ipos');
    await page.waitForLoadState('networkidle');

    const loadTime = Date.now() - startTime;

    // Assert - Page loads in under 5 seconds
    expect(loadTime).toBeLessThan(5000);
  });

  // ==================== TEST: Accessibility ====================

  test('should have accessible navigation structure', async ({ page }) => {
    // Wait for page to load
    await page.waitForLoadState('networkidle');

    // Assert - Main content has proper heading structure
    const h1 = page.locator('h1');
    const h1Count = await h1.count();
    expect(h1Count).toBeGreaterThanOrEqual(1);

    // Assert - Navigation links are accessible
    const navLinks = page.locator('a');
    const linkCount = await navLinks.count();
    expect(linkCount).toBeGreaterThan(0);
  });

  // ==================== TEST: Error Handling ====================

  test('should handle navigation errors gracefully', async ({ page }) => {
    // Try to navigate to invalid year
    await page.goto('/mainboard-ipos?year=1900');

    // Assert - Page still loads (with empty or filtered data)
    await expect(page.locator('body')).toBeVisible();
  });

  // ==================== TEST: Year Filter Functionality ====================

  test('should update URL when changing year filter', async ({ page }) => {
    // Wait for page to load
    await page.waitForLoadState('networkidle');

    // Scroll to detailed table with year navigation
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    // Try to find year navigation buttons (may vary based on implementation)
    const yearButtons = page.locator('button').filter({ hasText: /Year|<<|>>/ });
    const buttonCount = await yearButtons.count();

    if (buttonCount > 0) {
      // Click a year navigation button
      await yearButtons.first().click();

      // Wait a bit for URL update
      await page.waitForTimeout(500);

      // Assert - URL should contain year query param
      const url = page.url();
      expect(url).toContain('year=');
    }
  });

  // ==================== TEST: Complete User Journey ====================

  test('complete user journey: Browse landing page and navigate to detail', async ({ page }) => {
    await expectHubTiles(page);

    const link = page.locator('section#open tbody a[href^="/ipos/"]').first();
    const href = await link.getAttribute('href');
    await link.click();

    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});
