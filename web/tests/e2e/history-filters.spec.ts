/**
 * E-history-search-paging / E-history-performance-filter: search, gain/loss filter, sort and page
 * number travel together through paging, reload and a shared link. Needs 2+ pages of matches.
 */
import { test, expect } from '@playwright/test';

const URL = '/history?search=a&performance=Positive&sort=listing_gain&sortOrder=DESC';

test('search, filter and sort survive paging, reload and a shared link', async ({ page }) => {
  await page.goto(URL);
  const rows = page.locator('table tbody tr');
  await expect(rows).toHaveCount(20);
  const nav = page.locator('nav[aria-label="pagination"]');
  await nav.getByRole('button', { name: '2', exact: true }).click();
  for (const part of [/search=a/, /performance=Positive/, /sort=listing_gain/, /page=2/]) await expect(page).toHaveURL(part);
  await expect(nav.locator('button.bg-primary')).toHaveText('2');
  const gains = () => rows.locator('td:nth-child(3)').allInnerTexts();
  await expect.poll(async () => (await gains()).every((g) => parseFloat(g) > 0)).toBe(true);
  const shown = await rows.allInnerTexts();

  await page.reload();
  await expect(nav.locator('button.bg-primary')).toHaveText('2');
  await expect(page.getByPlaceholder('Search by company name...')).toHaveValue('a');
  await expect.poll(() => rows.allInnerTexts()).toEqual(shown);
});
