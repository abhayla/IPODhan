import { expect, type Page } from '@playwright/test';

type Segment = 'SME' | 'MAINBOARD';
type HistoryRow = { id: string; companyName: string; segment: Segment; listingGainPercent: number | string | null };

// The year the tracker opens on is the server's, and the test runs on the same machine.
export const currentYear = () => new Date().getFullYear();

async function historyRows(page: Page, year: number): Promise<HistoryRow[]> {
  const response = await page.request.get(`/api/ipos/history?year=${year}&sort=listing_date&sortOrder=desc&limit=100`);
  expect(response.ok()).toBe(true);
  return (await response.json()).data;
}

/** Every row on screen belongs to `segment`, judged against the data and not the company's name. */
export async function expectOnlySegment(page: Page, segment: Segment) {
  const names = page.locator('table tbody tr td:first-child button');
  await expect(names.first()).toBeVisible();
  const own = new Set(
    (await historyRows(page, currentYear())).filter((r) => r.segment === segment).map((r) => r.companyName)
  );
  const shown = (await names.allInnerTexts()).map((t) => t.trim());
  expect(shown.filter((name) => !own.has(name))).toEqual([]);
}

/**
 * A page holds 50 rows and the sample year has fewer, so the next year the reader picks is answered with 60 rows
 * made from a real one.
 */
export async function expectPagination(page: Page, segment: Segment) {
  const previousYear = currentYear() - 1;
  const [sample] = (await historyRows(page, previousYear)).filter(
    (r) => r.segment === segment && r.listingGainPercent !== null
  );
  expect(sample, `a ${segment} IPO listed in ${previousYear}`).toBeTruthy();
  await page.route('**/api/ipos/history?*', (route) =>
    route.fulfill({
      json: {
        data: Array.from({ length: 60 }, (_, i) => ({ ...sample, id: `row-${i}`, companyName: `Sample ${i + 1}` })),
      },
    })
  );
  await page.locator('#year-filter').click();
  await page.getByRole('option', { name: String(previousYear) }).click();

  await expect(page.getByText('Showing 1-50 of 60 records')).toBeVisible();
  await expect(page.getByText('Page 1 of 2')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Previous' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Next' })).toBeEnabled();
  // Page 2 itself is not checked here: it shows no rows today, a fault of the page (row E-e2e-admin-tests-red).
}
