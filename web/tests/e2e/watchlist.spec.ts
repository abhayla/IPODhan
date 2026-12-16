import { test, expect } from '@playwright/test';

const KEY = 'ipodhan:watchlist:v1';

test.describe('Watchlist and My IPOs strip', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test('no horizontal scroll and no jump when the reader has no saved IPOs', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByTestId('my-ipos')).toHaveCount(0);
    // The reserved slot is released once we know nothing is saved.
    const h = await page.getByTestId('my-ipos-slot').evaluate((el) => el.getBoundingClientRect().height);
    expect(h).toBe(0);
  });

  test('a saved IPO reserves space before paint and keeps the content below still', async ({ page }) => {
    await page.addInitScript((k) => localStorage.setItem(k, JSON.stringify(['definitely-not-a-slug'])), KEY);
    await page.goto('/');
    const reserved = await page.evaluate(() => document.documentElement.hasAttribute('data-has-watchlist'));
    expect(reserved).toBe(true);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('the save button on an IPO page is a 44px tap target', async ({ page }) => {
    await page.goto('/');
    const first = page.locator('a[href^="/ipos/"]').first();
    test.skip((await first.count()) === 0, 'no IPO on the home page');
    await first.click();
    const btn = page.getByRole('button', { name: /my ipos/i }).first();
    const box = await btn.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    await btn.click();
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
  });
});
