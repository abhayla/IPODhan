// E-kpi-part-year-return: a part-year return is never stored or shown as a yearly one. Pages are the live captures:
// Paluck prints a part year "Feb 28, 2026" before "Mar 31, 2025"; Kwick prints two full years.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { readChittorgarhKpiPeriods } from '../../../src/scrapers/chittorgarh-detail-financials.js';
import { extractFinancialsFromDetailHtml } from '../../../src/scrapers/chittorgarh-detail-fields.js';
import { kpiColumns } from '../../../src/scrapers/chittorgarh-kpi-column.js';
import { decideKpiPeriods, makeKpiPeriodFillDeps, runKpiPeriodFill, KPI_PERIOD_REREAD_MS, KPI_PERIOD_RETRY_MS, type KpiPeriodCandidate } from '../../../src/services/kpi-period-fill.js';

const FIX = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '../../fixtures/chittorgarh');
const read = (f: string) => readFileSync(nodePath.join(FIX, f), 'utf8');
const PALUCK = read('chittorgarh-paluck-technologies-detail.html');
const KWICK = read('chittorgarh-kwick-forensic-solutions-detail.html');

describe('which KPI column is a yearly figure', () => {
  it('takes the latest 31 March column and lists the later part year', () => {
    expect(kpiColumns(['KPI', 'Sep 30, 2025', 'Mar 31, 2025'])).toEqual({ full: { fiscalYear: 2025, index: 2 }, laterPartYear: [1] });
    expect(kpiColumns(['KPI', 'Sep 30, 2025'])).toEqual({ full: null, laterPartYear: [] });
  });

  it('the legacy extractor stores the full-year column, not the part year', () => {
    const page = readChittorgarhKpiPeriods(PALUCK)!;
    const legacy = extractFinancialsFromDetailHtml(PALUCK)!;
    expect(page.fiscalYear).toBe(2025);
    expect(legacy.ronw).toBe(page.full.ronw);
    expect(page.partYear.ronw).not.toContain(legacy.ronw);
  });

  it('claims no post-issue EPS or P/E when a part year is newer than the full year', () => {
    const page = readChittorgarhKpiPeriods(PALUCK)!;
    expect(page.full.preIpoEps).toBeDefined();
    expect(page.full.postIpoEps).toBeUndefined();
    expect(page.full.peRatio).toBeUndefined();
    expect(readChittorgarhKpiPeriods(KWICK)!.full.postIpoEps).toBeDefined();
  });
});

const page = { fiscalYear: 2025, full: { roe: 35.45, ronw: 35.45, preIpoEps: 15.36 }, partYear: { roe: [19.55], ronw: [19.55] } };
const stored = (value: number, source: string | null) => ({ value, source });

describe('decideKpiPeriods', () => {
  it('stamps a stored full-year figure', () => {
    expect(decideKpiPeriods({ preIpoEps: stored(15.36, null) }, null, page)).toEqual({ stamps: { preIpoEps: { fy: 2025, v: 15.36 } }, replace: {} });
  });
  it.each(['CHITTORGARH', null])('replaces a part-year figure (source %s) with the full year', (source) => {
    expect(decideKpiPeriods({ roe: stored(19.55, source) }, null, page)).toEqual({ stamps: { roe: { fy: 2025, v: 35.45 } }, replace: { roe: 35.45 } });
  });
  it.each([['DRHP', 19.55], ['ADMIN', 35.45]])('never replaces a %s value it did not write', (source, value) => {
    expect(decideKpiPeriods({ roe: stored(value as number, source as string | null) }, null, page)).toEqual({ stamps: {}, replace: {} });
  });
  it('claims nothing the page does not prove', () => {
    expect(decideKpiPeriods({ postIpoEps: stored(16.8, 'CHITTORGARH') }, null, page)).toEqual({ stamps: {}, replace: {} });
  });
});

