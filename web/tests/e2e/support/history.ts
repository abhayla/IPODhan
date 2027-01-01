import { expect, type Page } from '@playwright/test';
import { waitForHydration } from './hydration';

export const SEARCH = 'input[placeholder="Search by company name..."]';

/** On narrow screens the same filters sit in a drawer. */
export async function openHistoryFilters(page: Page) {
  await waitForHydration(page, SEARCH);
  if ((page.viewportSize()?.width ?? 1280) < 1024) {
    await page.getByRole('button', { name: /Filters/i }).click();
  }
}

/** The years come from the stored listing dates; take the oldest one offered. */
export async function pickOldestYear(page: Page): Promise<string> {
  await openHistoryFilters(page);
  const boxes = page.locator('button[role="checkbox"][id^="year-"]:visible');
  const id = await boxes.last().getAttribute('id');
  const year = id!.replace('year-', '');
  expect(year).toMatch(/^\d{4}$/);
  await boxes.last().click();
  await expect(page).toHaveURL(new RegExp(`year=${year}`));
  return year;
}

export const historyRows = (page: Page) => page.locator('table tbody tr');

export async function shownCount(page: Page): Promise<number> {
  const text = await page.getByText(/^Showing [\d,]+ IPOs?/).innerText();
  return Number(text.match(/[\d,]+/)![0].replace(/,/g, ''));
}

/** Every row's listing date is in the year, and the count says how many there are. */
export async function expectOnlyYear(page: Page, year: string) {
  await expect(page.getByText(/^Showing .*\(filtered\)/)).toBeVisible();
  const total = await shownCount(page);
  expect(total).toBeGreaterThan(0);
  await expect(historyRows(page)).toHaveCount(Math.min(total, 20));
  for (const date of await historyRows(page).locator('td:nth-child(2)').allInnerTexts()) {
    expect(date).toContain(year);
  }
}

export async function listingDates(page: Page): Promise<number[]> {
  const cells = await historyRows(page).locator('td:nth-child(2)').allInnerTexts();
  return cells.map((c) => Date.parse(c));
}

export async function listingGains(page: Page): Promise<number[]> {
  const cells = await historyRows(page).locator('td:nth-child(3)').allInnerTexts();
  return cells.filter((c) => c.includes('%')).map((c) => parseFloat(c.replace(/[^\d.+-]/g, '')));
}
