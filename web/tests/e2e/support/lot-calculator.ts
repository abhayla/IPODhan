import { expect, type Page } from '@playwright/test';

export interface OfferedIpo {
  priceRangeMax: number;
  lotSize: number;
  minRetailLots: number | null;
}

export const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** Opens the calculator and picks the first IPO offered, returning the figures it calculates with. */
export async function pickFirstCalculatorIpo(page: Page): Promise<OfferedIpo> {
  const answer = page.waitForResponse('**/api/tools/lot-calculator');
  await page.goto('/tools/lot-calculator');
  const { ipos } = await (await answer).json();
  await page.locator('#ipo-select').click();
  await page.getByRole('option').first().click();
  await expect(page.getByRole('option')).toHaveCount(0);
  return ipos[0];
}

/** The figure printed under one of the three result labels. */
export const resultFigure = (page: Page, label: 'Number of Lots' | 'Total Shares' | 'Total Investment') =>
  page.getByText(label, { exact: true }).locator('xpath=following-sibling::p');

/** Types an amount that buys `lots` whole lots with a little left over, and checks all three figures. */
export async function expectCalculation(page: Page, ipo: OfferedIpo, lots: number, extra = 100) {
  const perLot = ipo.priceRangeMax * ipo.lotSize;
  await page.locator('#investment-amount').fill(String(perLot * lots + extra));
  await expect(resultFigure(page, 'Number of Lots')).toHaveText(String(lots));
  await expect(resultFigure(page, 'Total Shares')).toHaveText((lots * ipo.lotSize).toLocaleString('en-IN'));
  await expect(resultFigure(page, 'Total Investment')).toHaveText(inr(lots * perLot));
}
