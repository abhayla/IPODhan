import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readChittorgarhFinancialPeriods } from '../../../src/scrapers/chittorgarh-detail-financials.js';
import {
  applySecondSiteHold,
  compareWithSecondSite,
  secondSiteFindings,
  createSecondSiteCheck,
  secondSiteApplies,
  recordSecondSiteFindings,
  type DocumentStatementRow,
  type OpenSecondSiteFailure,
} from '../../../src/services/second-site-financials.js';

const page = (slug: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../fixtures/chittorgarh/chittorgarh-${slug}-financials-2026-12-23.html`, import.meta.url)),
    'utf8'
  );

const OSWAL = readChittorgarhFinancialPeriods(page('oswal-cables'));
const CONCEPTIA = readChittorgarhFinancialPeriods(page('conceptia-technologies'));

// Oswal Cables as ipodhan.com showed it on 2026-12-23 (read from its draft document).
const row = (fiscalYear: number, totalIncome: number, ebitda: number, pat: number, netWorth: number): DocumentStatementRow => ({
  fiscalYear,
  basis: 'RESTATED',
  unit: 'CRORE',
  totalIncome,
  ebitda,
  pat,
  netWorth,
});
const OSWAL_DOC = [
  row(2023, 338.28, 26.17, 11.2, 52.11),
  row(2024, 504.46, 39.48, 26.74, 78.95),
  row(2025, 638.9, 58.67, 29.77, 108.58),
];

const cellOf = (r: ReturnType<typeof compareWithSecondSite>, fy: number, field: string) =>
  r.cells.find((c) => c.fiscalYear === fy && c.field === field);

describe('readChittorgarhFinancialPeriods: the whole table by period end date', () => {
  it('reads every column of a mainboard page, the part-year one included', () => {
    if (!('periods' in OSWAL)) throw new Error(JSON.stringify(OSWAL));
    expect(OSWAL.periods.map((p) => p.end)).toEqual(['2026-09-30', '2026-03-31', '2025-03-31', '2024-03-31']);
    expect(OSWAL.consolidated).toBeNull();
    expect(OSWAL.periods[1].values).toEqual({
      totalAssets: 571.66,
      totalIncome: 626.47,
      pat: 28.93,
      ebitda: 56.97,
      netWorth: 137.45,
      reserves: 42.95,
      totalBorrowing: 233.32,
    });
  });

  it('reads the stated basis of a consolidated SME page', () => {
    if (!('periods' in CONCEPTIA)) throw new Error(JSON.stringify(CONCEPTIA));
    expect(CONCEPTIA.consolidated).toBe(true);
    expect(CONCEPTIA.periods).toHaveLength(4);
  });

  it('says absent or refused instead of guessing', () => {
    expect(readChittorgarhFinancialPeriods('<html></html>')).toEqual({ absent: true });
    expect(readChittorgarhFinancialPeriods(page('oswal-cables').replace('Amount in', 'Figures in'))).toHaveProperty('refused');
  });
});

describe('compareWithSecondSite', () => {
  const result = compareWithSecondSite(OSWAL_DOC, OSWAL);

  it('Oswal: the EBITDA differs and is a mismatch with both numbers; income, profit and net worth match', () => {
    expect(cellOf(result, 2024, 'ebitda')).toMatchObject({ verdict: 'mismatch', ours: 39.48, theirs: 34.28, periodEnd: '2024-03-31' });
    expect(cellOf(result, 2025, 'ebitda')).toMatchObject({ verdict: 'mismatch', ours: 58.67, theirs: 53.63 });
    for (const f of ['totalIncome', 'pat', 'netWorth']) {
      expect(cellOf(result, 2024, f)?.verdict).toBe('match');
      expect(cellOf(result, 2025, f)?.verdict).toBe('match');
    }
  });

  it('a year they do not print is unwitnessed, never compared with a neighbouring column', () => {
    expect(cellOf(result, 2023, 'totalIncome')).toMatchObject({ verdict: 'unwitnessed', theirs: null });
  });

  it('their newer full year flags the missing newer document', () => {
    expect(result.newerPeriods).toEqual(['2026-03-31']);
  });

  it('their part-year column alone is not a missing document', () => {
    const current = compareWithSecondSite([...OSWAL_DOC, row(2026, 626.47, 56.97, 28.93, 137.45)], OSWAL);
    expect(current.newerPeriods).toEqual([]);
  });

  it('a lakh document that equals their crore figure after conversion is a match', () => {
    const lakh = compareWithSecondSite([{ fiscalYear: 2024, basis: 'RESTATED', unit: 'LAKH', totalIncome: '50446.00' }], OSWAL);
    expect(cellOf(lakh, 2024, 'totalIncome')?.verdict).toBe('match');
  });

  it('tolerance: within 0.5% matches, beyond it does not', () => {
    const at = (v: number) =>
      cellOf(compareWithSecondSite([{ fiscalYear: 2024, basis: 'RESTATED', unit: 'CRORE', totalIncome: v }], OSWAL), 2024, 'totalIncome')?.verdict;
    expect(at(506.9)).toBe('match');
    expect(at(507.1)).toBe('mismatch');
  });

  it('a standalone document column is not compared with a consolidated table', () => {
    const r = compareWithSecondSite([{ fiscalYear: 2025, basis: 'STANDALONE', unit: 'CRORE', totalIncome: 1 }], CONCEPTIA);
    expect(cellOf(r, 2025, 'totalIncome')).toMatchObject({ verdict: 'unwitnessed', theirs: null });
  });

  it('a part-year document row is compared with the same end date only', () => {
    const r = compareWithSecondSite(
      [{ fiscalYear: 2027, periodEnd: '2026-09-30', basis: 'RESTATED', unit: 'CRORE', totalIncome: 657.11 }],
      OSWAL
    );
    expect(cellOf(r, 2027, 'totalIncome')?.verdict).toBe('match');
  });

  it('a blank document value is never filled from their figure', () => {
    const r = compareWithSecondSite([{ fiscalYear: 2024, basis: 'RESTATED', unit: 'CRORE', totalIncome: null }], OSWAL);
    expect(r.cells).toEqual([]);
  });

  it('their page unreadable: every value is unwitnessed and nothing is flagged', () => {
    const r = compareWithSecondSite(OSWAL_DOC, { refused: 'HTTP 503' });
    expect(r.cells.every((c) => c.verdict === 'unwitnessed')).toBe(true);
    expect(r.newerPeriods).toEqual([]);
    expect(r.witnessProblem).toBe('HTTP 503');
  });
});

describe('applySecondSiteHold', () => {
  const cells = compareWithSecondSite(OSWAL_DOC, OSWAL).cells;
  const stored = { fiscalYear: 2024, basis: 'RESTATED', totalIncome: '504.46', ebitda: '39.48', pat: '26.74' };
  const on = { enabled: true, ipo: { status: 'UPCOMING' } };

  it('switch on: only the mismatched value of that year goes blank', () => {
    const r = applySecondSiteHold(stored, cells, on);
    expect(r.row).toEqual({ ...stored, ebitda: null });
    expect(r.held).toEqual(['ebitda']);
  });

  it('switch off (the default), a closed IPO, or an admin lock holds nothing', () => {
    expect(applySecondSiteHold(stored, cells, { enabled: false, ipo: { status: 'UPCOMING' } }).row).toEqual(stored);
    expect(applySecondSiteHold(stored, cells, { enabled: true, ipo: { status: 'LISTED', listingDate: '2020-01-01' } }).row).toEqual(stored);
    expect(applySecondSiteHold(stored, cells, { ...on, protectedColumns: new Set(['ebitda']) }).row).toEqual(stored);
  });
});

describe('secondSiteFindings: what the nightly list is told', () => {
  const findings = secondSiteFindings(compareWithSecondSite(OSWAL_DOC, OSWAL), () => 212);

  it('lists each mismatch with both numbers, the period and the document page', () => {
    const m = findings.filter((f) => f.ruleId === 'SECOND_SITE_MISMATCH');
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({ tableName: 'financial_statements', fieldName: 'ebitda', rowKey: '2024:RESTATED', extractedValue: '39.48' });
    expect(m[0].cause).toBe('document 39.48 vs second site 34.28 (Rs crore), period ending 2024-03-31, document page 212');
  });

  it('flags the missing newer document and names the unwitnessed values once', () => {
    expect(findings.filter((f) => f.ruleId === 'NEWER_DOCUMENT_MISSING')).toHaveLength(1);
    const u = findings.filter((f) => f.ruleId === 'SECOND_SITE_UNWITNESSED');
    expect(u).toHaveLength(1);
    expect(u[0].cause).toContain('FY2023 totalIncome');
  });
});

const open = (over: Partial<OpenSecondSiteFailure> = {}): OpenSecondSiteFailure => ({
  tableName: 'financial_statements',
  fieldName: 'ebitda',
  rowKey: '2024:RESTATED',
  ruleId: 'SECOND_SITE_MISMATCH',
  extractedValue: '39.48',
  cause: 'document 39.48 vs second site 34.28 (Rs crore), period ending 2024-03-31, document page 133',
  ...over,
});
const statement = () => ({ fiscalYear: 2024, basis: 'RESTATED', unit: 'CRORE', totalIncome: '504.46', ebitda: '39.48' as string | null });
const DOWN = { refused: 'HTTP 503' };

describe('the hold when the second site cannot be read (W2)', () => {
  const check = (failures: OpenSecondSiteFailure[], witness = DOWN as Parameters<typeof createSecondSiteCheck>[0]['witness']) =>
    createSecondSiteCheck({ witness, open: failures, enabled: true, ipo: { status: 'OPEN' } });

  it('keeps a value with an open mismatch blank', () => {
    expect(check([open()]).hold(statement()).row).toMatchObject({ ebitda: null, totalIncome: '504.46' });
  });

  it('does not hold a value the document now reads differently, or one with no open mismatch', () => {
    expect(check([open({ extractedValue: '34.28' })]).hold(statement()).held).toEqual([]);
    expect(check([open({ ruleId: 'some_other_rule' })]).hold(statement()).held).toEqual([]);
    expect(check([]).hold(statement()).held).toEqual([]);
  });

  it('keeps it blank when the page no longer prints that period', () => {
    const other = { periods: [{ end: '2025-03-31', values: {} }], consolidated: null };
    expect(check([open()], other).hold(statement()).held).toEqual(['ebitda']);
  });
});

describe('recordSecondSiteFindings', () => {
  const store = (failures: OpenSecondSiteFailure[]) => ({
    recordFailure: vi.fn(async (r: unknown) => r),
    markResolved: vi.fn(async () => 1),
    findUnresolvedForIPO: vi.fn(async () => failures),
  });
  const args = (s: ReturnType<typeof store>, rows: DocumentStatementRow[], o: { witness?: typeof OSWAL; held?: string[] } = {}) => ({
    store: s,
    ipoId: 'ipo',
    documentId: null,
    documentSha256: null,
    rankAttempted: 'DRHP',
    result: compareWithSecondSite(rows, o.witness ?? OSWAL),
    pageOf: () => 133,
    presentRowKeys: new Set(rows.map((r) => `${r.fiscalYear}:${r.basis}`)),
    heldCells: new Set(o.held ?? []),
  });
  const ebitdaRow: DocumentStatementRow = { fiscalYear: 2024, basis: 'RESTATED', unit: 'CRORE', ebitda: 39.48 };

  it('a repeated mismatch adds no second open row (W4)', async () => {
    const s = store([open({ cause: 'document 39.48 vs second site 34.28 (Rs crore), period ending 2024-03-31, document page 133' })]);
    await recordSecondSiteFindings(args(s, [ebitdaRow]));
    expect(s.recordFailure.mock.calls.filter(([r]) => (r as OpenSecondSiteFailure).ruleId === 'SECOND_SITE_MISMATCH')).toEqual([]);
    expect(s.markResolved).not.toHaveBeenCalled();
  });

  it('a mismatch with new numbers replaces the old open row, for its own rule only (W4, W5)', async () => {
    const s = store([open({ cause: 'document 41 vs second site 34.28', extractedValue: '41' })]);
    await recordSecondSiteFindings(args(s, [ebitdaRow]));
    expect(s.markResolved).toHaveBeenCalledWith('ipo', 'financial_statements', 'ebitda', '2024:RESTATED', 'SECOND_SITE_MISMATCH');
  });

  it('closes a mismatch whose year is gone, or whose value is no longer stored (W3)', async () => {
    const gone = store([open({ rowKey: '2019:RESTATED' })]);
    await recordSecondSiteFindings(args(gone, [ebitdaRow]));
    expect(gone.markResolved).toHaveBeenCalledWith('ipo', 'financial_statements', 'ebitda', '2019:RESTATED', 'SECOND_SITE_MISMATCH');

    const emptied = store([open()]);
    await recordSecondSiteFindings(args(emptied, [{ ...ebitdaRow, ebitda: null }]));
    expect(emptied.markResolved).toHaveBeenCalledTimes(1);
  });

  it('keeps a mismatch open when the value is blank because it was held (W3)', async () => {
    const s = store([open({ cause: 'document 39.48 vs second site 34.28; held blank' })]);
    await recordSecondSiteFindings(args(s, [{ ...ebitdaRow, ebitda: null }]));
    expect(s.markResolved).not.toHaveBeenCalled();
  });

  it('a value held while the page is down is marked held, so a later run does not close it', async () => {
    const s = store([open()]);
    await recordSecondSiteFindings(args(s, [ebitdaRow], { witness: DOWN as never, held: ['2024:RESTATED|ebitda'] }));
    const written = s.recordFailure.mock.calls.map(([r]) => r as OpenSecondSiteFailure);
    expect(written.find((r) => r.ruleId === 'SECOND_SITE_MISMATCH')?.cause).toContain('held blank');
  });
});

describe('secondSiteApplies: up to 30 IST days after listing (OD-293)', () => {
  // 00:30 IST on 24 Dec 2026.
  const now = new Date('2026-12-23T19:00:00Z');
  it.each([
    [{ status: 'UPCOMING' }, true],
    [{ status: 'OPEN' }, true],
    [{ status: 'CLOSED', closeDate: '2026-08-01' }, true],
    [{ status: 'LISTED', listingDate: '2026-11-24' }, true],
    [{ status: 'LISTED', listingDate: '2026-11-23' }, false],
    [{ status: 'LISTED', listingDate: null, closeDate: '2026-12-01' }, true],
    [{ status: 'LISTED', listingDate: null, closeDate: '2026-10-01' }, false],
    [{ status: 'LISTED' }, true],
    [{ status: 'WITHDRAWN' }, false],
  ])('%j -> %s', (ipo, expected) => {
    expect(secondSiteApplies(ipo, now)).toBe(expected);
  });
});

describe('compareWithSecondSite: their net worth row contradicts their own reserves', () => {
  // Vishwas Refoils: their table prints FY26 net worth 3.87 beside reserves 8.38 (the net worth years are
  // swapped). Its RHP prints 3.88 (FY24) and 15.06 (FY26), which is what we hold.
  const VISHWAS = readChittorgarhFinancialPeriods(
    readFileSync(
      fileURLToPath(new URL('../../fixtures/chittorgarh/chittorgarh-vishwas-refoils-financials-2026-12-24.html', import.meta.url)),
      'utf8'
    )
  );
  const doc: DocumentStatementRow[] = [
    { fiscalYear: 2024, basis: 'RESTATED', unit: 'LAKH', netWorth: 387.69, totalIncome: 7979 },
    { fiscalYear: 2026, basis: 'RESTATED', unit: 'LAKH', netWorth: 1506.2, totalIncome: 31027 },
  ];

  it('does not use any of their net worth figures, and still checks the other rows', () => {
    const result = compareWithSecondSite(doc, VISHWAS);
    for (const fy of [2024, 2026]) {
      expect(cellOf(result, fy, 'netWorth')).toMatchObject({ verdict: 'unwitnessed', theirs: null });
      expect(cellOf(result, fy, 'totalIncome')?.verdict).toBe('match');
    }
  });

  it('keeps witnessing a net worth row that is consistent', () => {
    expect(cellOf(compareWithSecondSite(OSWAL_DOC, OSWAL), 2025, 'netWorth')?.verdict).not.toBe('unwitnessed');
  });
});
