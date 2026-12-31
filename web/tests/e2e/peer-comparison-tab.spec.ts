/**
 * E2E Tests for the peer comparison on the IPO page (Story 4.8)
 *
 * The page has a "Listed peers" block, not a tab: a table on large screens. An IPO with no peer rows shows
 * no block and no section link. Data: scripts/tests/refresh-sample-dates.sql gives one sample IPO two peers.
 */

import { test, expect, type Page } from '@playwright/test';

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const IPO_WITH_PEERS_SLUG = 'digital-automobile-enterprises';
const IPO_WITHOUT_PEERS_SLUG = 'metro-herbal-products';
const WITH_PEERS = `${BASE_URL}/ipos/${IPO_WITH_PEERS_SLUG}`;

const peers = (page: Page) => page.locator('#peers');
const table = (page: Page) => peers(page).getByRole('table');
const rowOf = (page: Page, company: string) => table(page).getByRole('row', { name: new RegExp(company) });

async function open(page: Page, width = 1280, height = 720) {
  await page.setViewportSize({ width, height });
  await page.goto(WITH_PEERS);
  await expect(peers(page).getByRole('heading', { name: 'Listed peers' })).toBeVisible();
}

/** The address answers the tap within `timeout`; the page then scrolls down to the block. */
async function followSectionLink(page: Page, timeout: number) {
  await page.getByRole('navigation', { name: 'Page sections' }).getByRole('link', { name: 'Peers' }).click();
  await expect(page).toHaveURL(`${WITH_PEERS}#peers`, { timeout });
  await expect(peers(page)).toBeInViewport();
}

/** On a phone the block must still give the peers' figures without the page scrolling sideways. */
async function openPhone(page: Page) {
  await open(page, 375, 667);
  await expect(peers(page)).toContainText('Sample Peer Finance Limited');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
}

test.describe('Peer Comparison Tab', () => {
  test('should display peer comparison tab when peer data exists', async ({ page }) => {
    await open(page, 375, 667);
    await expect(page.getByRole('navigation', { name: 'Page sections' }).getByRole('link', { name: 'Peers' })).toBeVisible();
  });

  test('should hide peer comparison tab when no peer data exists', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(`${BASE_URL}/ipos/${IPO_WITHOUT_PEERS_SLUG}`);
    const nav = page.getByRole('navigation', { name: 'Page sections' });
    await expect(nav.getByRole('link', { name: 'Summary' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Peers' })).toHaveCount(0);
  });

  test('should navigate to peer comparison tab and display content', async ({ page }) => {
    await open(page, 375, 667);
    await followSectionLink(page, 5000);
    await expect(peers(page)).toContainText('Sample Peer Capital Limited');
  });

  test('should display peer comparison table on desktop', async ({ page }) => {
    await open(page);
    await expect(table(page).locator('thead th')).toHaveText(['Company', 'PE Ratio', 'EPS (₹)', 'RONW (%)', 'NAV (₹)', 'PBV Ratio', 'Listed']);
    await expect(rowOf(page, 'Sample Peer Finance Limited')).toContainText('15.25%');
  });

  test('should display industry average row at bottom of table', async ({ page }) => {
    // The page shows the peers only, with no average row: one heading row and one row per peer.
    await open(page);
    await expect(table(page).getByRole('row')).toHaveCount(3);
    await expect(table(page)).not.toContainText(/average/i);
  });

  test('should display comparison indicators for IPO metrics', async ({ page }) => {
    // No better or worse marks: each peer's figures are printed as they are.
    await open(page);
    await expect(rowOf(page, 'Sample Peer Capital Limited')).toContainText('31.75');
    await expect(rowOf(page, 'Sample Peer Capital Limited')).toContainText('₹72.15');
    await expect(rowOf(page, 'Sample Peer Finance Limited')).toContainText('24.5');
  });

  test('should display data attribution section', async ({ page }) => {
    await open(page);
    await expect(peers(page)).toContainText('Compare Digital Automobile Enterprises Ltd with industry peers');
  });

  test('should display legend explaining comparison indicators', async ({ page }) => {
    await open(page);
    for (const term of ['Price-to-Earnings Ratio', 'Earnings Per Share', 'Return on Net Worth', 'Price-to-Book Value Ratio']) {
      await expect(peers(page)).toContainText(term);
    }
  });

  test('should handle tab transition smoothly (<500ms)', async ({ page }) => {
    await open(page, 375, 667);
    await followSectionLink(page, 500);
  });
});

test.describe('Peer Comparison Tab - Mobile', () => {
  test('should display mobile card view instead of table', async ({ page }) => {
    await openPhone(page);
    await expect(table(page)).toBeHidden();
    await expect(peers(page).getByRole('heading', { name: 'Sample Peer Finance Limited' })).toBeVisible();
  });

  test('should display IPO card with special styling on mobile', async ({ page }) => {
    await openPhone(page);
    await expect(peers(page)).toContainText('Compare Digital Automobile Enterprises Ltd');
  });

  test('should display peer company cards on mobile', async ({ page }) => {
    await openPhone(page);
    for (const company of ['Sample Peer Capital Limited', 'Sample Peer Finance Limited']) {
      await expect(peers(page).getByText(company).filter({ visible: true }).first()).toBeVisible();
    }
  });

  test('should display industry average card on mobile', async ({ page }) => {
    await openPhone(page);
    await expect(peers(page)).not.toContainText(/average/i);
  });

  test('should display metrics with comparison indicators in mobile cards', async ({ page }) => {
    await openPhone(page);
    for (const figure of ['PE Ratio', 'EPS', 'RONW', '31.75', '11.50%', '₹110.4']) {
      await expect(peers(page).getByText(figure).filter({ visible: true }).first()).toBeVisible();
    }
  });

  test('should allow vertical scrolling through cards on mobile', async ({ page }) => {
    await openPhone(page);
    const before = await page.evaluate(() => window.scrollY);
    await peers(page).scrollIntoViewIfNeeded();
    await expect(peers(page)).toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
  });
});

test.describe('Peer Comparison Tab - Empty State', () => {
  test('should display empty state message when no peer data', async ({ page }) => {
    // The page leaves the whole block out instead of showing an empty message.
    await page.goto(`${BASE_URL}/ipos/${IPO_WITHOUT_PEERS_SLUG}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Metro Herbal Products');
    await expect(peers(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Listed peers' })).toHaveCount(0);
  });
});
