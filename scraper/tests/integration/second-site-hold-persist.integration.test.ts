// implements: E-DOC-pr2-hold — the second-site hold proven on real Postgres (plan 5.0 save tests).
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq, isNull } from 'drizzle-orm';
// Relative imports, not the `@ipodhan/shared` alias (see rhp-promoters-peers-persist.integration.test.ts).
import * as schema from '../../../packages/shared/src/db/schema';
import { IPORepository } from '../../../packages/shared/src/repositories/ipo-repository';
import { FieldSourcesRepository } from '../../../packages/shared/src/repositories/field-sources-repository';
import { FinancialStatementsRepository } from '../../../packages/shared/src/repositories/financial-statements-repository';
import { FinancialDataRepository } from '../../../packages/shared/src/repositories/financial-data-repository';
import { FieldExtractionFailuresRepository } from '../../../packages/shared/src/repositories/field-extraction-failures-repository';
import { PromotersRepository } from '../../../packages/shared/src/repositories/promoters-repository';
import { IpoValuationRepository } from '../../../packages/shared/src/repositories/ipo-valuation-repository';
import { IpoIntermediariesRepository } from '../../../packages/shared/src/repositories/ipo-intermediaries-repository';
import { filterProtectedFields } from '../../../packages/shared/src/admin/field-protection-checker';
import { persistFilingExtraction, type FilingPersisterDeps } from '../../src/services/filing-persister.js';
import { FEATURE_FLAGS } from '../../src/config/feature-flags.js';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 3 });
const IPO_ID = '00000000-0000-4000-8000-0000000d0c2a';
const HTML = readFileSync(
  fileURLToPath(new URL('../fixtures/chittorgarh/chittorgarh-oswal-cables-financials-2026-12-23.html', import.meta.url)),
  'utf8'
);
// Oswal's draft figures (₹ million); the second site prints a different EBITDA for both years.
const DRHP = {
  unit: 'MILLION',
  fiscal_years: [2025, 2024],
  fields: {
    ebitda_by_fy: { value: { '2024': 394.8, '2025': 586.69 }, page: 132, check: { passed: true } },
    total_income_by_fy: { value: { '2024': 5044.6, '2025': 6389 }, page: 132, check: { passed: true } },
  },
} as never;

const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;

