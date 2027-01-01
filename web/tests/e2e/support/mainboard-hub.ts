import { expect, type Page } from '@playwright/test';
import { waitForHydration } from './hydration';

export const HUB_SECTIONS = ['upcoming', 'open', 'closed', 'listed'] as const;

/** The six tiles above the tables, each with a value. */
export async function expectHubTiles(page: Page) {
  const labels = ['Total IPOs', 'Open now', 'Upcoming', /^Listed \d{4}$/, 'Avg listing gain', 'Raised (₹ Cr)'];
  for (const label of labels) {
    const name = page.locator('main div.text-xs.truncate', {
      hasText: typeof label === 'string' ? new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) : label,
    });
    await expect(name).toBeVisible();
    await expect(name.locator('xpath=following-sibling::div')).toHaveText(/\d|—/);
  }
}

export async function openHeaderMenu(page: Page, label: string) {
  await waitForHydration(page, 'header nav button');
  await page.getByRole('button', { name: label }).hover();
  await expect(page.getByRole('button', { name: label })).toHaveAttribute('aria-expanded', 'true');
}
