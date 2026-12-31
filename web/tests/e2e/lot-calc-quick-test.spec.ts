/**
 * Quick validation test for Lot Calculator
 */
import { test, expect } from '@playwright/test';

test.describe('Lot Calculator - Quick Validation', () => {
  test('can load page and select IPO', async ({ page }) => {
    await page.goto(`/tools/lot-calculator`);

    // Wait for page to load
    await page.waitForLoadState('networkidle');

    // Check if page loaded
    const title = await page.textContent('h1');
    console.log('Page title:', title);
    expect(title).toContain('IPO Lot');

    // Wait for dropdown to be available (not loading)
    await page.waitForSelector('[id="ipo-select"]', { timeout: 30000 });

    // Click to open dropdown
    await page.click('[id="ipo-select"]');

    // Wait for options
    await page.waitForSelector('[role="option"]', { state: 'visible', timeout: 10000 });

    // The second option: the first is already chosen when the page opens, so picking it proves nothing.
    const firstOption = page.locator('[role="option"]').nth(1);
    const optionText = await firstOption.textContent();
    console.log('Chosen IPO option:', optionText);

    await firstOption.click();

    // Enter investment amount
    await page.fill('#investment-amount', '15000');

    // Wait for calculation
    await page.waitForTimeout(500);

    // Take screenshot
    await page.screenshot({ path: 'test-results/phase-3/screenshots/quick-test.png', fullPage: true });

    await expect(page.locator('#ipo-select')).toContainText((optionText ?? '').trim().slice(0, 20));
    await expect(page.locator('#investment-amount')).toHaveValue(/15,?000/);
    console.log('Test completed successfully!');
  });
});
