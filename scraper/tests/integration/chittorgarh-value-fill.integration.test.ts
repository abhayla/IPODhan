// implements: E-cg-fill-financials (D94 / OD-296) — the checked Chittorgarh fill on real Postgres.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
// Relative imports, not the `@ipodhan/shared` alias (see rhp-promoters-peers-persist.integration.test.ts).
import * as schema from '../../../packages/shared/src/db/schema';
import { loadFigureEvidence } from '../../../packages/shared/src/repositories/final-figure-evidence';
import { gateFinancialData, gateStatements } from '../../../packages/shared/src/utils/final-figures';
import { readChittorgarhIssuerPageName } from '../../src/scrapers/chittorgarh-detail-issuer-contact.js';
import { makeChittorgarhValueFillDeps, runChittorgarhValueFill } from '../../src/services/chittorgarh-value-fill.js';
import { planChittorgarhFill } from '../../src/services/chittorgarh-value-fill-plan.js';
import { readChittorgarhFinancialData, readChittorgarhFinancialPeriods, readChittorgarhKpiPeriods } from '../../src/scrapers/chittorgarh-detail-financials.js';
import { makeKpiPeriodFillDeps } from '../../src/services/kpi-period-fill.js';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 3 });
const IPO_ID = '00000000-0000-4000-8000-0000000d9400';
const HTML = readFileSync(
  fileURLToPath(new URL('../fixtures/chittorgarh/chittorgarh-dove-soft-detail-2026-10-03.html', import.meta.url)),
  'utf8'
);
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;
const silent = { info: () => {}, warn: () => {} };