describe('runKpiPeriodFill', () => {
  const candidate = (slug: string, status: string, closeDate: string | null, checkedAt?: number): KpiPeriodCandidate => ({
    ipoId: slug, slug, companyName: 'x', verifierUrl: `u/${slug}`, status, closeDate,
    stored: { roe: stored(1, null) }, periods: checkedAt ? { checkedAt } : null,
  });

  const run = async (rows: KpiPeriodCandidate[], cap?: number) => {
    const read: string[] = [];
    const summary = await runKpiPeriodFill(
      {
        loadCandidates: async () => rows,
        fetchHtml: async (url) => { read.push(url.slice(2)); return ''; },
        pageIsOwn: async () => true,
        save: async () => [],
        logger: { info: vi.fn(), warn: vi.fn() },
        // 24 Dec 2026, 06:30 IST
        now: () => Date.parse('2026-12-24T01:00:00Z'),
      },
      cap
    );
    return { read, summary };
  };

  it('reads only open, upcoming and closed-within-7-days issues (requirement 1.17)', async () => {
    const { read, summary } = await run([
      candidate('open', 'OPEN', '2026-12-26'),
      candidate('upcoming-no-date', 'UPCOMING', null),
      candidate('six-days', 'CLOSED', '2026-12-18'),
      candidate('seven-days', 'LISTED', '2026-12-17'),
      candidate('eight-days', 'LISTED', '2026-12-16'),
      candidate('old-never-read', 'LISTED', '2025-11-01'),
      candidate('closed-no-date', 'CLOSED', null),
      candidate('withdrawn', 'WITHDRAWN', '2026-12-20'),
    ]);
    expect(read).toEqual(['open', 'upcoming-no-date', 'six-days', 'seven-days']);
    expect(summary).toMatchObject({ candidates: 4, read: 4, deferred: 0 });
  });

  it('reads never-checked rows first, up to the cap, and leaves out rows checked today', async () => {
    const { read, summary } = await run([
      candidate('yesterday', 'OPEN', '2026-12-26', Date.parse('2026-12-23T00:00:00Z')),
      candidate('never', 'OPEN', '2026-12-26'),
      candidate('today', 'OPEN', '2026-12-26', Date.parse('2026-12-24T00:00:00Z')),
      candidate('never-2', 'CLOSED', '2026-12-20'),
    ], 2);
    expect(read).toEqual(['never', 'never-2']);
    expect(summary).toMatchObject({ candidates: 4, read: 2, deferred: 1 });
  });
});

describe('the loaded candidate', () => {
  it('carries the status and closing date the window is decided on', async () => {
    const row = { id: 'a', slug: 'a', companyName: 'x', verifierUrl: 'u', status: 'CLOSED', closeDate: '2026-12-20', roe: '1.00' };
    const deps = makeKpiPeriodFillDeps({ db: { execute: async () => ({ rows: [row] }) } as never, redis: {} as never, filterPatchUnderHold: async () => ({ patch: {}, hold: null }), fetchHtml: async () => '', logger: { info: vi.fn(), warn: vi.fn() } });
    expect((await deps.loadCandidates())[0]).toMatchObject({ status: 'CLOSED', closeDate: '2026-12-20' });
  });
});

describe('a page that cannot be read', () => {
  it('is remembered, so it does not hold its place at the head of every cycle', async () => {
    const saved: number[] = [];
    const now = Date.parse('2026-12-23T01:00:00Z');
    const summary = await runKpiPeriodFill({
      loadCandidates: async () => [{ ipoId: 'a', slug: 'a', companyName: 'x', verifierUrl: 'u', status: 'CLOSED', closeDate: '2026-12-20', stored: { roe: stored(1, null) }, periods: null }],
      fetchHtml: async () => { throw new Error('404'); },
      pageIsOwn: async () => true,
      save: async (_c, _d, checkedAt) => { saved.push(checkedAt); return []; },
      logger: { info: vi.fn(), warn: vi.fn() },
      now: () => now,
    });
    expect(summary.failed).toHaveLength(1);
    // Recorded as checked, and due again in two hours rather than twenty.
    expect(saved).toEqual([now - KPI_PERIOD_REREAD_MS + KPI_PERIOD_RETRY_MS]);
  });
});

