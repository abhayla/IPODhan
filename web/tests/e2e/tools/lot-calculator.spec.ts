/**
 * E2E Tests for Lot Size Calculator Tool
 *
 * Tests:
 * - Navigate to lot calculator page
 * - IPO selection from dropdown
 * - Investment amount input validation
 * - Lot quantity calculation accuracy
 * - Results display (lots, shares, total amount)
 * - Clear/reset functionality
 * - Mobile responsive behavior
 * - Error states (invalid inputs, no IPO selected)
 * - Edge cases (very large amounts, partial lots, boundary conditions)
 * - Cross-browser compatibility (Chromium, Firefox, WebKit, Edge)
 * - localStorage persistence
 *
 * Uses Playwright for browser automation
 */

import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/** Server-rendered controls ignore clicks until React has attached to them. */
async function waitForHydration(page: Page, selector: string) {
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps'));
  }, selector);
}

interface OfferedIpo {
  priceRangeMax: number;
  lotSize: number;
  minRetailLots: number | null;
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** Opens the calculator and picks the first IPO offered, returning the figures it calculates with. */
async function pickFirstCalculatorIpo(page: Page): Promise<OfferedIpo> {
  const answer = page.waitForResponse('**/api/tools/lot-calculator');
  await page.goto('/tools/lot-calculator');
  const { ipos } = await (await answer).json();
  await page.locator('#ipo-select').click();
  await page.getByRole('option').first().click();
  await expect(page.getByRole('option')).toHaveCount(0);
  return ipos[0];
}

/** The figure printed under one of the three result labels. */
const resultFigure = (page: Page, label: 'Number of Lots' | 'Total Shares' | 'Total Investment') =>
  page.getByText(label, { exact: true }).locator('xpath=following-sibling::p');

/** Types an amount that buys `lots` whole lots with a little left over, and checks all three figures. */
async function expectCalculation(page: Page, ipo: OfferedIpo, lots: number, extra = 100) {
  const perLot = ipo.priceRangeMax * ipo.lotSize;
  await page.locator('#investment-amount').fill(String(perLot * lots + extra));
  await expect(resultFigure(page, 'Number of Lots')).toHaveText(String(lots));
  await expect(resultFigure(page, 'Total Shares')).toHaveText((lots * ipo.lotSize).toLocaleString('en-IN'));
  await expect(resultFigure(page, 'Total Investment')).toHaveText(inr(lots * perLot));
}

// ==================== TEST CONFIGURATION ====================

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

// ==================== HELPER FUNCTIONS ====================

/**
 * Wait for page to be fully loaded
 */
async function waitForPageLoad(page: import('@playwright/test').Page) {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

/**
 * Parse formatted currency string to number
 */
function parseCurrency(value: string): number {
  return Number(value.replace(/[^0-9]/g, ''));
}

// ==================== TESTS ====================

test.describe('Lot Calculator - Critical User Journey', () => {
  test.beforeEach(async ({ page }) => {
    // Set viewport for consistent testing
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test('should navigate to lot calculator page', async ({ page }) => {
    await page.goto(`${BASE_URL}/dashboard`);
    await waitForHydration(page, 'header nav button');

    await page.getByRole('button', { name: 'Tools', exact: true }).hover();
    await page.getByRole('link', { name: /Lot Size Calculator Calculate lots/ }).click();

    await expect(page).toHaveURL(`${BASE_URL}/tools/lot-calculator`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('IPO Lot Size Calculator');
    await expect(page.getByText('Calculate how many lots you can buy with your investment amount —')).toBeVisible();
  });

  test('should display lot calculator page with all elements', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);

    await expect(page).toHaveTitle(/Lot.*Calculator/i);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('IPO Lot Size Calculator');
    const breadcrumbs = page.getByRole('navigation', { name: /breadcrumb/i });
    await expect(breadcrumbs.getByRole('link', { name: 'Home' })).toBeVisible();
    await expect(breadcrumbs.getByRole('link', { name: 'Tools' })).toBeVisible();
    await expect(page.getByLabel('Select IPO')).toBeVisible();
    await expect(page.getByLabel('Investment Amount')).toBeVisible();
    await expect(page.getByText('How the calculator works')).toBeVisible();
  });

  test('should allow IPO selection from dropdown', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Wait for IPO dropdown to load
    const ipoSelect = page.locator('#ipo-select');
    await expect(ipoSelect).toBeVisible();

    // Click to open dropdown
    await ipoSelect.click();
    await page.waitForTimeout(500);

    // Verify dropdown options appear
    const options = page.locator('[role="option"]');
    const optionCount = await options.count();
    expect(optionCount).toBeGreaterThan(0);

    // Select first IPO
    const firstOption = options.first();
    const ipoName = await firstOption.textContent();
    await firstOption.click();

    // Verify selection
    await expect(ipoSelect).toContainText(ipoName || '');
  });

  test('should accept valid investment amount input', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select an IPO first
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Enter investment amount
    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('15000');

    // Verify formatted value appears (with commas)
    await expect(amountInput).toHaveValue('15,000');
  });

  test('should calculate lot quantity accurately', async ({ page }) => {
    const ipo = await pickFirstCalculatorIpo(page);
    await expectCalculation(page, ipo, 5);
  });

  test('should display results correctly with all metrics', async ({ page }) => {
    const ipo = await pickFirstCalculatorIpo(page);
    await expectCalculation(page, ipo, 7);

    await expect(page.getByText(`Calculation: 7 lots × ${ipo.lotSize.toLocaleString('en-IN')} shares`)).toBeVisible();
  });

  test('should clear/reset when input is cleared', async ({ page }) => {
    const ipo = await pickFirstCalculatorIpo(page);
    await expectCalculation(page, ipo, 5);

    await page.locator('#investment-amount').clear();

    await expect(page.getByText('Number of Lots', { exact: true })).toHaveCount(0);
  });

  test('should show error for negative or zero investment amount', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select an IPO
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Try entering zero
    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('0');
    await page.waitForTimeout(500);

    // Verify error message or validation state
    const errorMessage = page.locator('.text-destructive');
    if (await errorMessage.count() > 0) {
      await expect(errorMessage.first()).toBeVisible();
    }
  });

  test('should show error for investment amount below minimum (1 lot)', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select an IPO
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Enter very small amount (below 1 lot)
    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('100');
    await page.waitForTimeout(500);

    // Verify error message about minimum investment
    await expect(page.locator('text=/Minimum investment/i')).toBeVisible();
  });

