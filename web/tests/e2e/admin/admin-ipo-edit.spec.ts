import { expect, type Page } from '@playwright/test';
import { signInAsAdmin } from './fixtures/admin-session';
import { test, readLotSize, readRevenue2022 } from './fixtures/admin-data';

/**
 * Admin IPO Edit Workflow E2E Tests
 * The dashboard's Edit link opens /admin/dynamic/ipos/{id}: one form for the IPO row, with a sidebar
 * to the other tables that hold its data (financials, objectives, subscriptions, documents,
 * protection). The GMP area is retired (OD-172).
 */

const field = (page: Page, label: string) =>
  page
    .locator('form label')
    .filter({ hasText: new RegExp(`^${label}\\*?$`) })
    .locator('xpath=../../..')
    .locator('input, select, textarea');

const protectButton = (page: Page, label: string) =>
  page
    .locator('form label')
    .filter({ hasText: new RegExp(`^${label}\\*?$`) })
    .locator('xpath=../..')
    .getByRole('button');

const saveButton = (page: Page) => page.getByRole('button', { name: /save changes|saving/i });

async function openIpo(page: Page, ipoId: string) {
  await page.goto(`/admin/dynamic/ipos/${ipoId}`);
  // The form renders only once the record has loaded.
  await expect(saveButton(page)).toBeVisible();
}

/** Answer the "source of the typed value" prompt and keep every alert the page raises. */
function answerDialogs(page: Page): string[] {
  const messages: string[] = [];
  page.on('dialog', async (dialog) => {
    messages.push(dialog.message());
    await dialog.accept(dialog.type() === 'prompt' ? 'RHP page 12' : undefined);
  });
  return messages;
}

const listRow = (page: Page, ipoId: string) => page.locator('table tbody tr').filter({ hasText: ipoId });

test.describe('Admin IPO Edit - Navigation', () => {
  test('should navigate to edit page from dashboard', async ({ page, context }) => {
    await signInAsAdmin(context);
    await page.goto('/admin');
    const firstRow = page.locator('table tbody tr').first();
    const companyName = (await firstRow.locator('td:first-child > div > div').first().textContent()) ?? '';
    await firstRow.getByRole('link', { name: 'Edit', exact: true }).click();

    await page.waitForURL(/\/admin\/dynamic\/ipos\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: 'Edit ipos', level: 2 })).toBeVisible();
    await expect(field(page, 'Company Name')).toHaveValue(companyName);
  });

  test('should link to every data area of an IPO', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);

    const sidebar = page.getByRole('complementary');
    for (const table of ['ipos', 'financialData', 'subscriptions', 'documents', 'fieldProtectionMetadata']) {
      await expect(sidebar.locator(`a[href="/admin/dynamic/${table}/list"]`).first()).toBeVisible();
    }
    await expect(sidebar.getByRole('link', { name: /edit objectives/i })).toBeVisible();
    // OD-172: the GMP area is retired. The links above prove the sidebar rendered.
    await expect(sidebar.getByRole('link', { name: /gmp/i })).toHaveCount(0);
  });

  test('should switch between data areas', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);
    const sidebar = page.getByRole('complementary');

    await sidebar.locator('a[href="/admin/dynamic/financialData/list"]').first().click();
    await expect(page.getByRole('heading', { name: 'financial Data Records' })).toBeVisible();
    await page.goBack();
    await sidebar.locator('a[href="/admin/dynamic/subscriptions/list"]').first().click();
    await expect(page.getByRole('heading', { name: 'subscriptions Records' })).toBeVisible();
    await page.goBack();
    await expect(field(page, 'Company Name')).toHaveValue(adminData.companyName);
  });
});

test.describe('Admin IPO Edit - Basic Information', () => {
  test('should display basic IPO information', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);

    await expect(field(page, 'Company Name')).toHaveValue(adminData.companyName);
    await expect(field(page, 'URL Slug')).toHaveValue(adminData.slug);
    await expect(field(page, 'IPO Status')).toHaveValue('CLOSED');
    await expect(field(page, 'Exchange Segment')).toHaveValue('SME');
    await expect(field(page, 'Open Date')).toHaveValue('2019-01-07');
    await expect(field(page, 'Close Date')).toHaveValue('2019-01-09');
  });

  test('should allow editing text fields', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);
    const description = field(page, 'Company Description');

    await description.fill('Updated description for E2E test');
    await expect(description).toHaveValue('Updated description for E2E test');
    await expect(page.getByText('• Unsaved changes')).toBeVisible();
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(description).toHaveValue('');
  });

  test('should display save button', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);

    await expect(saveButton(page)).toBeDisabled();
    await field(page, 'Lot Size').fill('120');
    await expect(saveButton(page)).toBeEnabled();
  });

  test('should display protect toggle or button', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);

    await expect(protectButton(page, 'Lot Size')).toHaveText('🔒 Protect');
  });

  test('should show validation errors for required fields', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);
    let patches = 0;
    page.on('request', (r) => {
      if (r.method() === 'PATCH') patches += 1;
    });

    await field(page, 'Company Name').fill('');
    await saveButton(page).click();

    await expect(page.getByText('company_name is required')).toBeVisible();
    expect(patches).toBe(0);
  });
});

