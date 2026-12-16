// implements: E-A36b (W9 owed integration proof)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql, eq } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { FieldExtractionFailuresRepository } from '../../../packages/shared/src/repositories/field-extraction-failures-repository';
import { recordDeferredFailures } from '../../src/services/new-ipo-failure-records';
import type { DeferredFailureRecord } from '../../src/services/data-consolidation-service';

/**
 * A field refused for an IPO that had no row yet is carried as a deferred failure and, once the row is
 * created, must land in the REAL `field_extraction_failures` table with the created row's uuid (the
 * unit test only proves the recorder is called; a mock cannot prove the uuid foreign key accepts it).
 * SKIPS CLEANLY when no database is configured.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const IPO_ID = '00000000-0000-4000-8000-00000036b001';

let pool: Pool | null = null;

const deferred: DeferredFailureRecord[] = [
  {
    tableName: 'ipos',
    fieldName: 'issue_size',
    rowKey: '',
    documentId: null,
    documentSha256: null,
    ruleId: 'a36b-fixture-rule',
    rankAttempted: 'CHITTORGARH',
    extractedValue: '-5',
    cause: 'fixture: negative issue size refused by the gate',
  },
  {
    tableName: 'ipos',
    fieldName: 'price_band_cap',
    rowKey: '',
    documentId: null,
    documentSha256: null,
    ruleId: 'a36b-fixture-rule-2',
    rankAttempted: 'BSE',
    extractedValue: '0',
    cause: 'fixture: zero cap refused by the gate',
  },
];

beforeAll(async () => {
  if (!DATABASE_URL) return;
  pool = new Pool({ connectionString: DATABASE_URL, max: 2, options: '-c timezone=UTC' });
  const db = drizzle(pool, { schema });
  await db.delete(schema.fieldExtractionFailures).where(eq(schema.fieldExtractionFailures.ipoId, IPO_ID));
  await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO_ID}::uuid`);
  await db.execute(sql`
    INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, open_date, close_date)
    VALUES (${IPO_ID}::uuid, 'A36b Fixture Ltd.', 'a36b-fixture-ltd', 'SME', 'IPO', 'UPCOMING', '2026-12-20', '2026-12-22')
  `);
});

afterAll(async () => {
  if (!pool) return;
  const db = drizzle(pool, { schema });
  await db.delete(schema.fieldExtractionFailures).where(eq(schema.fieldExtractionFailures.ipoId, IPO_ID));
  await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO_ID}::uuid`);
  await pool.end();
});

describe.skipIf(!DATABASE_URL)('E-A36b deferred failures land in field_extraction_failures', () => {
  it('records every held refusal against the created IPO id, with rule and cause', async () => {
    const db = drizzle(pool!, { schema });
    const repo = new FieldExtractionFailuresRepository(db, { get: async () => null, set: async () => 'OK', del: async () => 0 } as any);
    const recorded = await recordDeferredFailures(repo, IPO_ID, deferred);
    expect(recorded).toBe(2);
    const rows = await db
      .select()
      .from(schema.fieldExtractionFailures)
      .where(eq(schema.fieldExtractionFailures.ipoId, IPO_ID));
    expect(rows.map((r) => r.fieldName).sort()).toEqual(['issue_size', 'price_band_cap']);
    const issue = rows.find((r) => r.fieldName === 'issue_size')!;
    expect(issue.ruleId).toBe('a36b-fixture-rule');
    expect(issue.rankAttempted).toBe('CHITTORGARH');
    expect(issue.cause).toContain('negative issue size');
    expect(issue.resolvedAt).toBeNull();
  });

  it('a failed insert (unknown IPO uuid) is counted out, never thrown', async () => {
    const db = drizzle(pool!, { schema });
    const repo = new FieldExtractionFailuresRepository(db, { get: async () => null, set: async () => 'OK', del: async () => 0 } as any);
    const recorded = await recordDeferredFailures(repo, '00000000-0000-4000-8000-00000036b999', deferred);
    expect(recorded).toBe(0);
  });
});
