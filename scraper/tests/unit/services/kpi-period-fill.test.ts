// E-kpi-part-year-return: a part-year return is never stored or shown as a yearly one. Pages are the live captures:
// Paluck prints a part year "Feb 28, 2026" before "Mar 31, 2025"; Kwick prints two full years.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { readChittorgarhKpiPeriods } from '../../../src/scrapers/chittorgarh-detail-financials.js';
import { extractFinancialsFromDetailHtml } from '../../../src/scrapers/chittorgarh-detail-fields.js';
import { kpiColumns } from '../../../src/scrapers/chittorgarh-kpi-column.js';
import { decideKpiPeriods, runKpiPeriodFill, KPI_PERIOD_REREAD_MS, KPI_PERIOD_RETRY_MS, type KpiPeriodCandidate } from '../../../src/services/kpi-period-fill.js';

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
  it.each([['DRHP', 19.55], ['ADMIN', 35.45], [null, 22.1]])('never replaces a %s value it did not write', (source, value) => {
    expect(decideKpiPeriods({ roe: stored(value as number, source as string | null) }, null, page)).toEqual({ stamps: {}, replace: {} });
  });
  it('claims nothing the page does not prove', () => {
    expect(decideKpiPeriods({ postIpoEps: stored(16.8, 'CHITTORGARH') }, null, page)).toEqual({ stamps: {}, replace: {} });
  });
});

describe('runKpiPeriodFill', () => {
  const candidate = (slug: string, live: boolean, checkedAt?: number): KpiPeriodCandidate => ({
    ipoId: slug, slug, companyName: 'x', verifierUrl: `u/${slug}`, live,
    stored: { roe: stored(1, null) }, periods: checkedAt ? { checkedAt } : null,
  });

  it('reads open and upcoming issues first, up to the cap, and leaves out rows checked today', async () => {
    const read: string[] = [];
    const summary = await runKpiPeriodFill(
      {
        loadCandidates: async () => [candidate('listed', false), candidate('open', true), candidate('fresh', true, Date.parse('2026-12-23T00:00:00Z')), candidate('old', false)],
        fetchHtml: async (url) => { read.push(url); return ''; },
        pageIsOwn: async () => true,
        save: async () => [],
        logger: { info: vi.fn(), warn: vi.fn() },
        now: () => Date.parse('2026-12-23T01:00:00Z'),
      },
      2
    );
    expect(read).toEqual(['u/open', 'u/listed']);
    expect(summary).toMatchObject({ candidates: 4, read: 2, deferred: 1 });
  });
});

describe('a page that cannot be read', () => {
  it('is remembered, so it does not hold its place at the head of every cycle', async () => {
    const saved: number[] = [];
    const now = Date.parse('2026-12-23T01:00:00Z');
    const summary = await runKpiPeriodFill({
      loadCandidates: async () => [{ ipoId: 'a', slug: 'a', companyName: 'x', verifierUrl: 'u', live: false, stored: { roe: stored(1, null) }, periods: null }],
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