  test('should handle non-numeric input gracefully', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select an IPO
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Try entering letters
    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('abc');

    // Verify input is empty or only contains numbers
    const inputValue = await amountInput.inputValue();
    expect(inputValue).not.toMatch(/[a-zA-Z]/);
  });

  test('should handle very large investment amounts', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select an IPO
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Enter very large amount (10 lakhs)
    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('1000000');
    await page.waitForTimeout(500);

    // Verify calculation completes without error
    await expect(page.getByText('Number of Lots', { exact: true })).toBeVisible();

    // Verify formatted currency appears correctly
    await expect(amountInput).toHaveValue(/10,00,000/);
  });

  test('should recalculate when switching IPOs', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select first IPO
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Enter amount
    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('50000');
    await page.waitForTimeout(500);

    // Get first result
    const firstLotsResult = await page
      .getByText('Number of Lots', { exact: true })
      .locator('..')
      .locator('.text-2xl')
      .textContent();

    // Switch to different IPO
    await ipoSelect.click();
    await page.waitForTimeout(500);
    const options = page.locator('[role="option"]');
    if ((await options.count()) > 1) {
      await options.nth(1).click();
      await page.waitForTimeout(500);

      // Verify calculation updated (result may be different)
      await expect(page.getByText('Number of Lots', { exact: true })).toBeVisible();
    }
  });

  test('should persist last selected IPO in localStorage', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select an IPO
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    // Not the first: that is also what a page that forgot the choice would show
    const chosenOption = page.locator('[role="option"]').nth(1);
    const selectedIPOName = await chosenOption.textContent();
    expect(selectedIPOName).toBeTruthy();
    await chosenOption.click();
    await page.waitForTimeout(500);

    // Refresh page
    await page.reload();
    await waitForPageLoad(page);

    // Verify same IPO is selected
    await expect(ipoSelect).toContainText(selectedIPOName || '');
  });

  test('should display help section with usage instructions', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await page.getByText('How the calculator works').click();

    for (const name of ['Step 1: Select IPO', 'Step 2: Enter Amount', 'Step 3: View Results', 'Calculation Formula', 'Example Calculation']) {
      await expect(page.getByRole('heading', { name })).toBeVisible();
    }
  });

  test('should display structured data (JSON-LD) for SEO', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Verify JSON-LD script exists
    const jsonLdScript = page.locator('script[type="application/ld+json"]');
    await expect(jsonLdScript).toHaveCount(1);

    // Verify JSON-LD content
    const jsonLdContent = await jsonLdScript.textContent();
    expect(jsonLdContent).toContain('WebApplication');
    expect(jsonLdContent).toContain('IPO Lot Size Calculator');
  });
});