// E-fin-kpi-stale (OD-304): a stored ratio with no source record is unproven. Accord's live page, 24 Dec 2026: production
// holds its nine-months-to-31-Dec-2025 column (ROE 12.67, RoNW 11.91, debt/equity 0.18); FY2025 prints 43.90 / 28.10 / 0.55.
const ACCORD = read('chittorgarh-accord-transformer-kpi-2026-12-24.html');

describe('a stored ratio with no source record (OD-304)', () => {
  const accord = readChittorgarhKpiPeriods(ACCORD)!;
  const full = { roe: 43.9, ronw: 28.1, debtToEquity: 0.55 };

  it('reads debt to equity of the latest full year beside the returns', () => {
    expect(accord.full).toMatchObject(full);
    expect(accord.fiscalYear).toBe(2025);
  });

  it('is replaced by the page’s full-year figure, debt to equity excepted', () => {
    const out = decideKpiPeriods({ roe: stored(12.67, null), ronw: stored(11.91, null), debtToEquity: stored(0.18, null) }, null, accord);
    expect(out.replace).toEqual({ roe: full.roe, ronw: full.ronw });
    expect(out.stamps).not.toHaveProperty('debtToEquity');
  });

  // Chittorgarh's "Debt/Equity" holds Net Debt to Equity on some pages (TMC Transformers: 0.13 for 0.66), OD-334.
  it.each([null, 'CHITTORGARH', 'DRHP'])('takes no debt to equity from the page, stored source %s', (source) => {
    expect(decideKpiPeriods({ debtToEquity: stored(0.66, source) }, null, accord)).toEqual({ stamps: {}, replace: {} });
  });

  it('claims no year for a stored debt to equity that equals the page figure', () => {
    expect(decideKpiPeriods({ debtToEquity: stored(0.55, 'CHITTORGARH') }, null, accord)).toEqual({ stamps: {}, replace: {} });
  });

  it('never replaces a figure a filing receipt carries, whatever source is recorded', () => {
    for (const source of [null, 'CHITTORGARH']) {
      const out = decideKpiPeriods({ roe: { ...stored(12.67, source), filed: true } }, null, accord);
      expect(out).toEqual({ stamps: {}, replace: {} });
    }
  });

  it('is replaced even when it matches no column of the page', () => {
    expect(decideKpiPeriods({ roe: stored(35.89, null) }, null, accord).replace).toEqual({ roe: 43.9 });
  });

  it('stays when the offer document’s latest full year prints it', () => {
    const statements = [{ fiscalYear: 2025, periodEnd: '2025-03-31', roe: '35.89', debtToEquity: '0.40' }];
    expect(decideKpiPeriods({ roe: stored(35.89, null), debtToEquity: stored(0.4, null) }, null, accord, statements)).toEqual({ stamps: {}, replace: {} });
  });

  it('is not replaced by a page whose full year is older than the document’s', () => {
    const statements = [{ fiscalYear: 2026, periodEnd: '2026-03-31', roe: '30.00' }];
    expect(decideKpiPeriods({ roe: stored(35.89, null) }, null, accord, statements)).toEqual({ stamps: {}, replace: {} });
  });

  it('never replaces an admin-saved figure that has no source row', () => {
    const periods = { debtToEquity: { fy: null, v: 0.18 } };
    expect(decideKpiPeriods({ debtToEquity: stored(0.18, null) }, periods, accord)).toEqual({ stamps: {}, replace: {} });
  });

  it('marks an admin-sourced debt to equity saved before this rule as final, so it stays shown', () => {
    expect(decideKpiPeriods({ debtToEquity: stored(0.18, 'ADMIN') }, null, accord)).toEqual({ stamps: { debtToEquity: { fy: null, v: 0.18 } }, replace: {} });
  });

  it('leaves earnings per share with no source record blank rather than take the source’s computed one', () => {
    expect(decideKpiPeriods({ preIpoEps: stored(9.99, null), eps: stored(9.99, null) }, null, accord)).toEqual({ stamps: {}, replace: {} });
  });
});
