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

async function listingDates(page: Page): Promise<number[]> {
  const cells = await historyRows(page).locator('td:nth-child(2)').allInnerTexts();
  return cells.map((c) => Date.parse(c));
}

async function listingGains(page: Page): Promise<number[]> {
  const cells = await historyRows(page).locator('td:nth-child(3)').allInnerTexts();
  return cells.filter((c) => c.includes('%')).map((c) => parseFloat(c.replace(/[^\d.+-]/g, '')));
}

test.describe('Historical IPOs Page E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/history');
  });

  test('page loads successfully with title and description', async ({ page }) => {
    await expect(page).toHaveTitle('IPO History - Past IPO Performance | IPODhan');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('IPO History');
    await expect(page.getByText(/Research past IPO performance/)).toBeVisible();
  });

  test('displays filter sidebar on desktop', async ({ page }) => {
    await openHistoryFilters(page);
    for (const label of ['Year', 'Sector', 'Listing Performance']) {
      await expect(page.locator('label:visible', { hasText: new RegExp(`^${label}$`) })).toHaveCount(1);
    }
    await expect(page.getByRole('checkbox', { name: 'Technology' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Listed in loss' })).toBeVisible();
  });

  test('displays search bar', async ({ page }) => {
    const searchInput = page.getByPlaceholder('Search by company name...');
    await expect(searchInput).toBeVisible();
    await expect(searchInput).toBeEditable();
  });

  test('search functionality works with debounce', async ({ page }) => {
    const searchInput = page.getByPlaceholder('Search by company name...');

    // Type in search
    await searchInput.fill('Reliance');

    // Wait for debounce (500ms)
    await page.waitForTimeout(600);

    // URL should be updated with search param
    await expect(page).toHaveURL(/search=Reliance/);
  });

  test('filter by year updates URL', async ({ page }) => {
    const year = await pickOldestYear(page);
    await expect(page.locator(`button[id="year-${year}"]:visible`)).toBeChecked();
    await expectOnlyYear(page, year);
  });

  test('filter by sector updates URL', async ({ page }) => {
    await openHistoryFilters(page);
    await page.getByRole('checkbox', { name: 'Technology' }).click();

    await expect(page).toHaveURL(/sector=Technology/);
    await expect(page.getByText(/^Showing .*\(filtered\)/)).toBeVisible();
    const sectors = historyRows(page).locator('td:nth-child(4)');
    await expect(sectors.first()).toHaveText('Technology');
    expect(new Set(await sectors.allInnerTexts())).toEqual(new Set(['Technology']));
  });

  test('filter by performance updates results', async ({ page }) => {
    await openHistoryFilters(page);
    await page.getByRole('radio', { name: 'Listed in loss' }).click();

    await expect(page).toHaveURL(/performance=Negative/);
    await expect(page.getByText(/^Showing .*\(filtered\)/)).toBeVisible();
    const gains = await listingGains(page);
    expect(gains.length).toBeGreaterThan(0);
    expect(gains.every((g) => g < 0)).toBe(true);
  });

  test('clear filters button works', async ({ page }) => {
    const year = await pickOldestYear(page);
    await page.getByRole('button', { name: 'Clear All Filters' }).click();

    await expect(page).toHaveURL(/\/history$/);
    await expect(page.locator(`button[id="year-${year}"]:visible`)).not.toBeChecked();
    await expect(page.locator('button[id="year-All"]:visible')).toBeChecked();
  });

  test('table sorting works', async ({ page }) => {
    await waitForHydration(page, 'th');
    const newestFirst = await listingDates(page);
    expect(newestFirst).toEqual([...newestFirst].sort((a, b) => b - a));

    await page.locator('th', { hasText: 'Listing date' }).click();

    await expect(page).toHaveURL(/sortOrder=ASC/);
    await expect(async () => {
      const dates = await listingDates(page);
      expect(dates).toEqual([...dates].sort((a, b) => a - b));
      expect(dates[0]).toBeLessThan(newestFirst[0]);
    }).toPass();
  });

  test('pagination navigation works', async ({ page }) => {
    // Check if pagination exists (depends on data)
    const nextButton = page.getByRole('button', { name: /Next/i });

    if (await nextButton.isVisible()) {
      // Click next page
      await nextButton.click();

      // URL should update with page param
      await expect(page).toHaveURL(/page=2/);

      // Previous button should now be enabled
      const prevButton = page.getByRole('button', { name: /Previous/i });
      await expect(prevButton).toBeEnabled();
    }
  });

  test('IPO card/row is clickable and navigates to detail page', async ({ page }) => {
    // Wait for IPO data to load
    await page.waitForSelector('a[href^="/ipos/"]', { timeout: 5000 });

    // Click on first IPO link
    const firstIPOLink = page.locator('a[href^="/ipos/"]').first();
    const href = await firstIPOLink.getAttribute('href');

    await firstIPOLink.click();

    // Should navigate to IPO detail page
    await expect(page).toHaveURL(new RegExp(href || ''));
  });

  test('empty state displays when no results', async ({ page }) => {
    await waitForHydration(page, SEARCH);
    await page.getByPlaceholder('Search by company name...').fill('NonExistentCompany12345');

    await expect(page.getByRole('heading', { name: 'No Historical IPOs Found' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Clear Filters', exact: true })).toBeVisible();
  });

  test('results count updates with filters', async ({ page }) => {
    await openHistoryFilters(page);
    const before = await shownCount(page);
    await page.getByRole('radio', { name: 'Listed in loss' }).click();

    await expect(page.getByText(/^Showing .*\(filtered\)/)).toBeVisible();
    const after = await shownCount(page);
    expect(after).toBeLessThan(before);
    await expect(historyRows(page)).toHaveCount(Math.min(after, 20));
  });

  test('mobile: filter drawer opens and closes', async ({ page }) => {
    // Set mobile viewport
    await page.setViewportSize({ width: 375, height: 667 });

    // Filter button should be visible on mobile
    const filterButton = page.getByRole('button', { name: /Filters/i });
    await expect(filterButton).toBeVisible();

    // Click to open drawer
    await filterButton.click();

    // Drawer content should be visible
    await expect(page.getByText('Filter Historical IPOs')).toBeVisible();

    // Close drawer (click outside or close button)
    await page.keyboard.press('Escape');

    // Drawer should close
    await expect(page.getByText('Filter Historical IPOs')).not.toBeVisible();
  });

  test('mobile: card view displays correctly', async ({ page }) => {
    // Set mobile viewport
    await page.setViewportSize({ width: 375, height: 667 });

    // Wait for cards to load
    await page.waitForSelector('[class*="space-y-4"]');

    // Cards should be visible
    const cards = page.locator('[class*="hover:shadow-lg"]');
    await expect(cards.first()).toBeVisible();
  });

  test('SEO: meta tags are present', async ({ page }) => {
    await expect(page).toHaveTitle('IPO History - Past IPO Performance | IPODhan');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      'content',
      /historical IPO performance in India/
    );
  });

  test('SEO: structured data is present', async ({ page }) => {
    const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
    const collection = blocks.map((b) => JSON.parse(b)).find((d) => d['@type'] === 'CollectionPage');
    expect(collection?.name).toBe('IPO History - Past IPO Performance');
    expect(collection?.mainEntity?.name).toBe('Historical IPOs');
  });

  test('URL persistence: filters persist on page reload', async ({ page }) => {
    const year = await pickOldestYear(page);
    await page.reload();

    await expect(page).toHaveURL(new RegExp(`year=${year}`));
    await openHistoryFilters(page);
    await expect(page.locator(`button[id="year-${year}"]:visible`)).toBeChecked();
    await expectOnlyYear(page, year);
  });

  test('accessibility: keyboard navigation works', async ({ page }) => {
    // Tab to search input
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');

    // Should be able to type in search
    await page.keyboard.type('Test');

    // Tab to filter controls
    await page.keyboard.press('Tab');

    // Should be able to navigate filters
    const focusedElement = page.locator(':focus');
    await expect(focusedElement).toBeVisible();
  });

  test('performance: page loads within acceptable time', async ({ page }) => {
    const startTime = Date.now();

    await page.goto('/history');
    await page.waitForSelector('h1:has-text("IPO History")');

    const loadTime = Date.now() - startTime;

    // Page should load within 3 seconds
    expect(loadTime).toBeLessThan(3000);
  });
});
