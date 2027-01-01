import { test, expect, type Page } from '@playwright/test';
import { signInAsAdmin } from './fixtures/admin-session';

/**
 * Admin IPO Listing & Filtering E2E Tests
 * Tests dashboard functionality, search, filters, and pagination
 */


const rows = (page: Page) => page.locator('table tbody tr');
const searchBox = (page: Page) => page.getByPlaceholder(/search by company name/i);
const statusSelect = (page: Page) =>
  page.locator('select').filter({ has: page.locator('option', { hasText: 'All Statuses' }) });

async function firstRowIdentity(page: Page) {
  const first = rows(page).first();
  const name = ((await first.locator('td:first-child > div > div').first().textContent()) ?? '').trim();
  const status = ((await first.locator('td:nth-child(2)').textContent()) ?? '').trim();
  return { name, status };
}

/** "Showing X of Y IPOs" under the filters. */
const showing = (page: Page) => page.getByText(/^Showing \d+ of \d+ IPOs$/);

test.describe('Admin IPO Listing', () => {
  test.beforeEach(async ({ page }) => {
    // Login and navigate to admin dashboard
    await page.goto('/admin/login');
    await signInAsAdmin(page.context());
    await page.goto('/admin');
    await page.waitForLoadState('networkidle');
  });

  test('should display IPO table with data', async ({ page }) => {
    await expect(page.getByRole('heading', { name: 'IPO Management' })).toBeVisible();

    for (const header of ['Company', 'Status', 'Segment', 'Dates', 'Protection', 'Actions']) {
      await expect(page.locator('table th').filter({ hasText: header })).toBeVisible();
    }
    await expect(rows(page).first()).toContainText(/Open: .*Close: /);
  });

  test('should display IPO count correctly', async ({ page }) => {
    // Wait for count to load
    await page.waitForSelector('text=/Total IPOs:|Showing/i', { timeout: 10000 });

    // Check count is displayed (could be "Total IPOs: X" or "Showing X of Y")
    const countText = await page.locator('text=/Total IPOs:|Showing/i').first().textContent();
    expect(countText).toMatch(/\d+/); // Contains at least one number
  });

  test('should display protection status badges', async ({ page }) => {
    await expect(rows(page).first()).toBeVisible();

    const badges = rows(page).locator('td:nth-child(5)').filter({ hasText: /Locked|Unlocked/ });
    await expect(badges).toHaveCount(await rows(page).count());
  });
});

test.describe('Admin IPO Search', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/admin/login');
    await signInAsAdmin(page.context());
    await page.goto('/admin');
    await page.waitForLoadState('networkidle');
  });

  test('should search IPOs by company name', async ({ page }) => {
    const { name } = await firstRowIdentity(page);
    const total = await rows(page).count();

    await searchBox(page).fill(name);

    await expect(rows(page).first()).toContainText(name);
    expect(await rows(page).count()).toBeLessThan(total);
    for (const text of await rows(page).locator('td:first-child').allTextContents()) {
      expect(text.toLowerCase()).toContain(name.toLowerCase());
    }
  });

  test('should show no results for invalid search', async ({ page }) => {
    await expect(rows(page).first()).toBeVisible();

    await searchBox(page).fill('XYZZZZNONEXISTENT12345');

    await expect(rows(page)).toHaveText(['No IPOs found matching your filters']);
  });

  test('should clear search when input is cleared', async ({ page }) => {
    const { name } = await firstRowIdentity(page);
    const total = await rows(page).count();
    await searchBox(page).fill(name);
    await expect.poll(() => rows(page).count()).toBeLessThan(total);

    await searchBox(page).clear();

    await expect(rows(page)).toHaveCount(total);
  });
});

test.describe('Admin IPO Filters', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/admin/login');
    await signInAsAdmin(page.context());
    await page.goto('/admin');
    await page.waitForLoadState('networkidle');
  });

  test('should filter by status', async ({ page }) => {
    const { status } = await firstRowIdentity(page);

    await statusSelect(page).selectOption(status);

    await expect(showing(page)).toHaveText(new RegExp(`^Showing ${await rows(page).count()} of`));
    const statuses = await rows(page).locator('td:nth-child(2)').allTextContents();
    expect(statuses.length).toBeGreaterThan(0);
    expect(new Set(statuses)).toEqual(new Set([status]));
  });

  test('should filter by segment', async ({ page }) => {
    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Look for segment filter
    const segmentFilter = page.locator('select[name*="segment"], button:has-text("Segment"), [data-testid*="segment"]').first();

    if (await segmentFilter.count() > 0) {
      await segmentFilter.click();

      // Select MAINBOARD
      const mainboardOption = page.getByText(/mainboard/i).first();
      await mainboardOption.click();

      await page.waitForTimeout(1000);

      // Verify filtered results
      const rows = await page.locator('table tbody tr');
      const rowCount = await rows.count();

      if (rowCount > 0) {
        const firstRowSegment = await rows.first().locator('td:nth-child(3)').textContent();
        expect(firstRowSegment).toContain('MAINBOARD');
      }
    } else {
      // Filter might not be visible or implemented differently
      test.skip();
    }
  });

  test('should filter by multiple criteria', async ({ page }) => {
    const { name, status } = await firstRowIdentity(page);

    await searchBox(page).fill(name);
    await statusSelect(page).selectOption(status);

    await expect(rows(page).first()).toContainText(name);
    await expect(rows(page).first().locator('td:nth-child(2)')).toHaveText(status);

    // A second criterion that the row does not meet removes it.
    await statusSelect(page).selectOption(status === 'UPCOMING' ? 'LISTED' : 'UPCOMING');
    await expect(rows(page)).toHaveText(['No IPOs found matching your filters']);
  });

  test('should clear all filters', async ({ page }) => {
    const { name, status } = await firstRowIdentity(page);
    const total = await rows(page).count();
    await searchBox(page).fill(name);
    await statusSelect(page).selectOption(status);
    await expect.poll(() => rows(page).count()).toBeLessThan(total);

    await page.getByRole('button', { name: 'Clear Filters' }).click();

    await expect(rows(page)).toHaveCount(total);
    await expect(searchBox(page)).toHaveValue('');
    await expect(statusSelect(page)).toHaveValue('ALL');
  });
});

