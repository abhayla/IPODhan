/**
 * E2E Tests: Listing Performance User Journey
 *
 * End-to-end tests for listing performance display (Story 6.3)
 * Coverage: Full user journey from historical IPOs page to detail page
 *
 * Every test must find what it checks: the sample data holds listed IPOs with gains
 * and losses, so finding none is a failure, never a pass.
 */

import { test, expect, type Page } from '@playwright/test';

const PERCENT = 'text=/[+-]\\d+\\.\\d+%/';
// Seeded IPO that has not listed (scripts/ci/release-e2e/seed.dump).
const UPCOMING_SLUG = 'automobile-services';

async function openHistory(page: Page) {
  await page.goto('/history');
  await expect(page.locator('tbody tr a[href^="/ipos/"]').first()).toBeVisible();
}

/** First row of /history that shows a listing gain: its IPO page and the gain it shows. */
async function firstListedRow(page: Page) {
  await openHistory(page);
  // Columns: company, listing date, listing gain %.
  const row = page
    .locator('tbody tr')
    .filter({ has: page.locator('td:nth-child(3)', { hasText: /[+-]\d+\.\d+%/ }) })
    .first();
  const link = row.locator('a[href^="/ipos/"]');
  const href = await link.getAttribute('href');
  expect(href).toBeTruthy();
  const gain = (await row.locator('td:nth-child(3)').innerText()).trim();
  return { link, href: href as string, gain };
}

/** The listing card of an IPO page: the title's header and the card body. */
function listingCard(page: Page) {
  return page.getByText('Listing Details', { exact: true }).locator('../..');
}

/** Every percentage with this sign, with the colour class of the element that shows it. */
async function percentColours(page: Page, sign: '+' | '-') {
  await openHistory(page);
  const pattern = sign === '+' ? 'text=/\\+\\d+\\.\\d+%/' : 'text=/-\\d+\\.\\d+%/';
  return page.locator(pattern).evaluateAll((els) =>
    els.map((el) => ({ text: el.textContent ?? '', classes: Array.from(el.classList) })),
  );
}

test.describe('Listing Performance User Journey', () => {
  test.describe('Historical IPOs Page - Listing Gain Badges', () => {
    test('should display listing gain badges on historical IPO cards', async ({
      page,
    }) => {
      await openHistory(page);

      await expect(page.locator(PERCENT).first()).toBeVisible();
    });

    // /history is a table and no page renders a listed IPO card, so there is no border to check.
    test.fixme('should display color-coded borders on listed IPO cards', async () => {});
  });

  test.describe('IPO Detail Page - Listing Performance Section', () => {
    test('should display listing performance section for listed IPO', async ({
      page,
    }) => {
      const { href } = await firstListedRow(page);
      await page.goto(href);

      const card = listingCard(page);
      await expect(card).toBeVisible();
      for (const label of ['Issue Price', 'Listing Price', 'Listing Gain/Loss', 'Open', 'Close']) {
        await expect(card.getByText(label, { exact: true })).toBeVisible();
      }
    });

    // SectorAverageComparison is imported by the IPO page but never rendered.
    test.fixme('should display sector average comparison for listed IPO', async () => {});

    test('should NOT display listing performance for non-listed IPO', async ({
      page,
    }) => {
      const response = await page.goto(`/ipos/${UPCOMING_SLUG}`);

      // The page itself must be there, or the absence below proves nothing.
      expect(response?.status()).toBe(200);
      await expect(page.getByRole('heading', { level: 1 })).toContainText(/Automobile Services/i);

      await expect(page.getByText('Listing Details', { exact: true })).toHaveCount(0);
    });
  });

  test.describe('Full User Journey', () => {
    test('should navigate from history page to detail page and see consistent data', async ({
      page,
    }) => {
      const { link, href, gain } = await firstListedRow(page);

      await link.click();
      await expect(page).toHaveURL(new RegExp(`${href}$`));

      const card = listingCard(page);
      await expect(card).toBeVisible();
      await expect(card.getByText(gain, { exact: true })).toBeVisible();
    });
  });

  test.describe('Mobile Responsiveness', () => {
    test.use({ viewport: { width: 375, height: 667 } }); // iPhone SE size

    test('should display listing badge correctly on mobile', async ({ page }) => {
      await openHistory(page);

      const firstBadge = page.locator(PERCENT).first();
      await expect(firstBadge).toBeVisible();

      const boundingBox = await firstBadge.boundingBox();
      expect(boundingBox?.width).toBeGreaterThan(30); // Min readable width
    });

    test('should display listing performance section responsively on mobile', async ({
      page,
    }) => {
      const { href } = await firstListedRow(page);
      await page.goto(href);

      const card = listingCard(page);
      await expect(card.getByText('Issue Price', { exact: true })).toBeVisible();
      await expect(card.getByText('Listing Gain/Loss', { exact: true })).toBeVisible();

      // The card fits the phone: nothing of it is cut off at the side.
      const boundingBox = await card.boundingBox();
      expect(boundingBox).toBeTruthy();
      expect(boundingBox!.x + boundingBox!.width).toBeLessThanOrEqual(375);
    });
  });

  test.describe('Color Coding Verification', () => {
    test('should display green color for positive gains', async ({ page }) => {
      const gains = await percentColours(page, '+');

      expect(gains.length).toBeGreaterThan(0);
      expect(gains.filter((g) => !g.classes.includes('text-green-600'))).toEqual([]);
    });

    test('should display red color for negative losses', async ({ page }) => {
      const losses = await percentColours(page, '-');

      expect(losses.length).toBeGreaterThan(0);
      expect(losses.filter((l) => !l.classes.includes('text-red-600'))).toEqual([]);
    });
  });
});
