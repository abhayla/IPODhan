/**
 * A30: on production /history, the "Mainboard · Dec 2026" line under a company name ran into the
 * date column at 360 px, the table pushed the page sideways on desktop, and controls were under 44 px.
 */
import { test, expect } from '@playwright/test';

for (const [width, height] of [[360, 800], [768, 1024], [1280, 800]] as const) {
  test(`/history fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/history');
    await page.locator('table tbody tr').first().waitFor();

    const result = await page.evaluate(() => {
      const root = document.documentElement;
      const overlaps = [...document.querySelectorAll('tbody td:first-child')].filter((cell) => {
        const edge = cell.getBoundingClientRect().right;
        return [...cell.querySelectorAll('span span')].some((line) => {
          const range = document.createRange();
          range.selectNodeContents(line);
          const clipped = getComputedStyle(line).overflowX !== 'visible';
          return !clipped && range.getBoundingClientRect().right > edge + 0.5;
        });
      }).length;
      const controls = 'button, input, a[href^="/ipos/"], nav[aria-label="pagination"] a';
      const short = [...document.querySelectorAll(controls)]
        .filter((el) => !el.closest('header, footer, [aria-hidden="true"]'))
        .map((el) => {
          // a checkbox or radio is tapped through its label row
          const target = el.matches('[role="checkbox"], [role="radio"]') ? (document.querySelector(`label[for="${el.id}"]`) ?? el) : el;
          const label = (target.textContent || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim().slice(0, 30);
          return { label, h: target.getBoundingClientRect().height };
        })
        .filter((el) => el.h > 0 && el.h < 43.5);
      return { sideways: root.scrollWidth - root.clientWidth, overlaps, short };
    });

    expect(result.sideways).toBeLessThanOrEqual(0);
    expect(result.overlaps).toBe(0);
    expect(result.short).toEqual([]);
  });
}