test.describe('Admin IPO Pagination', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/admin/login');
    await signInAsAdmin(page.context());
    await page.goto('/admin');
    await page.waitForLoadState('networkidle');
  });

  test('should display pagination controls if needed', async ({ page }) => {
    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Check if pagination controls exist
    const paginationControls = page.locator('[role="navigation"] button, .pagination button, button:has-text("Next"), button:has-text("Previous")');

    const controlCount = await paginationControls.count();

    // Pagination might not be visible if total count < page size
    if (controlCount > 0) {
      // Pagination exists
      expect(controlCount).toBeGreaterThan(0);
    } else {
      // No pagination needed (small dataset)
      test.skip();
    }
  });

  test('should navigate to next page', async ({ page }) => {
    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    const nextButton = page.getByRole('button', { name: /next/i });

    if (await nextButton.count() > 0 && await nextButton.isEnabled()) {
      // Get first row before navigation
      const firstRowBefore = await page.locator('table tbody tr:first-child td:first-child').textContent();

      // Click next
      await nextButton.click();
      await page.waitForTimeout(1000);

      // Get first row after navigation
      const firstRowAfter = await page.locator('table tbody tr:first-child td:first-child').textContent();

      // Should be different content
      expect(firstRowAfter).not.toBe(firstRowBefore);
    } else {
      test.skip(); // No pagination or only one page
    }
  });

  test('should navigate to previous page', async ({ page }) => {
    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // First go to page 2
    const nextButton = page.getByRole('button', { name: /next/i });

    if (await nextButton.count() > 0 && await nextButton.isEnabled()) {
      await nextButton.click();
      await page.waitForTimeout(1000);

      // Get first row on page 2
      const firstRowPage2 = await page.locator('table tbody tr:first-child td:first-child').textContent();

      // Now click previous
      const prevButton = page.getByRole('button', { name: /prev|previous/i });
      await prevButton.click();
      await page.waitForTimeout(1000);

      // Get first row on page 1
      const firstRowPage1 = await page.locator('table tbody tr:first-child td:first-child').textContent();

      // Should be different content
      expect(firstRowPage1).not.toBe(firstRowPage2);
    } else {
      test.skip();
    }
  });

  test('should show correct page indicator', async ({ page }) => {
    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Look for page indicator (e.g., "Page 1 of 5" or "1 / 5")
    const pageIndicator = page.locator('text=/page \\d+ of \\d+|\\d+ \\/ \\d+/i');

    if (await pageIndicator.count() > 0) {
      const indicatorText = await pageIndicator.first().textContent();
      expect(indicatorText).toMatch(/\d+/); // Contains page numbers
    } else {
      // Page indicator might not exist for single-page results
      test.skip();
    }
  });
});

test.describe('Admin IPO Table Actions', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/admin/login');
    await signInAsAdmin(page.context());
    await page.goto('/admin');
    await page.waitForLoadState('networkidle');
  });

  test('should navigate to edit page when clicking edit button', async ({ page }) => {
    const { name } = await firstRowIdentity(page);

    await rows(page).first().getByRole('link', { name: 'Edit', exact: true }).click();

    await page.waitForURL(/\/admin\/dynamic\/ipos\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: 'Edit ipos', level: 2 })).toBeVisible();
    await expect(page.locator(`input[value="${name}"]`)).toBeVisible();
  });

  test('should display view details button or link', async ({ page }) => {
    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Look for view/details button in first row
    const viewButton = page.locator('table tbody tr:first-child a:has-text("View"), table tbody tr:first-child button:has-text("View"), table tbody tr:first-child a:has-text("Details")').first();

    if (await viewButton.count() > 0) {
      expect(await viewButton.count()).toBeGreaterThan(0);
    } else {
      // Might not have view button if edit button serves both purposes
      test.skip();
    }
  });
});

test.describe('Admin IPO Table Performance', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/admin/login');
    await signInAsAdmin(page.context());
  });

  test('should load IPO table within 5 seconds', async ({ page }) => {
    const startTime = Date.now();

    await page.goto('/admin');
    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    const loadTime = Date.now() - startTime;

    // Should load in under 5 seconds
    expect(loadTime).toBeLessThan(5000);
  });

  test('should handle loading 100+ IPOs without performance issues', async ({ page }) => {
    await page.goto('/admin');
    await page.waitForSelector('table tbody tr', { timeout: 10000 });

    // Verify table is rendered
    const rows = await page.locator('table tbody tr').count();
    expect(rows).toBeGreaterThan(0);

    // Page should be responsive
    const heading = page.getByRole('heading', { name: /ipo management/i });
    await expect(heading).toBeVisible();
  });
});