describe.skipIf(!DATABASE_URL)('checked Chittorgarh value fill on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const clear = () => db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  const run = (html = HTML) =>
    runChittorgarhValueFill({
      ...makeChittorgarhValueFillDeps({ db: db as never, redis: noRedis, fetchHtml: async () => html, logger: silent }),
      // The page-link judge reads every linked page; the IPO's own page name is still checked.
      pageIsOwn: async () => true,
      loadCandidates: async () => [
        {
          ipoId: IPO_ID,
          slug: 'd94-fill-test',
          companyName: readChittorgarhIssuerPageName(HTML)!,
          verifierUrl: 'https://www.chittorgarh.com/ipo/dove-soft-ipo/1/',
          current: true,
        },
      ],
    });
  const data = async () => (await db.select().from(schema.financialData).where(eq(schema.financialData.ipoId, IPO_ID)))[0];
  const statement = async (fy: number) =>
    (await db.select().from(schema.financialStatements).where(and(eq(schema.financialStatements.ipoId, IPO_ID), eq(schema.financialStatements.fiscalYear, fy))))[0];

  beforeAll(async () => {
    const { rows } = await pool.query('select current_database()');
    if (rows[0].current_database !== 'ipodhan_test') throw new Error(`Refusing: connected to ${rows[0].current_database}`);
    db = drizzle(pool, { schema });
  });
  afterAll(async () => {
    await clear();
    await pool.end();
  });
  beforeEach(async () => {
    await clear();
    await db.insert(schema.ipos).values({
      id: IPO_ID, companyName: readChittorgarhIssuerPageName(HTML)!, slug: 'd94-fill-test', segment: 'SME',
      offeringType: 'IPO', status: 'OPEN',
    } as never);
    await db.insert(schema.documents).values({
      ipoId: IPO_ID, type: 'RHP', url: 'https://example.com/d94-rhp.pdf', title: 'RHP',
    } as never);
  });

  it('writes no statement row for an IPO with no offer document on file (C37)', async () => {
    await db.delete(schema.documents).where(eq(schema.documents.ipoId, IPO_ID));
    await run();
    expect((await data()).netWorth).toBe('70.69');
    expect(await db.select().from(schema.financialStatements).where(eq(schema.financialStatements.ipoId, IPO_ID))).toEqual([]);
  });

  it('fills blank figures, marks each with URL and fetch time, and the page gate shows them', async () => {
    const summary = await run();
    expect(summary).toMatchObject({ read: 1, failed: [], cleared: 0 });
    expect((await data()).netWorth).toBe('70.69');
    expect((await statement(2026)).totalIncome).toBe('274.74');

    const [mark] = await db
      .select()
      .from(schema.fieldSources)
      .where(and(eq(schema.fieldSources.ipoId, IPO_ID), eq(schema.fieldSources.fieldName, 'netWorth'), eq(schema.fieldSources.rowKey, '')));
    expect(mark.source).toBe('CHITTORGARH');
    expect(mark.dataLineage).toMatchObject({ method: 'CHITTORGARH_VALUE_FILL', value: '70.69', url: expect.stringContaining('chittorgarh.com'), fetchedAt: expect.any(String) });

    const evidence = await loadFigureEvidence(db as never, IPO_ID);
    const ipo = { status: 'OPEN' };
    expect(gateFinancialData(ipo, await data(), evidence).netWorth).toBe('70.69');
    const rows = await db.select().from(schema.financialStatements).where(eq(schema.financialStatements.ipoId, IPO_ID));
    expect(gateStatements(ipo, rows as never[], evidence).map((r: any) => r.totalIncome)).not.toContain(null);
    const shown = gateStatements(ipo, rows as never[], evidence).find((r: any) => r.fiscalYear === 2025) as any; // the KPI table's latest year
    expect([shown.roce ?? null, shown.nav ?? null]).toEqual([null, null]); // D103: ratios are withheld
  });

  it('stores the proven pre-issue P/E and its year for the page, never as pe_ratio (OD-331)', async () => {
    const alps = readFileSync(
      fileURLToPath(new URL('../fixtures/chittorgarh/chittorgarh-alps-digital-devices-detail-2026-12-24.html', import.meta.url)),
      'utf8'
    );
    await db.update(schema.ipos).set({ companyName: readChittorgarhIssuerPageName(alps)! }).where(eq(schema.ipos.id, IPO_ID));
    await runChittorgarhValueFill({
      ...makeChittorgarhValueFillDeps({ db: db as never, redis: noRedis, fetchHtml: async () => alps, logger: silent }),
      pageIsOwn: async () => true,
      loadCandidates: async () => [
        { ipoId: IPO_ID, slug: 'd94-fill-test', companyName: readChittorgarhIssuerPageName(alps)!, verifierUrl: 'https://www.chittorgarh.com/ipo/alps-digital-devices-ipo/3362/', priceCap: 118, current: true },
      ],
    });
    expect(await data()).toMatchObject({ backupPe: '9.28', backupPeYear: 2026, backupPeCap: '118.00', peRatio: null });
  });

  it('writes nothing decided on an older read, and marks the basis flag it set (R-PR2166 W3, W8)', async () => {
    const live = makeChittorgarhValueFillDeps({ db: db as never, redis: noRedis, fetchHtml: async () => HTML, logger: silent });
    const candidate = { ipoId: IPO_ID, slug: 'd94-fill-test', companyName: readChittorgarhIssuerPageName(HTML)!, verifierUrl: 'https://www.chittorgarh.com/ipo/dove-soft-ipo/1/', current: true };
    const decidedOn = await live.loadStored(IPO_ID);
    const plan = planChittorgarhFill({ table: readChittorgarhFinancialPeriods(HTML), reads: readChittorgarhFinancialData(HTML), kpi: readChittorgarhKpiPeriods(HTML), ...decidedOn });
    await db.insert(schema.financialData).values({ ipoId: IPO_ID, netWorth: '11.00' } as never);
    expect(await live.write(candidate, plan, decidedOn)).toBe(false);
    expect((await data()).netWorth).toBe('11.00');
    expect(await statement(2026)).toBeUndefined();

    await db.delete(schema.financialData).where(eq(schema.financialData.ipoId, IPO_ID));
    expect(await run()).toMatchObject({ failed: [], deferred: 0 });
    const marks = await db.select().from(schema.fieldSources).where(and(eq(schema.fieldSources.ipoId, IPO_ID), eq(schema.fieldSources.fieldName, 'isConsolidated')));
    expect(marks.map((m) => m.source)).toContain('CHITTORGARH');
  });

  it('writes nothing new on a second run, and follows the page when it changes', async () => {
    await run();
    expect(await run()).toMatchObject({ filled: 0, cleared: 0 });
    await run(HTML.replaceAll('274.74', '280.00'));
    expect((await statement(2026)).totalIncome).toBe('280.00');
  });

  it('replaces a draft figure the page hides, never a final-document or exchange one (OD-306)', async () => {
    const [draft] = await db.insert(schema.documents).values({ ipoId: IPO_ID, type: 'DRHP', url: 'https://example.com/d94-drhp.pdf', title: 'DRHP' } as never).returning();
    await db.insert(schema.financialStatements).values({
      ipoId: IPO_ID, fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2026-03-31', totalIncome: '201.00', pat: '9.00',
    } as never);
    await db.insert(schema.financialData).values({ ipoId: IPO_ID, netWorth: '55.00', totalAssets: '900.00' } as never);
    const receipt = (tableName: string, rowKey: string, fieldName: string, value: string) =>
      ({ documentId: draft.id, tableName, rowKey, fieldName, value, extractorVersion: 1 });
    await db.insert(schema.documentFieldReceipts).values([
      receipt('financial_statements', '2026:RESTATED', 'totalIncome', '201.00'),
      receipt('financial_statements', '2026:RESTATED', 'pat', '9.00'),
      receipt('financial_data', '', 'netWorth', '55.00'),
    ] as never);
    // Hidden too (no receipt), but an exchange wrote it.
    await db.insert(schema.fieldSources).values({ ipoId: IPO_ID, tableName: 'financial_data', fieldName: 'totalAssets', source: 'NSE' } as never);
    const shown = async () => {
      const evidence = await loadFigureEvidence(db as never, IPO_ID);
      const rows = await db.select().from(schema.financialStatements).where(eq(schema.financialStatements.ipoId, IPO_ID));
      return {
        year: gateStatements({ status: 'OPEN' }, rows as never[], evidence).find((r: any) => r.fiscalYear === 2026) as any,
        data: gateFinancialData({ status: 'OPEN' }, await data(), evidence),
      };
    };
    expect((await shown()).year.totalIncome).toBeNull();

    expect(await run()).toMatchObject({ read: 1, failed: [] });
    expect((await shown()).year.totalIncome).toBe('274.74');
    expect((await shown()).year.pat).toBeNull(); // D103: profit is withheld, the draft figure stays hidden
    expect((await shown()).data.netWorth).toBe('70.69');
    expect((await data()).totalAssets).toBe('900.00');
    expect(await run()).toMatchObject({ filled: 0, cleared: 0 });
  });

  // E-fill-rounding-blank: the filing prints 706.89 million where the page prints 70.69 crore.
  it('records a filing figure the page rounds as the document figure, and keeps it on the next run', async () => {
    const [rhp] = await db.select().from(schema.documents).where(eq(schema.documents.ipoId, IPO_ID));
    await db.insert(schema.financialStatements).values({
      ipoId: IPO_ID, fiscalYear: 2026, basis: 'RESTATED', unit: 'MILLION', periodEnd: '2026-03-31', netWorth: '706.90',
    } as never);
    const at = { ipoId: IPO_ID, tableName: 'financial_statements', rowKey: '2026:RESTATED', fieldName: 'netWorth' };
    await db.insert(schema.fieldSources).values({ ...at, source: 'CHITTORGARH', dataLineage: { method: 'CHITTORGARH_VALUE_FILL', value: '706.90' } } as never);
    await db.insert(schema.documentFieldReceipts).values({
      documentId: rhp.id, tableName: at.tableName, rowKey: at.rowKey, fieldName: at.fieldName, value: '706.89', extractorVersion: 1,
    } as never);

    await run();
    expect((await statement(2026)).netWorth).toBe('706.89');
    const [mark] = await db.select().from(schema.fieldSources).where(and(eq(schema.fieldSources.ipoId, IPO_ID), eq(schema.fieldSources.rowKey, '2026:RESTATED'), eq(schema.fieldSources.fieldName, 'netWorth')));
    expect(mark.source).toBe('DRHP');
    expect(mark.dataLineage).toMatchObject({ method: 'FILING_EXTRACTION', docType: 'RHP' });

    expect(await run()).toMatchObject({ filled: 0, cleared: 0 });
    expect((await statement(2026)).netWorth).toBe('706.89');
  });

  it('shows a hidden draft figure the page confirms, unless a final document printed another (OD-306)', async () => {
    const insertDoc = async (type: 'DRHP' | 'RHP') =>
      (await db.insert(schema.documents).values({ ipoId: IPO_ID, type, url: `https://example.com/d94-${type}-c.pdf`, title: type } as never).returning())[0];
    const draft = await insertDoc('DRHP');
    const final = await insertDoc('RHP');
    await db.insert(schema.financialStatements).values({
      ipoId: IPO_ID, fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2026-03-31', totalIncome: '274.74',
    } as never);
    await db.insert(schema.financialData).values({ ipoId: IPO_ID, netWorth: '70.69' } as never);
    const receipt = (documentId: string, tableName: string, rowKey: string, fieldName: string, value: string) =>
      ({ documentId, tableName, rowKey, fieldName, value, extractorVersion: 1 });
    await db.insert(schema.documentFieldReceipts).values([
      receipt(draft.id, 'financial_statements', '2026:RESTATED', 'totalIncome', '274.74'),
      receipt(draft.id, 'financial_data', '', 'netWorth', '70.69'),
      // The final document printed another net worth: a matching draft number proves nothing there.
      receipt(final.id, 'financial_data', '', 'netWorth', '71.90'),
    ] as never);
    await db.insert(schema.fieldSources).values([
      { ipoId: IPO_ID, tableName: 'financial_statements', rowKey: '2026:RESTATED', fieldName: 'totalIncome', source: 'DRHP' },
      { ipoId: IPO_ID, tableName: 'financial_data', fieldName: 'netWorth', source: 'DRHP' },
    ] as never);
    const shown = async () => {
      const evidence = await loadFigureEvidence(db as never, IPO_ID);
      const rows = await db.select().from(schema.financialStatements).where(eq(schema.financialStatements.ipoId, IPO_ID));
      return {
        income: (gateStatements({ status: 'OPEN' }, rows as never[], evidence).find((r: any) => r.fiscalYear === 2026) as any).totalIncome,
        netWorth: (gateFinancialData({ status: 'OPEN' }, await data(), evidence) as any).netWorth,
      };
    };
    // One field name has a source row per table and year, so the row is named in full.
    const sourceOf = async (tableName: string, rowKey: string, fieldName: string) =>
      (await db.select().from(schema.fieldSources).where(and(
        eq(schema.fieldSources.ipoId, IPO_ID), eq(schema.fieldSources.tableName, tableName),
        eq(schema.fieldSources.rowKey, rowKey), eq(schema.fieldSources.fieldName, fieldName)
      ))).map((r) => r.source);
    expect(await shown()).toEqual({ income: null, netWorth: null });

    await run();
    expect(await shown()).toEqual({ income: '274.74', netWorth: null });
    expect(await sourceOf('financial_statements', '2026:RESTATED', 'totalIncome')).toEqual(['CHITTORGARH']);
    expect(await sourceOf('financial_data', '', 'netWorth')).toEqual(['DRHP']);
    expect(await run()).toMatchObject({ filled: 0, cleared: 0 });
    expect((await shown()).income).toBe('274.74');
  });

  it('corrects older part-year copies of an IPO outside the window, and fills nothing new (OD-309)', async () => {
    await db.update(schema.ipos)
      .set({ status: 'LISTED', closeDate: '2026-01-10', verifierUrl: 'https://www.chittorgarh.com/ipo/dove-soft-ipo/1/' } as never)
      .where(eq(schema.ipos.id, IPO_ID));
    await db.insert(schema.financialData).values({ ipoId: IPO_ID, netWorth: '70.69', totalBorrowing: '12.00', profitFy2022: '3.00' } as never);
    // The captured page with its newest column made a part year, so FY2025 is the latest full one.
    const partYear = HTML.replaceAll("<th class='text-end'>31 Mar 2026</th>", "<th class='text-end'>30 Jun 2026</th>");
    const live = makeChittorgarhValueFillDeps({ db: db as never, redis: noRedis, fetchHtml: async () => partYear, logger: silent });
    const mine = async () => (await live.loadCandidates()).filter((c) => c.ipoId === IPO_ID);
    expect(await mine()).toMatchObject([{ backlog: true }]);

    await runChittorgarhValueFill({ ...live, pageIsOwn: async () => true, loadCandidates: mine });
    expect((await data()).netWorth).toBe('58.28');
    // Neither matches a part-year column, or a printed full year: left as stored.
    expect((await data()).totalBorrowing).toBe('12.00');
    expect((await data()).profitFy2022).toBe('3.00');
    expect((await data()).reservesAndSurplus).toBeNull();
    expect(await statement(2026)).toBeUndefined();
  });

  it('fills profit only where the stored RHP text prints the same number for that year (D104)', async () => {
    await run();
    expect((await statement(2026)).pat).toBeNull(); // no filing text stored
    const [doc] = await db.select().from(schema.documents).where(eq(schema.documents.ipoId, IPO_ID));
    await db.insert(schema.documentPages).values({
      documentId: doc.id,
      pageNumber: 1,
      text: [
        'RESTATED CONSOLIDATED STATEMENT OF PROFIT AND LOSS',
        '(₹ in lakhs)',
        'Particulars 31.03.2026 31.03.2025 31.03.2024',
        'Profit after tax for the year 2,340.00 1,650.00 1,027.00',
      ].join('\n'),
    } as never);
    await run();
    expect((await statement(2026)).pat).toBe('23.40');
    expect((await statement(2024)).pat).toBe('10.27');
    expect((await statement(2025)).pat).toBeNull(); // the filing prints 16.50, the page 16.54
  });

  it('never replaces a figure a document wrote', async () => {
    await db.insert(schema.financialData).values({ ipoId: IPO_ID, netWorth: '71.00' } as never);
    await db.insert(schema.fieldSources).values({ ipoId: IPO_ID, tableName: 'financial_data', fieldName: 'netWorth', source: 'DRHP' } as never);
    await run();
    expect((await data()).netWorth).toBe('71.00');
  });

  it('marks a stored return a filing receipt carries, so the year fill never replaces it (OD-334)', async () => {
    await db.update(schema.ipos).set({ verifierUrl: 'https://www.chittorgarh.com/ipo/dove-soft-ipo/1/' }).where(eq(schema.ipos.id, IPO_ID));
    await db.insert(schema.financialData).values({ ipoId: IPO_ID, roe: '12.67', ronw: '11.91' } as never);
    const [doc] = await db.insert(schema.documents).values({ ipoId: IPO_ID, type: 'RHP', title: 'RHP', url: 'https://example.test/rhp.pdf' } as never).returning();
    await db.insert(schema.documentFieldReceipts).values({ documentId: doc.id, tableName: 'financial_data', rowKey: '', fieldName: 'roe', value: '12.67' } as never);
    const deps = makeKpiPeriodFillDeps({ db: db as never, redis: noRedis, filterPatchUnderHold: (async (_t: unknown, _i: string, _n: string, patch: object) => ({ patch, hold: null })) as never, fetchHtml: async () => '', logger: silent });
    const c = (await deps.loadCandidates()).find((x) => x.ipoId === IPO_ID)!;
    expect(c.stored.roe).toMatchObject({ value: 12.67, filed: true });
    expect(c.stored.ronw).toMatchObject({ value: 11.91, filed: false });
  });

  it('loads unsourced debt to equity and the statement rows for the year proof, and hides nothing it can prove (OD-304)', async () => {
    await db.update(schema.ipos).set({ verifierUrl: 'https://www.chittorgarh.com/ipo/dove-soft-ipo/1/' }).where(eq(schema.ipos.id, IPO_ID));
    await db.insert(schema.financialData).values({ ipoId: IPO_ID, debtToEquity: '0.18' } as never);
    await db.insert(schema.financialStatements).values({
      ipoId: IPO_ID, fiscalYear: 2025, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2025-03-31', debtToEquity: '0.55',
    } as never);
    const deps = makeKpiPeriodFillDeps({ db: db as never, redis: noRedis, filterPatchUnderHold: (async (_t: unknown, _i: string, _n: string, patch: object) => ({ patch, hold: null })) as never, fetchHtml: async () => '', logger: silent });
    const c = (await deps.loadCandidates()).find((x) => x.ipoId === IPO_ID)!;
    expect(c.stored.debtToEquity).toMatchObject({ value: 0.18, source: null });
    expect(c.statements).toEqual([expect.objectContaining({ fiscalYear: 2025, periodEnd: '2025-03-31', debtToEquity: 0.55 })]);
    await deps.save(c, { stamps: { debtToEquity: { fy: 2025, v: 0.55 } }, replace: { debtToEquity: 0.55 } }, Date.parse('2026-12-24T00:00:00Z'));
    expect((await data()).debtToEquity).toBe('0.55');
    expect((await data()).kpiPeriods).toMatchObject({ debtToEquity: { fy: 2025, v: 0.55 } });
  });
});
