import { test, expect, type Page } from '@playwright/test';

/**
 * IPO page vs approved mockup v2: computed type and spacing sizes (owner, 21 Dec 2026).
 * The tokens below are read from the mockup's own CSS (.c, .c h3, .steps, table), so a section that
 * drifts back to old shadcn sizes (16px step titles, 18-20px card headings, 24px card padding) fails here.
 * Target is env-driven like mobile-layout-360.spec.ts:
 *   PROD_BASE_URL=https://staging.ipodhan.com IPO_SLUG=harit-industries npx playwright test ipo-page-mockup-sizes --project=chromium
 */

const BASE = (process.env.PROD_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const SLUG = process.env.IPO_SLUG || 'harit-industries';

export const MOCKUP = {
  cardTitle: { fontSize: '13px', fontWeight: '600' },
  cardPadding: { top: 14, side: 16 },
  cardRadius: '12px',
  step: { fontSize: '13px', labelWeight: '600', rowGap: 16 },
  todayPill: { fontSize: '10px', fontWeight: '700' },
  tableHead: { fontSize: '11px', fontWeight: '600' },
  tableCell: { fontSize: '13px' },
} as const;

/** Card headings that exist on every IPO page that has the block; a block with no data is skipped. */
const CARD_HEADINGS = [
  'Valuation at the price band',
  'Financial Performance',
  'Financial statements from the offer document',
  'Issue reservation',
  'Objects of the Issue',
  'Company contact',
  'Anchor investors',
  'Promoter Holding Pattern',
  'Summary',
  'IPO details',
  'IPO timetable',
  'Listed peers',
  'Questions about this IPO',
  'Documents',
  'Registered Office',
];

async function open(page: Page) {
  await page.goto(`${BASE}/ipos/${SLUG}`, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
}

for (const [name, width, height] of [
  ['phone 360', 360, 800],
  ['tablet 768', 768, 1024],
  ['desktop 1280', 1280, 900],
] as const) {
  test.describe(`IPO page sizes match mockup at ${name}`, () => {
    test.use({ viewport: { width, height } });

    test('every card heading and card box uses the mockup tokens', async ({ page }) => {
      await open(page);
      const rows = await page.evaluate((titles) => {
        const out: { title: string; fontSize: string; fontWeight: string; padTop: number; padSide: number | null; radius: string }[] = [];
        for (const h of Array.from(document.querySelectorAll<HTMLElement>('main h2, main h3, main [data-slot="card-title"]'))) {
          const title = (h.textContent || '').trim();
          if (!titles.includes(title)) continue;
          const hs = getComputedStyle(h);
          let card: HTMLElement | null = h.parentElement;
          while (card && !(parseFloat(getComputedStyle(card).borderTopWidth) > 0 && getComputedStyle(card).borderRadius !== '0px')) {
            card = card.parentElement;
          }
          if (!card) continue;
          const cs = getComputedStyle(card);
          out.push({
            title,
            fontSize: hs.fontSize,
            fontWeight: hs.fontWeight,
            padTop: parseFloat(cs.paddingTop),
            // shadcn cards (data-slot=card) pad their header and content, not the card box
            padSide: h.getAttribute('data-slot') === 'card-title' || card.getAttribute('data-slot') === 'card' ? null : parseFloat(cs.paddingLeft),
            radius: cs.borderRadius,
          });
        }
        return out;
      }, CARD_HEADINGS);

      expect(rows.length, 'at least the summary and timetable cards are on the page').toBeGreaterThanOrEqual(2);
      for (const r of rows) {
        expect(r.fontSize, `${r.title} heading size`).toBe(MOCKUP.cardTitle.fontSize);
        expect(r.fontWeight, `${r.title} heading weight`).toBe(MOCKUP.cardTitle.fontWeight);
        expect(r.padTop, `${r.title} card top padding`).toBe(MOCKUP.cardPadding.top);
        if (r.padSide !== null) expect(r.padSide, `${r.title} card side padding`).toBe(MOCKUP.cardPadding.side);
        expect(r.radius, `${r.title} card radius`).toBe(MOCKUP.cardRadius);
      }
    });

    test('timetable steps use the mockup stepper sizes', async ({ page }) => {
      await open(page);
      const steps = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('#timetable [data-step]')).map((li) => {
          const b = li.querySelector('b');
          const span = li.querySelector(':scope > span');
          return {
            label: b ? getComputedStyle(b).fontSize : 'no <b> label',
            labelWeight: b ? getComputedStyle(b).fontWeight : 'no <b> label',
            date: span ? getComputedStyle(span).fontSize : '13px',
            height: li.getBoundingClientRect().height,
          };
        })
      );
      expect(steps.length).toBeGreaterThanOrEqual(3);
      for (const s of steps) {
        expect(s.label).toBe(MOCKUP.step.fontSize);
        expect(s.labelWeight).toBe(MOCKUP.step.labelWeight);
        expect(s.date).toBe(MOCKUP.step.fontSize);
        // vertical stepper row: two 13px lines plus 16px gap is about 54px; the old widget was 88px
        if (width < 600) expect(s.height).toBeLessThanOrEqual(60);
      }
      const hasHScroll = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(hasHScroll, 'no horizontal page scroll').toBe(false);
    });

    test('the Today step, when shown, uses the mockup pill sizes', async ({ page }) => {
      await open(page);
      const today = await page.evaluate(() => {
        const pill = document.querySelector<HTMLElement>('#timetable [data-step="today"] .ds-today');
        return pill ? { size: getComputedStyle(pill).fontSize, weight: getComputedStyle(pill).fontWeight } : null;
      });
      test.skip(!today, 'today is not between two dated steps for this IPO');
      expect(today!.size).toBe(MOCKUP.todayPill.fontSize);
      expect(today!.weight).toBe(MOCKUP.todayPill.fontWeight);
    });

    test('every visible data table uses the mockup table sizes', async ({ page }) => {
      await open(page);
      const tables = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('main table'))
          .filter((t) => t.offsetParent && t.querySelector('th') && t.querySelector('td'))
          .map((t) => {
            const th = getComputedStyle(t.querySelector('th') as HTMLElement);
            const td = getComputedStyle(t.querySelector('td') as HTMLElement);
            return { th: th.fontSize, thWeight: th.fontWeight, td: td.fontSize, cls: t.className.slice(0, 40) };
          })
      );
      test.skip(tables.length === 0, 'no visible data table at this width');
      for (const t of tables) {
        expect(t.th, `table "${t.cls}" head size`).toBe(MOCKUP.tableHead.fontSize);
        expect(t.thWeight, `table "${t.cls}" head weight`).toBe(MOCKUP.tableHead.fontWeight);
        expect(t.td, `table "${t.cls}" cell size`).toBe(MOCKUP.tableCell.fontSize);
      }
    });
  });
}
