import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { ADMIN_SESSION_COOKIE, createLoginAccount, type LoginAccount } from './fixtures/admin-session';

/**
 * Admin Login Flow E2E Tests
 * An admin signs in with an email and password and gets an HttpOnly session cookie (OD-113).
 */

// The sign-in limit is also counted per client address; each test gets its own so reruns do not trip it.
const ownAddress = () => ({ 'x-real-ip': `10.${[...randomBytes(3)].join('.')}` });

const heading = (page: Page) => page.getByRole('heading', { name: 'IPODhan Admin', level: 1 });
const dashboard = (page: Page) => page.getByRole('heading', { name: 'IPO Management' });
const signInButton = (page: Page) => page.getByRole('button', { name: /sign in|signing in/i });

async function submit(page: Page, account: LoginAccount) {
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await signInButton(page).click();
}

async function signIn(page: Page): Promise<LoginAccount> {
  const account = await createLoginAccount();
  await page.goto('/admin/login');
  await submit(page, account);
  await expect(dashboard(page)).toBeVisible();
  return account;
}

const sessionCookie = async (context: BrowserContext) =>
  (await context.cookies()).find((c) => c.name === ADMIN_SESSION_COOKIE);

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders(ownAddress());
});

test.describe('Admin Login Flow', () => {
  test('should display login page correctly', async ({ page }) => {
    await page.goto('/admin/login');

    await expect(heading(page)).toBeVisible();
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();
    await expect(signInButton(page)).toBeVisible();
  });

  test('should reject empty submission', async ({ page }) => {
    await page.goto('/admin/login');

    await expect(signInButton(page)).toBeDisabled();
    await page.getByLabel('Email').fill('someone@ipodhan.test');
    await expect(signInButton(page)).toBeDisabled();
  });

  test('should reject a wrong password', async ({ page, context }) => {
    const account = await createLoginAccount();
    await page.goto('/admin/login');

    await submit(page, { email: account.email, password: `${account.password}-wrong` });

    await expect(page.getByRole('alert').filter({ hasText: 'Invalid email or password' })).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/login$/);
    expect(await sessionCookie(context)).toBeUndefined();
  });

  test('should successfully login with a valid password', async ({ page, context }) => {
    await signIn(page);

    await expect(page).toHaveURL(/\/admin$/);
    expect((await sessionCookie(context))?.httpOnly).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem('admin_token'))).toBeNull();
  });

  test('should persist login across page navigation', async ({ page }) => {
    await signIn(page);

    await page.getByRole('link', { name: /settings/i }).click();
    await expect(page.getByRole('heading', { name: 'Admin Settings' })).toBeVisible();

    await page.getByRole('link', { name: /audit log/i }).click();
    await expect(page.getByRole('heading', { name: 'Audit Log', level: 1 })).toBeVisible();
  });

  test('should logout successfully', async ({ page, context }) => {
    await signIn(page);

    await page.getByRole('button', { name: 'Logout' }).click();

    await page.waitForURL('**/admin/login');
    expect(await sessionCookie(context)).toBeUndefined();
    await page.goto('/admin');
    await page.waitForURL('**/admin/login');
  });

  test('should redirect unauthenticated users to login', async ({ page }) => {
    await page.goto('/admin');

    await page.waitForURL('**/admin/login');
    await expect(heading(page)).toBeVisible();
  });

  test('should protect admin routes from unauthorized access', async ({ page }) => {
    // Try to access various admin routes without a session
    const protectedRoutes = [
      '/admin',
      '/admin/settings',
      '/admin/notifications',
      '/admin/audit',
    ];

    for (const route of protectedRoutes) {
      await page.goto(route);
      // Should redirect to login
      await page.waitForURL('**/admin/login', { timeout: 5000 });
    }
  });
});

test.describe('Admin Session Management', () => {
  test('should handle session expiry gracefully', async ({ page, context }) => {
    await signIn(page);

    await context.clearCookies();
    await page.goto('/admin/settings');

    await page.waitForURL('**/admin/login');
  });

  test('should handle multiple tab sessions correctly', async ({ browser }) => {
    const context1 = await browser.newContext({ extraHTTPHeaders: ownAddress() });
    const context2 = await browser.newContext({ extraHTTPHeaders: ownAddress() });
    try {
      const page1 = await context1.newPage();
      const page2 = await context2.newPage();
      await signIn(page1);

      // A separate context shares no cookie.
      await page2.goto('/admin');
      await page2.waitForURL('**/admin/login');
      await signIn(page2);

      await page1.reload();
      await expect(dashboard(page1)).toBeVisible();
    } finally {
      await context1.close();
      await context2.close();
    }
  });
});

test.describe('Admin Login Security', () => {
  test('should not expose the password or session token in the page', async ({ page, context }) => {
    const account = await signIn(page);
    const token = (await sessionCookie(context))!.value;

    for (const secret of [account.password, token]) {
      expect(page.url()).not.toContain(secret);
      expect(await page.content()).not.toContain(secret);
    }
    expect(await page.evaluate(() => document.cookie)).not.toContain(token);
  });

  test('should use password input type for the password field', async ({ page }) => {
    await page.goto('/admin/login');

    await expect(page.getByLabel('Password')).toHaveAttribute('type', 'password');
  });

  test('should handle rapid login attempts without crashing', async ({ page }) => {
    const account = await createLoginAccount();
    await page.goto('/admin/login');

    for (let i = 0; i < 5; i++) {
      await submit(page, { email: account.email, password: `wrong-${i}` });
      await expect(signInButton(page)).toHaveText('Sign In');
    }

    await expect(heading(page)).toBeVisible();
    await submit(page, account);
    await expect(dashboard(page)).toBeVisible();
  });
});