describe.skipIf(!DATABASE_URL)('second-site hold on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let failures: FieldExtractionFailuresRepository;
  const wasOn = FEATURE_FLAGS.ENABLE_SECOND_SITE_HOLD;
  const setSwitch = (on: boolean) => ((FEATURE_FLAGS as Record<string, unknown>).ENABLE_SECOND_SITE_HOLD = on);

  const persist = (fetch: () => Promise<string> = async () => HTML) => {
    const deps = {
      ipoRepository: new IPORepository(db as never, noRedis),
      financialStatements: new FinancialStatementsRepository(db as never, noRedis),
      financialData: new FinancialDataRepository(db as never, noRedis),
      fieldSources: new FieldSourcesRepository(db as never, noRedis),
      fieldExtractionFailures: failures,
      promoters: new PromotersRepository(db as never, noRedis),
      ipoValuation: new IpoValuationRepository(db as never, noRedis),
      intermediaries: new IpoIntermediariesRepository(db as never, noRedis),
      riskFactors: { replaceForIpo: async () => {} },
      brlmTrackRecord: { upsert: async () => {} },
      peerCompanies: { replaceForIpo: async () => {} },
      ipoDetailsWriter: { upsert: async () => {}, insertIfMissing: async () => false },
      protectionFilter: (id: string, table: string, data: Record<string, unknown>, by: string) =>
        filterProtectedFields(id, table, data, by, db as never, null),
      secondSiteFetch: fetch,
    } as unknown as FilingPersisterDeps;
    return persistFilingExtraction(IPO_ID, DRHP, { docType: 'DRHP', apply: true }, deps);
  };
  const down = async (): Promise<string> => {
    throw new Error('HTTP 503');
  };
  const statement = async (fy: number) =>
    (await db.select().from(schema.financialStatements).where(and(eq(schema.financialStatements.ipoId, IPO_ID), eq(schema.financialStatements.fiscalYear, fy))))[0];
  const data = async () => (await db.select().from(schema.financialData).where(eq(schema.financialData.ipoId, IPO_ID)))[0];
  const openMismatches = async () =>
    (await failures.findUnresolvedForIPO(IPO_ID)).filter((f) => f.ruleId === 'SECOND_SITE_MISMATCH').map((f) => `${f.fieldName} ${f.rowKey}`).sort();
  const clear = () => db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));

  beforeAll(async () => {
    const { rows } = await pool.query('select current_database()');
    if (rows[0].current_database !== 'ipodhan_test') throw new Error(`Refusing: connected to ${rows[0].current_database}`);
    db = drizzle(pool, { schema });
    failures = new FieldExtractionFailuresRepository(db as never, noRedis);
  });
  afterAll(async () => {
    setSwitch(wasOn);
    await clear();
    await pool.end();
  });
  beforeEach(async () => {
    await clear();
    await db.insert(schema.ipos).values({
      id: IPO_ID,
      companyName: 'Second Site Hold Fixture Ltd.',
      slug: 'second-site-hold-fixture-ltd',
      category: 'MAINBOARD',
      status: 'UPCOMING',
      verifierUrl: 'https://www.chittorgarh.com/ipo/oswal-cables-ipo/2677/',
    } as never);
    setSwitch(true);
  });

  it('keeps a held value blank in both tables, through a re-read and a page that is down, with one open row', async () => {
    for (const fetch of [undefined, undefined, down, down]) {
      await persist(fetch);
      expect((await statement(2024)).ebitda).toBeNull();
      expect(Number((await statement(2024)).totalIncome)).toBe(5044.6);
      expect((await data()).ebitdaFy2024).toBeNull();
      expect(Number((await data()).totalIncomeFy2024)).toBe(504.46);
      expect(await openMismatches()).toEqual(['ebitda 2024:RESTATED', 'ebitda 2025:RESTATED']);
    }
  });

  it('blanks a value stored in report-only mode once the switch goes on', async () => {
    setSwitch(false);
    await persist();
    expect(Number((await data()).ebitdaFy2024)).toBe(39.48);
    setSwitch(true);
    await persist();
    expect((await statement(2024)).ebitda).toBeNull();
    expect((await data()).ebitdaFy2024).toBeNull();
  });

  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const move = (change: { status: 'CLOSED' | 'LISTED'; listingDate?: string }) =>
    db.update(schema.ipos).set(change as never).where(eq(schema.ipos.id, IPO_ID));

  it.each([
    ['closed', { status: 'CLOSED' as const }],
    ['listed 10 days ago', { status: 'LISTED' as const, listingDate: daysAgo(10) }],
  ])('keeps a held value blank when the document is re-read after the IPO is %s', async (_name, change) => {
    await persist();
    await move(change);
    for (const fetch of [undefined, down]) {
      await persist(fetch);
      expect((await statement(2024)).ebitda).toBeNull();
      expect((await data()).ebitdaFy2024).toBeNull();
      expect(await openMismatches()).toEqual(['ebitda 2024:RESTATED', 'ebitda 2025:RESTATED']);
    }
  });

  it("leaves an admin's locked figure alone", async () => {
    setSwitch(false);
    await persist();
    await db.update(schema.financialStatements).set({ ebitda: '999.00' }).where(and(eq(schema.financialStatements.ipoId, IPO_ID), eq(schema.financialStatements.fiscalYear, 2024)));
    await db.update(schema.financialData).set({ ebitdaFy2024: '99.90' } as never).where(eq(schema.financialData.ipoId, IPO_ID));
    await db.insert(schema.fieldProtectionMetadata).values([
      { ipoId: IPO_ID, tableName: 'financial_statements', fieldName: 'ebitda', isProtected: true },
      { ipoId: IPO_ID, tableName: 'financial_data', fieldName: 'ebitdaFy2024', isProtected: true },
    ] as never);
    setSwitch(true);
    await persist();
    expect(Number((await statement(2024)).ebitda)).toBe(999);
    expect(Number((await data()).ebitdaFy2024)).toBe(99.9);
  });

  it('markResolved with a rule closes only that rule on the key', async () => {
    const base = { ipoId: IPO_ID, tableName: 'financial_statements', fieldName: 'pat', rowKey: '2024:RESTATED', rankAttempted: 'DRHP' as const, cause: 'fixture' };
    await failures.recordFailure({ ...base, ruleId: 'SECOND_SITE_MISMATCH' });
    await failures.recordFailure({ ...base, ruleId: 'some_other_rule' });
    expect(await failures.markResolved(IPO_ID, base.tableName, 'pat', base.rowKey, 'SECOND_SITE_MISMATCH')).toBe(1);
    const left = await db.select().from(schema.fieldExtractionFailures).where(and(eq(schema.fieldExtractionFailures.ipoId, IPO_ID), isNull(schema.fieldExtractionFailures.resolvedAt)));
    expect(left.map((r) => r.ruleId)).toEqual(['some_other_rule']);
  });
});
