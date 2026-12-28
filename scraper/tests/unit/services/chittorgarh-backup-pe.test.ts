import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readChittorgarhBackupPe, readChittorgarhFinancialData, readChittorgarhFinancialPeriods, readChittorgarhKpiPeriods } from '../../../src/scrapers/chittorgarh-detail-financials.js';
import { planChittorgarhFill, provenanceKey, type FillPlanInput } from '../../../src/services/chittorgarh-value-fill-plan.js';

// OD-331. Real pages, captured 24 Dec 2026; the printed pre-issue P/E and upper price of each.
const page = (name: string) =>
  readFileSync(new URL(`../../fixtures/chittorgarh/chittorgarh-${name}-detail-2026-12-24.html`, import.meta.url), 'utf8');

describe('readChittorgarhBackupPe', () => {
  it.each([
    ['alps-digital-devices', 118, 9.28],
    ['govindah-nutrition', 178, 16.39],
    ['a-j-packaging', 180, 17.65],
  ])('%s: takes the printed pre-issue P/E the page figures prove', (name, cap, pe) => {
    expect(readChittorgarhBackupPe(page(name), cap)).toEqual({ pe, fiscalYear: 2026, priceCap: cap });
  });

  it('gives a loss-making company no P/E', () => {
    expect(readChittorgarhBackupPe(page('atomberg-technologies'), 127)).not.toHaveProperty('pe');
  });

  it('refuses a P/E that is not the upper price over the printed EPS', () => {
    expect(readChittorgarhBackupPe(page('alps-digital-devices'), 150)).toHaveProperty('refused');
  });

  it('refuses when the year profit does not give the printed EPS', () => {
    const wrong = page('alps-digital-devices').replaceAll('16.53', '8.27');
    expect(readChittorgarhBackupPe(wrong, 118)).toHaveProperty('refused');
  });

  it('has nothing to say without an upper price', () => {
    expect(readChittorgarhBackupPe(page('alps-digital-devices'), null)).toEqual({ absent: true });
  });
});

describe('planChittorgarhFill: backup P/E', () => {
  const html = page('alps-digital-devices');
  const input = (over: Partial<FillPlanInput> = {}): FillPlanInput => ({
    table: readChittorgarhFinancialPeriods(html),
    reads: readChittorgarhFinancialData(html),
    kpi: readChittorgarhKpiPeriods(html),
    statements: [],
    financialData: null,
    provenance: new Map(),
    receipts: [],
    finalDocumentFiled: false,
    adminHeld: new Set(),
    backupPe: readChittorgarhBackupPe(html, 118),
    ...over,
  });
  const cell = (plan: ReturnType<typeof planChittorgarhFill>, column: string) => plan.financialData.find((c) => c.column === column);
  const mine = (value: string) => ({ source: 'CHITTORGARH', marked: true, markedValue: value });

  it('writes the P/E and its year', () => {
    const plan = planChittorgarhFill(input());
    expect(cell(plan, 'backupPe')?.value).toBe('9.28');
    expect(cell(plan, 'backupPeYear')?.value).toBe('2026');
    expect(cell(plan, 'backupPeCap')?.value).toBe('118.00');
    expect(cell(plan, 'peRatio')).toBeUndefined();
  });

  it('takes its own P/E back when the page stops proving it', () => {
    const plan = planChittorgarhFill(
      input({
        backupPe: { refused: 'loss: no P/E' },
        financialData: { backupPe: '9.28', backupPeYear: 2026, backupPeCap: '118.00' },
        provenance: new Map([
          [provenanceKey('financial_data', '', 'backupPe'), mine('9.28')],
          [provenanceKey('financial_data', '', 'backupPeYear'), mine('2026')],
          [provenanceKey('financial_data', '', 'backupPeCap'), mine('118.00')],
        ]),
      })
    );
    expect(cell(plan, 'backupPe')?.value).toBeNull();
    expect(cell(plan, 'backupPeYear')?.value).toBeNull();
    expect(cell(plan, 'backupPeCap')?.value).toBeNull();
  });
});

describe('readChittorgarhBackupPe: consolidated figures', () => {
  it('gives no backup where the profit may hold a minority share', () => {
    const consolidated = page('alps-digital-devices') + '<h2>Company Financials (Restated Consolidated)</h2>';
    expect(readChittorgarhBackupPe(consolidated, 118)).toEqual({ refused: "consolidated figures: owners' share of the profit not shown" });
  });
});
