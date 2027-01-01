/**
 * Rows the admin specs read and edit. The sample database has no financial rows, documents or audit
 * entries, so each spec file seeds its own set under a random slug and removes it afterwards.
 * Refuses any database not named ipodhan_test.
 */
import { randomBytes } from 'node:crypto';
import { createUtcPool } from '../../../../../scripts/lib/pg-utc.mjs';
import { test as base } from '@playwright/test';
import { adminTestDatabaseUrl, signInAsAdmin } from './admin-session';

export interface AdminData {
  ipoId: string;
  companyName: string;
  slug: string;
  financialId: string;
  subscriptionId: string;
  documentId: string;
  documentTitle: string;
  documentUrl: string;
  auditActor: string;
}

async function withDb<T>(work: (db: ReturnType<typeof createUtcPool>) => Promise<T>): Promise<T> {
  const db = createUtcPool({ connectionString: adminTestDatabaseUrl(), max: 1 });
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

export async function seedAdminData(): Promise<AdminData> {
  const run = randomBytes(4).toString('hex');
  const companyName = `E2E Admin Fixture ${run} Ltd`;
  const slug = `e2e-admin-fixture-${run}`;
  const documentUrl = `https://example.com/${slug}.pdf`;
  const documentTitle = `RHP ${run}`;
  const auditActor = `E2E Auditor ${run}`;
  return withDb(async (db) => {
    const one = async (sql: string, values: unknown[]): Promise<string> =>
      (await db.query<{ id: string }>(sql, values)).rows[0].id;
    // Closed long ago, so the row does not surface on the reader pages other specs assert on.
    const ipoId = await one(
      `INSERT INTO ipos (company_name, slug, status, offering_type, segment, open_date, close_date)
       VALUES ($1, $2, 'CLOSED', 'IPO', 'SME', '2019-01-07', '2019-01-09') RETURNING id`,
      [companyName, slug]
    );
    const financialId = await one(
      `INSERT INTO financial_data (ipo_id, revenue_fy2022, revenue_fy2023, revenue_fy2024)
       VALUES ($1, 1010, 1120, 1234.50) RETURNING id`,
      [ipoId]
    );
    const subscriptionId = await one(
      `INSERT INTO subscriptions (ipo_id, timestamp, qib_subscription, nii_subscription, retail_subscription, total_subscription)
       VALUES ($1, '2019-01-09 12:00:00', 1.10, 2.20, 3.30, 2.15) RETURNING id`,
      [ipoId]
    );
    const documentId = await one(
      `INSERT INTO documents (ipo_id, type, title, url) VALUES ($1, 'RHP', $2, $3) RETURNING id`,
      [ipoId, documentTitle, documentUrl]
    );
    await db.query(
      `INSERT INTO audit_logs (admin_user, action_type, ipo_id, table_name, field_name, old_value, new_value)
       VALUES ($1, 'Field Updated', $2, 'ipos', 'lot_size', '100', '120')`,
      [auditActor, ipoId]
    );
    return { ipoId, companyName, slug, financialId, subscriptionId, documentId, documentTitle, documentUrl, auditActor };
  });
}

export async function removeAdminData(data: AdminData | undefined): Promise<void> {
  if (!data) return;
  await withDb(async (db) => {
    await db.query('DELETE FROM audit_logs WHERE ipo_id = $1 OR admin_user = $2', [data.ipoId, data.auditActor]);
    for (const table of ['documents', 'subscriptions', 'financial_data']) {
      await db.query(`DELETE FROM ${table} WHERE ipo_id = $1`, [data.ipoId]);
    }
    await db.query('DELETE FROM ipos WHERE id = $1', [data.ipoId]);
  });
}

export async function readLotSize(ipoId: string): Promise<number | null> {
  return withDb(async (db) =>
    (await db.query<{ lot_size: number | null }>('SELECT lot_size FROM ipos WHERE id = $1', [ipoId])).rows[0].lot_size
  );
}

export async function readRevenue2022(financialId: string): Promise<number> {
  return withDb(async (db) =>
    Number((await db.query<{ v: string }>('SELECT revenue_fy2022 AS v FROM financial_data WHERE id = $1', [financialId])).rows[0].v)
  );
}

/** `adminData`: this test's own rows, with the browser already signed in as an admin. */
export const test = base.extend<{ adminData: AdminData }>({
  adminData: async ({ context }, provide) => {
    const data = await seedAdminData();
    try {
      await signInAsAdmin(context);
      await provide(data);
    } finally {
      await removeAdminData(data);
    }
  },
});
