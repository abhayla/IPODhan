import { test, expect, type Page, type TestInfo } from '@playwright/test';

/**
 * Phone layout gate at 360x800 (mobile-first rule, owner 2026-12-12).
 * Runs only in the `phone-360` project. For each key page it asserts:
 *   1. no horizontal page scroll (scrollWidth <= clientWidth)
 *   2. every visible interactive element is at least 44px tall and 44px wide
 * Target is env-driven like production-verification.spec.ts:
 *   PROD_BASE_URL=https://staging.ipodhan.com npx playwright test mobile-layout-360 --project=phone-360
 */

const BASE = (process.env.PROD_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const MIN_TAP = 44;

type Offender = { selector: string; text: string; width: number; height: number };

async function findSmallTapTargets(page: Page): Promise<Offender[]> {
  return page.evaluate((min) => {
    const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=menuitem]';
    const out: { selector: string; text: string; width: number; height: number }[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width >= min && r.height >= min) continue;
      const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean).slice(0, 2).join('.');
      out.push({
        selector: el.tagName.toLowerCase() + (cls ? '.' + cls : ''),
        text: label,
        width: Math.round(r.width),
        height: Math.round(r.height),
      });
    }
    return out;
  }, MIN_TAP);
}

async function checkPage(page: Page, path: string, testInfo: TestInfo) {
  await page.goto(BASE + path, { waitUntil: 'load' });
  // Third-party analytics can keep the network busy forever; settle best-effort.
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  const shot = testInfo.outputPath(`${testInfo.title.replace(/\W+/g, '_')}.png`);
  await page.screenshot({ path: shot, fullPage: true });
  await testInfo.attach('screenshot', { path: shot, contentType: 'image/png' });

  const widths = await page.evaluate(() => ({
    scroll: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    client: document.documentElement.clientWidth,
  }));
  expect.soft(widths.scroll, `horizontal scroll on ${path}: scrollWidth ${widths.scroll} > clientWidth ${widths.client}`).toBeLessThanOrEqual(widths.client);

  const small = await findSmallTapTargets(page);
  const report = small.map((o) => `${o.selector} "${o.text}" ${o.width}x${o.height}`);
  await testInfo.attach('small-tap-targets.txt', { body: `${small.length} below ${MIN_TAP}px on ${path}\n${report.join('\n')}`, contentType: 'text/plain' });
  expect.soft(small, `${small.length} tap targets under ${MIN_TAP}px on ${path}:\n${report.slice(0, 25).join('\n')}`).toEqual([]);
}

test.describe('phone 360x800 layout', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'phone-360', 'phone-360 project only');
  });

  test('home', async ({ page }, testInfo) => {
    await checkPage(page, '/', testInfo);
  });

  test('IPO list', async ({ page }, testInfo) => {
    await checkPage(page, '/mainboard-ipo-listings', testInfo);
  });

  test('IPO detail', async ({ page, request }, testInfo) => {
    const res = await request.get(`${BASE}/api/ipos?limit=100`);
    expect(res.ok(), `GET /api/ipos -> ${res.status()}`).toBeTruthy();
    const ipos: { slug: string; status: string }[] = (await res.json()).data ?? [];
    const pick = ipos.find((i) => i.status === 'OPEN') ?? ipos.find((i) => i.status === 'LISTED') ?? ipos[0];
    expect(pick, 'no IPO returned by /api/ipos to open a detail page').toBeTruthy();
    await checkPage(page, `/ipos/${pick.slug}`, testInfo);
  });
});
