/**
 * E-history-pagination: the number buttons did nothing, and with many pages Previous and Next
 * were cut off on a 360 px phone. Needs more than 7 pages of listed IPOs to show the widest row.
 */
import { test, expect } from '@playwright/test';

for (const [width, height] of [[360, 800], [768, 1024], [1280, 800]] as const) {
  test(`/history pagination at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/history?page=4');
    const nav = page.locator('nav[aria-label="pagination"]');
    await nav.waitFor();

    const offScreen = () =>
      nav.locator('button').evaluateAll((buttons) =>
        buttons
          .map((b) => ({ text: b.textContent?.trim(), r: b.getBoundingClientRect() }))
          .filter(({ r }) => r.left < 0 || r.right > window.innerWidth || r.width < 43.5 || r.height < 43.5)
          .map(({ text, r }) => `${text} ${Math.round(r.left)}-${Math.round(r.right)} h${Math.round(r.height)}`)
      );
    expect(await offScreen()).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    const firstRow = page.locator('table tbody tr').first();
    const before = await firstRow.innerText();
    await nav.getByRole('button', { name: '5', exact: true }).click();
    await expect(page).toHaveURL(/page=5/);
    await expect(nav.locator('button.bg-primary')).toHaveText('5');
    await expect(firstRow).not.toHaveText(before, { useInnerText: true });

    await page.goBack();
    await expect(nav.locator('button.bg-primary')).toHaveText('4');
  });
}