test.describe('Admin IPO Edit - Financial Data', () => {
  test('should display financial fields', async ({ page, adminData }) => {
    await page.goto(`/admin/dynamic/financialData/${adminData.financialId}`);

    for (const label of ['Revenue Fy2024', 'Profit Fy2024', 'Eps', 'Ronw', 'Total Borrowings']) {
      await expect(field(page, label)).toBeVisible();
    }
    await expect(field(page, 'Revenue Fy2024')).toHaveValue(/^1234\.50?$/);
  });

  test('should display financial data for multiple years', async ({ page, adminData }) => {
    await page.goto(`/admin/dynamic/financialData/${adminData.financialId}`);

    await expect(field(page, 'Revenue Fy2022')).toHaveValue(/^1010(\.00?)?$/);
    await expect(field(page, 'Revenue Fy2023')).toHaveValue(/^1120(\.00?)?$/);
    await expect(field(page, 'Revenue Fy2024')).toHaveValue(/^1234\.50?$/);
  });

  test('should allow editing financial values', async ({ page, adminData }) => {
    await page.goto(`/admin/dynamic/financialData/${adminData.financialId}`);
    const revenue = field(page, 'Revenue Fy2024');
    await expect(revenue).toHaveValue(/^1234\.50?$/);

    await revenue.fill('1000.50');
    await expect(revenue).toHaveValue('1000.50');
    await expect(saveButton(page)).toBeEnabled();
  });

  test('should validate numeric inputs', async ({ page, adminData }) => {
    const messages = answerDialogs(page);
    await page.goto(`/admin/dynamic/financialData/${adminData.financialId}`);
    const revenue = field(page, 'Revenue Fy2022');
    await expect(revenue).toHaveValue(/^1010/);

    await revenue.fill('invalid-text-123abc');
    await saveButton(page).click();

    await expect.poll(() => messages.length).toBeGreaterThan(1);
    expect(messages.join(' ')).not.toContain('successfully');
    expect(await readRevenue2022(adminData.financialId)).toBe(1010);
  });
});

test.describe('Admin IPO Edit - Subscriptions', () => {
  // Rows are found by their own id: the list shows "-" in every column whose name has two words.
  test('should display subscription data categories', async ({ page, adminData }) => {
    await page.goto('/admin/dynamic/subscriptions/list');

    await expect(listRow(page, adminData.subscriptionId)).toBeVisible();
    for (const category of ['qib', 'nii', 'retail', 'total']) {
      await expect(page.locator('table th').filter({ hasText: `${category} subscription` })).toBeVisible();
    }
  });

  test('should display subscription history or snapshots', async ({ page, adminData }) => {
    await page.goto('/admin/dynamic/subscriptions/list');
    await listRow(page, adminData.subscriptionId).getByRole('link', { name: 'View' }).click();

    await expect(field(page, 'Total Subscription')).toHaveValue(/^2\.15/);
    await expect(field(page, 'Retail Subscription')).toHaveValue(/^3\.30?/);
  });

  test('should display subscription timestamps', async ({ page, adminData }) => {
    await page.goto('/admin/dynamic/subscriptions/list');

    await expect(page.locator('table th').filter({ hasText: 'timestamp' })).toBeVisible();
    await expect(listRow(page, adminData.subscriptionId)).toContainText('2019');
  });
});

test.describe('Admin IPO Edit - Documents', () => {
  test('should display document list', async ({ page, adminData }) => {
    await page.goto('/admin/dynamic/documents/list');

    await expect(listRow(page, adminData.documentId)).toContainText(adminData.documentTitle);
  });

  test('should display document URLs or links', async ({ page, adminData }) => {
    await page.goto(`/admin/dynamic/documents/${adminData.documentId}`);

    await expect(field(page, 'Download URL')).toHaveValue(adminData.documentUrl);
  });

  test('should allow adding new document', async ({ page, adminData }) => {
    await page.goto('/admin/dynamic/documents/list');
    await expect(listRow(page, adminData.documentId)).toBeVisible();

    await page.getByRole('link', { name: '+ New Record' }).click();

    await page.waitForURL('**/admin/dynamic/documents/new');
    await expect(page.getByRole('heading', { name: 'Create New documents', level: 2 })).toBeVisible();
    await expect(field(page, 'Download URL')).toHaveValue('');
  });
});

