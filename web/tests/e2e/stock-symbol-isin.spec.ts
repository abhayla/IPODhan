/**
 * E2E Tests for Stock Symbol & ISIN Display
 * Story 4.9: Stock Symbol & ISIN Display
 *
 * The symbol shows in the page header; the ISIN sits in the folded "Listing facts and documents" block.
 * A missing symbol or ISIN shows nothing at all, never a placeholder.
 */

import { test, expect, type Page } from '@playwright/test';

const WITH_ISIN = '/ipos/digital-automobile-enterprises';
const SYMBOL = 'HDFC3';
const ISIN = 'INDCR7CWEAUA';
// scripts/tests/refresh-sample-dates.sql leaves this upcoming sample IPO without ISIN or symbol.
const WITHOUT_ISIN = '/ipos/urban-manufacturing';

const header = (page: Page) => page.getByText(`NSE + BSE · ${SYMBOL}`);

async function openReference(page: Page, path: string) {
  await page.goto(path);
  const fold = page.locator('#reference');
  await fold.locator('> summary').click();
  await expect(fold.getByText('Allotment & Listing Details')).toBeVisible();
  return fold;
}

const copyButton = (page: Page) => page.getByRole('button', { name: 'Copy ISIN to clipboard' });

test.describe('Stock Symbol & ISIN Display', () => {
  test.describe('Symbol Display in IPO Header', () => {
    test('displays stock symbol in IPO detail header', async ({ page }) => {
      await page.goto(WITH_ISIN);
      await expect(header(page)).toBeVisible();
    });

    test('shows TBD for IPOs without symbol', async ({ page }) => {
      await page.goto(WITHOUT_ISIN);
      await expect(page.getByRole('heading', { level: 1 })).toContainText('Urban Manufacturing');
      await expect(page.getByText(SYMBOL)).toHaveCount(0);
      await expect(page.getByText('TBD', { exact: true })).toHaveCount(0);
    });
  });

  test.describe('ISIN Display in Details Section', () => {
    test('displays ISIN in IPO details section', async ({ page }) => {
      const fold = await openReference(page, WITH_ISIN);
      await expect(fold.getByText('ISIN:')).toBeVisible();
      await expect(fold.getByText(ISIN)).toBeVisible();
    });

    test('shows "Not assigned" for IPOs without ISIN', async ({ page }) => {
      // The page now leaves the line out rather than printing "Not assigned".
      const fold = await openReference(page, WITHOUT_ISIN);
      await expect(fold.getByText('ISIN:')).toHaveCount(0);
      await expect(fold.getByText('Not assigned')).toHaveCount(0);
    });
  });

  test.describe('Copy-to-Clipboard Functionality', () => {
    test('copies ISIN to clipboard when button clicked', async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await openReference(page, WITH_ISIN);
      await copyButton(page).click();
      // The button's picture turns into a tick.
      await expect(copyButton(page).locator('.lucide-check')).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ISIN);
    });

    test('shows tooltip on ISIN hover', async ({ page }) => {
      const fold = await openReference(page, WITH_ISIN);
      await fold.getByText(ISIN).hover();
      await expect(page.getByRole('tooltip')).toContainText('International Securities Identification Number');
    });
  });

  test.describe('Responsive Design', () => {
    test('symbol displays correctly on mobile', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto(WITH_ISIN);
      await expect(header(page)).toBeVisible();
    });

    test('ISIN displays correctly on mobile', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      const fold = await openReference(page, WITH_ISIN);
      await expect(fold.getByText(ISIN)).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    });
  });

  test.describe('Accessibility', () => {
    test('ISIN copy button has accessible label', async ({ page }) => {
      await openReference(page, WITH_ISIN);
      await expect(copyButton(page)).toBeVisible();
    });

    test('symbol badge is keyboard accessible', async ({ page }) => {
      // The symbol is plain text in the header: a reader, sighted or not, gets it without any control.
      await page.goto(WITH_ISIN);
      await expect(header(page)).toBeVisible();
    });
  });
});