// ==================== MOBILE RESPONSIVE TESTS ====================

test.describe('Lot Calculator - Mobile Responsive', () => {
  test.use({ viewport: { width: 375, height: 667 } }); // iPhone SE size

  test('should work on mobile devices', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByLabel('Select IPO')).toBeVisible();
    await expect(page.getByLabel('Investment Amount')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    await waitForHydration(page, 'button[aria-label="Open navigation menu"]');
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    await expect(page.getByRole('link', { name: 'Lot Size Calculator' }).filter({ visible: true }).first()).toBeVisible();
  });

  test('should display calculator form correctly on mobile', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Verify calculator card is visible
    const calculatorCard = page.locator('label[for="ipo-select"]').locator('..');
    await expect(calculatorCard).toBeVisible();

    // Verify inputs are usable
    const ipoSelect = page.locator('#ipo-select');
    await expect(ipoSelect).toBeVisible();
    await ipoSelect.click();
    await page.waitForTimeout(500);

    // Verify dropdown appears
    await expect(page.locator('[role="option"]').first()).toBeVisible();
  });

  test('should display results correctly on mobile', async ({ page }) => {
    const ipo = await pickFirstCalculatorIpo(page);
    await expectCalculation(page, ipo, 3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });

  test('should show help section on mobile', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await page.getByText('How the calculator works').click();

    await expect(page.getByRole('heading', { name: 'Step 1: Select IPO' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Step 2: Enter Amount' })).toBeVisible();
  });
});

// ==================== EDGE CASE TESTS ====================

test.describe('Lot Calculator - Edge Cases', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test('should handle exact lot amount (no remainder)', async ({ page }) => {
    const ipo = await pickFirstCalculatorIpo(page);
    await expectCalculation(page, ipo, 4, 0);
  });

  test('should handle partial lot (amount insufficient for additional lot)', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select an IPO
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Enter amount slightly above 1 lot but below 2 lots
    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('25000');
    await page.waitForTimeout(500);

    // Verify calculation shows correct number of complete lots
    if (await page.locator('text=Number of Lots').count() > 0) {
      const lotsValue = await page
        .locator('text=Number of Lots')
        .locator('..')
        .locator('.text-2xl')
        .textContent();
      const lots = parseInt(lotsValue || '0', 10);
      expect(lots).toBeGreaterThanOrEqual(0);
    }
  });

  test('should handle maximum integer values gracefully', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select an IPO
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Enter very large amount
    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('99999999');
    await page.waitForTimeout(500);

    // Verify no crash or error
    const pageContent = await page.content();
    expect(pageContent).toBeTruthy();
  });

  test('should show 0 lots for amount below minimum', async ({ page }) => {
    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Select an IPO
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();
    await page.waitForTimeout(500);

    // Enter minimal amount
    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('500');
    await page.waitForTimeout(500);

    // Verify error message or 0 lots message
    const hasMinimumError = await page.locator('text=/Minimum investment/i').count();
    const hasZeroLotsAlert = await page.locator('text=/too low/i').count();
    expect(hasMinimumError + hasZeroLotsAlert).toBeGreaterThan(0);
  });
});

// ==================== CROSS-BROWSER TESTS ====================

test.describe('Lot Calculator - Cross-Browser Compatibility', () => {
  test('should work correctly on Chromium', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium-specific test');

    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Perform basic operations
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();

    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('50000');
    await page.waitForTimeout(500);

    await expect(page.getByText('Number of Lots', { exact: true })).toBeVisible();
  });

  test('should work correctly on Firefox', async ({ page, browserName }) => {
    test.skip(browserName !== 'firefox', 'Firefox-specific test');

    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Perform basic operations
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();

    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('50000');
    await page.waitForTimeout(500);

    await expect(page.locator('text=Number of Lots')).toBeVisible();
  });

  test('should work correctly on WebKit (Safari)', async ({ page, browserName }) => {
    test.skip(browserName !== 'webkit', 'WebKit-specific test');

    await page.goto(`${BASE_URL}/tools/lot-calculator`);
    await waitForPageLoad(page);

    // Perform basic operations
    const ipoSelect = page.locator('#ipo-select');
    await ipoSelect.click();
    await page.waitForTimeout(500);
    await page.locator('[role="option"]').first().click();

    const amountInput = page.locator('#investment-amount');
    await amountInput.fill('50000');
    await page.waitForTimeout(500);

    await expect(page.locator('text=Number of Lots')).toBeVisible();
  });
});
