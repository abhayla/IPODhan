import { expect, type Page } from '@playwright/test';

export const selector = (page: Page) => page.getByRole('combobox');
export const removeButtons = (page: Page) => page.getByRole('button', { name: /^Remove / });
export const counter = (page: Page, n: number) => page.getByText(`${n} / 3 selected`);

const selectedNames = async (page: Page) =>
  (await removeButtons(page).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? '')))
    .map((label) => label.replace(/^Remove /, ''));

/** A first visit arrives with two IPOs already chosen; clear them to start from none. */
export async function openCompareEmpty(page: Page): Promise<string[]> {
  await page.goto('/tools/compare');
  await expect(counter(page, 2)).toBeVisible();
  await expect(removeButtons(page)).toHaveCount(2);
  const seeded = await selectedNames(page);
  await page.getByRole('button', { name: 'Clear All' }).click();
  await expect(counter(page, 0)).toBeVisible();
  return seeded;
}

/** Picks the named IPO, or the first one offered, and returns its name. */
export async function pickIpo(page: Page, name?: string): Promise<string> {
  const before = await removeButtons(page).count();
  await selector(page).click();
  const option = name
    ? page.getByRole('option').filter({ hasText: name })
    : page.getByRole('option').first();
  const picked = (await option.locator('span.font-medium').innerText()).trim();
  await option.click();
  await expect(removeButtons(page)).toHaveCount(before + 1);
  return picked;
}
