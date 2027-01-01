/**
 * A signed-in admin for the admin E2E specs. The admin panel signs in with an email and password and
 * keeps a server-side session behind an HttpOnly cookie (OD-113); the old localStorage `admin_token`
 * those specs wrote is read by nothing. This seeds one owner account and one session straight into the
 * TEST database and hands the browser context the matching cookie, the same way ipo-editor-fixture.ts
 * does for the editor spec. It refuses any database not named ipodhan_test.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { BrowserContext } from '@playwright/test';
import { createUtcPool } from '../../../../../scripts/lib/pg-utc.mjs';
import { hashPassword } from '../../../../lib/admin-accounts/password-hash';

export const ADMIN_SESSION_COOKIE = 'ipodhan_admin_session';
const E2E_ADMIN_EMAIL = 'e2e-admin-session@ipodhan.test';
const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';

export function adminTestDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('admin-session fixture: DATABASE_URL is not set');
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (dbName !== 'ipodhan_test') {
    throw new Error(`admin-session fixture refuses database "${dbName}"; it writes to ipodhan_test only`);
  }
  return url;
}

export async function createAdminSessionToken(): Promise<string> {
  const client = createUtcPool({ connectionString: adminTestDatabaseUrl(), max: 1 });
  try {
    const user = await client.query<{ id: string }>(
      `INSERT INTO admin_users (name, email, phone, password_hash, is_owner)
       VALUES ('E2E Admin', $1, '+910000000001', 'fixture-no-login', true)
       ON CONFLICT (email) DO UPDATE SET is_owner = true
       RETURNING id`,
      [E2E_ADMIN_EMAIL]
    );
    const token = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(token).digest('hex');
    await client.query(
      `INSERT INTO admin_sessions (id, admin_user_id, created_at, last_seen_at, expires_at)
       VALUES ($1, $2, now(), now(), now() + interval '1 day')`,
      [hash, user.rows[0].id]
    );
    return token;
  } finally {
    await client.end();
  }
}

/** Give this browser context a valid admin session cookie. */
export async function signInAsAdmin(context: BrowserContext): Promise<void> {
  const token = await createAdminSessionToken();
  await context.addCookies([
    { name: ADMIN_SESSION_COOKIE, value: token, url: BASE_URL, httpOnly: true, sameSite: 'Lax' },
  ]);
}

export interface LoginAccount {
  email: string;
  password: string;
}

/**
 * An admin account that can sign in through the login form. The password is made up for this run and
 * exists only in the TEST database. A fresh address per call keeps the per-email sign-in limit from
 * failing a rerun.
 */
export async function createLoginAccount(): Promise<LoginAccount> {
  const email = `e2e-login-${randomBytes(6).toString('hex')}@ipodhan.test`;
  const password = randomBytes(18).toString('base64url');
  const client = createUtcPool({ connectionString: adminTestDatabaseUrl(), max: 1 });
  try {
    await client.query(
      `INSERT INTO admin_users (name, email, phone, password_hash, is_owner)
       VALUES ('E2E Login', $1, '+910000000002', $2, false)`,
      [email, await hashPassword(password)]
    );
    return { email, password };
  } finally {
    await client.end();
  }
}