test.describe('Admin IPO Edit - Field Protection', () => {
  test('should display field protection controls', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);

    await expect(protectButton(page, 'Company Name')).toHaveText('🔒 Protect');
  });

  test('should display list of protectable fields', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);

    for (const label of ['Company Name', 'Issue Size', 'Price Range Min', 'Open Date', 'Close Date']) {
      await expect(protectButton(page, label)).toHaveText('🔒 Protect');
    }
  });

  // Fails while the app is at fault: the Protect button sends no version token, the API refuses the
  // field, and the page still reads "Unprotect" until it is reloaded.
  test('should toggle field protection', async ({ page, adminData }) => {
    const messages = answerDialogs(page);
    await openIpo(page, adminData.ipoId);

    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/admin/protection/fields/bulk')),
      protectButton(page, 'IPO Status').click(),
    ]);
    await page.reload();
    await expect(protectButton(page, 'IPO Status')).toHaveText('🔓 Unprotect');

    // OD-121: an admin hold is never released from this screen.
    await protectButton(page, 'IPO Status').click();
    await expect.poll(() => messages.join(' ')).toContain('Unprotect is not available');
  });

  test('should offer no separate save for protection', async ({ page, adminData }) => {
    await openIpo(page, adminData.ipoId);

    await expect(protectButton(page, 'IPO Status')).toBeVisible();
    await expect(page.getByRole('button', { name: /save.*protection|apply.*protection/i })).toHaveCount(0);
  });
});

test.describe('Admin IPO Edit - Save & Cache Invalidation', () => {
  test('should save changes successfully', async ({ page, adminData }) => {
    const messages = answerDialogs(page);
    await openIpo(page, adminData.ipoId);

    await field(page, 'Lot Size').fill('120');
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'PATCH'),
      saveButton(page).click(),
    ]);

    expect(response.status()).toBe(200);
    await expect.poll(() => messages).toContain('Record updated successfully!');
    expect(await readLotSize(adminData.ipoId)).toBe(120);
    await page.reload();
    await expect(field(page, 'Lot Size')).toHaveValue('120');
  });

  test('should show loading state while saving', async ({ page, adminData }) => {
    answerDialogs(page);
    await openIpo(page, adminData.ipoId);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/admin/dynamic/ipos/**', async (route) => {
      if (route.request().method() === 'PATCH') await held;
      await route.continue();
    });

    await field(page, 'Lot Size').fill('120');
    await saveButton(page).click();

    await expect(page.getByRole('button', { name: 'Saving...' })).toBeDisabled();
    release();
    await expect.poll(() => readLotSize(adminData.ipoId)).toBe(120);
  });

  test('should return to dashboard after save', async ({ page, adminData }) => {
    const messages = answerDialogs(page);
    await openIpo(page, adminData.ipoId);
    await field(page, 'Lot Size').fill('120');
    await saveButton(page).click();
    await expect.poll(() => messages).toContain('Record updated successfully!');
    // The save reloads the same record; the dashboard is one link away.
    await expect(field(page, 'Lot Size')).toHaveValue('120');
    await expect(page).toHaveURL(new RegExp(`/admin/dynamic/ipos/${adminData.ipoId}$`));

    await page.getByRole('link', { name: 'Back to Admin', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'IPO Management' })).toBeVisible();
  });
});

test.describe('Admin IPO Edit - Error Handling', () => {
  test('should show 404 for invalid IPO slug', async ({ page, context }) => {
    await signInAsAdmin(context);
    await page.goto('/admin/edit/this-ipo-does-not-exist-12345');

    await expect(page.getByText(/not found|invalid|does not exist/i).first()).toBeVisible();
  });

  test('should handle network errors gracefully', async ({ page, context, adminData }) => {
    const messages = answerDialogs(page);
    await openIpo(page, adminData.ipoId);
    await field(page, 'Lot Size').fill('120');

    await context.setOffline(true);
    await saveButton(page).click();

    await expect.poll(() => messages.join(' ')).toMatch(/failed|network/i);
    await expect(field(page, 'Lot Size')).toHaveValue('120');
    await context.setOffline(false);
    expect(await readLotSize(adminData.ipoId)).toBeNull();
  });
});
