/**
 * Shriram Food Industry and Eco Fuel Systems (prod, 2026-12-23): the RHP was on file and read, it gave
 * no financial statements, and the page kept printing the draft's figures as final. A figure the final
 * document misread by 10x or 100x was written over the draft's with nothing listed (review of PR 2102),
 * and a year the final document printed, with its figures refused, could be removed (review of PR 2111).
 *
 * Class: every `financial_statements` and `financial_data` figure of an IPO with a final document.
 * Spec basis: data-sourcing-pull-model.md §1 document type order (OD-30); an uncertain value is blank.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown, passed = true) => ({ value: passed ? value : null, check: { passed } });
const extraction = (fields: Record<string, unknown>, unit: string | null = 'LAKH') =>
  ({ unit, fiscal_years: [2025, 2024, 2023], fields }) as never;

/** What extract_rhp emits when it cannot read the statements: every series present and empty. */
const NOTHING_READ = extraction({
  revenue_by_fy: f(null, false),
  total_income_by_fy: f(null, false),
  ebitda_by_fy: f(null, false),
  pat_by_fy: f(null, false),
  net_worth_by_fy: f(null, false),
  eps_basic_by_fy: f(null, false),
});
const series = (a: number, b: number, c: number) => f({ '2023': a, '2024': b, '2025': c });
const read = (scale: number) =>
  extraction({ revenue_by_fy: series(125966.1 * scale, 66604.88 * scale, 135944.79 * scale), pat_by_fy: series(3391.31, 1447.87, 4276.11) });

type Row = Record<string, unknown> & { fiscalYear: number };
const row = (fiscalYear: number, revenue: string | null, pat: string | null, extra: Record<string, unknown> = {}): Row => ({
  id: `row-${fiscalYear}`,
  ipoId: IPO_ID,
  fiscalYear,
  basis: 'RESTATED',
  unit: 'LAKH',
  revenue,
  totalIncome: null,
  ebitda: null,
  pat,
  netWorth: null,
  epsBasic: null,
  epsDiluted: null,
  opCashFlow: null,
  dscr: null,
  rentExpense: null,
  totalAssets: null,
  ...extra,
});
const DRAFT_ROWS = [row(2023, '125966.10', '3391.31'), row(2024, '66604.88', '1447.87'), row(2025, '135944.79', '4276.11')];
const FD_DRAFT = { revenueFy2023: '1259.66', revenueFy2024: '666.05', profitFy2023: '33.91', profitFy2024: '14.48' };

type Receipt = { rowKey: string; fieldName: string; value: string; document: { documentId: string; docType: string; filingDate: null } };
const receipt = (docType: string, rowKey: string, fieldName: string, value: string, documentId = `${docType}-1`): Receipt => ({
  rowKey,
  fieldName,
  value,
  document: { documentId, docType, filingDate: null },
});
const statementReceipts = (docType: string, rows: Row[]) =>
  rows.flatMap((r) =>
    Object.entries(r)
      .filter(([k, v]) => !['id', 'ipoId', 'fiscalYear', 'basis'].includes(k) && v !== null)
      .map(([k, v]) => receipt(docType, `${r.fiscalYear}:RESTATED`, k, String(v)))
  );
const fdReceipts = (docType: string) => Object.entries(FD_DRAFT).map(([k, v]) => receipt(docType, '', k, v));

function makeDeps(opts: { rows?: Row[]; statements?: Receipt[]; financial?: Receipt[]; finalRead?: boolean; protectedColumn?: string } = {}) {
  const table = new Map<number, Row>((opts.rows ?? DRAFT_ROWS).map((r) => [r.fiscalYear, { ...r }]));
  const fd: Record<string, unknown> = {};
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Fixture Ltd', status: 'UPCOMING', registrar: null })) },
    financialStatements: {
      upsert: vi.fn(async (r: Row) => {
        // As the repository does: only the columns given are changed.
        table.set(r.fiscalYear, { ...table.get(r.fiscalYear), ...r });
        return r;
      }),
      listByIpo: vi.fn(async () => [...table.values()].map((r) => ({ ...r }))),
      deleteYears: vi.fn(async (_i: string, _b: string, years: number[]) => years.forEach((y) => table.delete(y))),
    },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows: vi.fn() },
    financialData: {
      upsert: vi.fn(async (r: Record<string, unknown>) => void Object.assign(fd, r)),
      findByIPO: vi.fn(async () => ({ ...FD_DRAFT })),
    },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => opts.finalRead ?? false),
      tableReceipts: vi.fn(async (_i: string, name: string) =>
        name === 'financial_statements'
          ? (opts.statements ?? statementReceipts('DRHP', DRAFT_ROWS))
          : name === 'financial_data'
            ? (opts.financial ?? fdReceipts('DRHP'))
            : []
      ),
    },
    ...(opts.protectedColumn
      ? {
          protectionFilter: vi.fn(async (_i: string, _t: string, data: Record<string, unknown>) => ({
            filtered: Object.fromEntries(Object.entries(data).filter(([k]) => k !== opts.protectedColumn)),
          })),
        }
      : {}),
  } as unknown as FilingPersisterDeps;
  const column = (name: string) => Object.fromEntries([...table.values()].map((r) => [r.fiscalYear, r[name]]));
  return { deps, table, fd, column };
}

const persist = (deps: FilingPersisterDeps, x: never, docType: 'DRHP' | 'RHP' | 'PROSPECTUS', documentId = `${docType}-9`) =>
  persistFilingExtraction(IPO_ID, x, { docType, documentId, apply: true }, deps);

const flags = FEATURE_FLAGS as Record<string, unknown>;
const original = { ...flags };
beforeEach(() => {
  flags.ENABLE_CHILD_TABLE_CONSOLIDATION = false;
});
afterEach(() => {
  Object.assign(flags, original);
});

describe('a final document that cannot read the financial statements', () => {
  it.each(['RHP', 'PROSPECTUS'] as const)('%s: the draft figures are no longer shown', async (docType) => {
    const s = makeDeps();
    await persist(s.deps, NOTHING_READ, docType);
    const blank = { 2023: null, 2024: null, 2025: null };
    expect(s.column('revenue')).toEqual(blank);
    expect(s.column('pat')).toEqual(blank);
    expect(s.fd).toMatchObject({ revenueFy2023: null, revenueFy2024: null, profitFy2023: null, profitFy2024: null });
  });

  it('a read with no unit is no read either', async () => {
    const s = makeDeps();
    await persist(s.deps, extraction({ revenue_by_fy: series(1, 2, 3) }, null), 'RHP');
    expect(Object.values(s.column('revenue')).filter((v) => v !== null)).toEqual([]);
  });

  it('keeps what a price band advert also printed', async () => {
    const advert = receipt('PRICE_BAND_AD', '2025:RESTATED', 'revenue', '135944.79');
    const s = makeDeps({ statements: [...statementReceipts('DRHP', DRAFT_ROWS), advert] });
    await persist(s.deps, NOTHING_READ, 'RHP');
    expect(s.column('revenue')).toEqual({ 2023: null, 2024: null, 2025: '135944.79' });
    expect(s.column('pat')).toEqual({ 2023: null, 2024: null, 2025: null });
  });

  it('keeps a figure with no record of which document printed it', async () => {
    const s = makeDeps({ statements: [], financial: [] });
    await persist(s.deps, NOTHING_READ, 'RHP');
    expect([...s.table.keys()]).toEqual([2023, 2024, 2025]);
    expect(s.fd).toEqual({});
  });

  it('keeps an admin-held figure', async () => {
    const s = makeDeps({ protectedColumn: 'pat' });
    await persist(s.deps, NOTHING_READ, 'RHP');
    expect(s.column('pat')).toEqual({ 2023: '3391.31', 2024: '1447.87', 2025: '4276.11' });
    expect(s.column('revenue')).toEqual({ 2023: null, 2024: null, 2025: null });
  });

  it('a draft read again afterwards writes nothing back', async () => {
    const s = makeDeps({ rows: [], statements: [], financial: [], finalRead: true });
    await persist(s.deps, read(1), 'DRHP');
    expect([...s.table.keys()]).toEqual([]);
    expect(s.fd).toEqual({});
  });

  it('a draft that cannot read them removes nothing', async () => {
    const s = makeDeps();
    await persist(s.deps, NOTHING_READ, 'DRHP');
    expect([...s.table.keys()]).toEqual([2023, 2024, 2025]);
  });
});

describe('a final document that reads only some of the figures', () => {
  it('blanks the draft figures it did not print', async () => {
    const rows = DRAFT_ROWS.map((r) => ({ ...r, ebitda: '7355.00' }));
    const s = makeDeps({ rows, statements: statementReceipts('DRHP', rows) });
    await persist(s.deps, read(1), 'RHP');
    expect(s.column('ebitda')).toEqual({ 2023: null, 2024: null, 2025: null });
    expect(s.column('revenue')).toEqual({ 2023: '125966.1', 2024: '66604.88', 2025: '135944.79' });
  });

  it('keeps a year it printed, blank, when every figure of that year was refused', async () => {
    const older = row(2022, '100000.00', '2000.00');
    const rows = [older, ...DRAFT_ROWS];
    const s = makeDeps({ rows, statements: statementReceipts('DRHP', rows) });
    const x = extraction({
      revenue_by_fy: f({ '2022': -5, '2023': 125966.1, '2024': 66604.88, '2025': 135944.79 }),
    });
    await persist(s.deps, x, 'RHP');
    expect(s.table.get(2022)).toMatchObject({ revenue: null, pat: null });
  });

  it('removes an older year only the draft printed', async () => {
    const older = row(2022, '100000.00', '2000.00');
    const rows = [older, ...DRAFT_ROWS];
    const s = makeDeps({ rows, statements: statementReceipts('DRHP', rows) });
    await persist(s.deps, read(1), 'RHP');
    expect(s.table.has(2022)).toBe(false);
  });
});

describe('a final document figure about 10x or 100x from the draft', () => {
  for (const scale of [10, 100, 0.1, 0.01]) {
    it(`${scale}x: held blank, not written over the draft, and not refilled by the draft`, async () => {
      const s = makeDeps();
      const summary = await persist(s.deps, read(scale), 'RHP');
      expect(s.column('revenue')).toEqual({ 2023: null, 2024: null, 2025: null });
      expect(s.column('pat')).toEqual({ 2023: '3391.31', 2024: '1447.87', 2025: '4276.11' });
      expect(s.fd.revenueFy2023).toBeNull();
      expect(s.fd.revenueFy2024).toBeNull();
      expect(summary.skipped_failed_check.join()).toContain('financial_statements FY2024/RESTATED revenue');
    });
  }

  it('a restatement of a few per cent is written (control)', async () => {
    const s = makeDeps();
    await persist(s.deps, read(1.02), 'RHP');
    const written = s.column('revenue') as Record<string, string>;
    expect(Number(written['2024'])).toBeCloseTo(67936.9776, 4);
    expect(Number(written['2025'])).toBeCloseTo(138663.6858, 4);
  });

  it('a new year the draft never printed is held too, when that column is misread', async () => {
    const s = makeDeps();
    const x = extraction({ revenue_by_fy: f({ '2024': 666048.8, '2025': 1359447.9, '2026': 1500000 }) });
    await persist(s.deps, x, 'RHP');
    expect(s.table.get(2026)?.revenue ?? null).toBeNull();
  });

  it('a second read of the same document holds it again with no draft record left', async () => {
    const own = [receipt('RHP', '2024:RESTATED', 'revenue', '666048.8', 'RHP-9')];
    const s = makeDeps({ rows: [row(2024, null, '1447.87')], statements: own, financial: [] });
    await persist(s.deps, extraction({ revenue_by_fy: f({ '2024': 666048.8 }) }), 'RHP');
    expect(s.column('revenue')).toEqual({ 2024: null });
  });
});

describe('a later, better read', () => {
  it('writes a new year once the misread year beside it is read right', async () => {
    const rows = [row(2023, '125966.10', '3391.31'), row(2024, null, '1447.87'), row(2025, '135944.79', '4276.11'), row(2026, null, null)];
    const own = receipt('RHP', '2026:RESTATED', 'revenue', '150000', 'RHP-9');
    const s = makeDeps({ rows, statements: [...statementReceipts('DRHP', DRAFT_ROWS), own] });
    await persist(s.deps, extraction({ revenue_by_fy: f({ '2024': 66604.88, '2025': 135944.79, '2026': 150000 }) }), 'RHP');
    expect(Number(s.column('revenue')['2026'])).toBe(150000);
  });

  it('removes an older draft-only year an earlier unread final document left blank', async () => {
    const rows = [row(2022, '100000.00', '2000.00'), ...DRAFT_ROWS];
    const s = makeDeps({ rows, statements: statementReceipts('DRHP', rows) });
    await persist(s.deps, NOTHING_READ, 'RHP');
    expect(s.table.get(2022)).toMatchObject({ revenue: null, pat: null });
    await persist(s.deps, read(1), 'RHP');
    expect(s.table.has(2022)).toBe(false);
  });

  it('keeps an older empty year nothing says a draft printed', async () => {
    const s = makeDeps({ rows: [row(2022, null, null), ...DRAFT_ROWS] });
    await persist(s.deps, read(1), 'RHP');
    expect(s.table.has(2022)).toBe(true);
  });
});

/**
 * Veritas Finance (staging, 2026-12-25): the draft was once read with profit 4 where it prints 2,450.52, so the
 * RHP's correct profit looked 600 times wrong and the whole profit row was held. Figures: RHP page 314, Rs million.
 */
describe('a draft profit that was misread, beside a final document that proves its own (OD-357)', () => {
  // Veritas RHP page 293, Rs million: profit, net worth, printed average net worth, return on average net worth.
  const netWorth = [23295.54, 27831.75, 31276.62];
  const average = [19974.02, 25612.75, 29375.55];
  const printed = [2450.52, 2951.12, 3303.95];
  const returns = [12.27, 11.52, 11.25];
  const draft = (opts: Record<string, unknown> = {}) => [
    row(2024, '11112.03', '4', { unit: 'MILLION', netWorth: '23295.54', ...opts }),
  ];
  const years = (values: number[]) => f(Object.fromEntries(values.map((v, i) => [String(2024 + i), v])));
  const final = (o: { pat?: number[]; ronw?: number[] | null; nw?: number[]; avg?: number[] | null } = {}) => {
    const { pat = printed, ronw = returns, nw = netWorth, avg = average } = o;
    return extraction(
      {
        revenue_by_fy: years([11112.03, 15506.79, 18442.11]),
        pat_by_fy: years(pat),
        net_worth_by_fy: years(nw),
        period_figures: f(
          (ronw ?? []).map((v, i) => ({ fiscalYear: 2024 + i, periodEnd: `${2024 + i}-03-31`, partYear: false, ronw: v }))
        ),
        // The reader hands the average over in crore, a tenth of the printed million.
        average_net_worth: f((avg ?? []).map((v, i) => ({ fiscalYear: 2024 + i, value: v / 10 }))),
      },
      'MILLION'
    );
  };
  const deps = (rows = draft()) => makeDeps({ rows, statements: statementReceipts('DRHP', rows), financial: [] });
  const pats = (s: ReturnType<typeof makeDeps>) => [2024, 2025, 2026].map((y) => s.table.get(y)?.pat ?? null);
  const all = ['2450.52', '2951.12', '3303.95'];

  it('writes the profit of every year, and never stores the average', async () => {
    const s = deps();
    await persist(s.deps, final(), 'RHP');
    expect(pats(s)).toEqual(all);
    expect(s.fd.profitFy2024).toBe('245.05');
    expect(Object.values(s.table.get(2024) ?? {})).not.toContain('19974.02');
  });

  it('writes it on a later read of a row an earlier read left blank (the stored staging state)', async () => {
    const rows = [row(2024, '11112.03', null, { unit: 'MILLION', netWorth: '23295.54' }), row(2025, '15506.79', null, { unit: 'MILLION' })];
    const own = printed.map((v, i) => receipt('RHP', `${2024 + i}:RESTATED`, 'pat', String(v), 'RHP-9'));
    const s = makeDeps({ rows, statements: [...statementReceipts('DRHP', draft()), ...own], financial: [] });
    await persist(s.deps, final(), 'RHP');
    expect(pats(s)).toEqual(all);
  });

  it('refuses a profit half as large again as its own return gives', async () => {
    const s = deps();
    await persist(s.deps, final({ pat: [2450.52, 2951.12 * 1.5, 3303.95] }), 'RHP');
    expect(pats(s)).toEqual(['2450.52', null, '3303.95']);
  });

  it('leaves an earlier year blank when nothing the document prints ties it, and writes the later ones', async () => {
    // Anjali Labtech: no average row; FY24 has no opening net worth; the draft's net worth was misread.
    const real = [1723.31, 3185.63, 5189.63];
    const profit = [900.61, 1467.88, 2009.23];
    const ronw = [70.51, 59.82, 48.01];
    const rows = [19.62, 42.98, 215.99].map((v, i) =>
      row(2024 + i, String([11112.03, 15506.79, 18442.11][i]), String(profit[i]), { unit: 'MILLION', netWorth: String(v) })
    );
    const s = deps(rows);
    await persist(s.deps, final({ pat: profit, nw: real, ronw, avg: null }), 'RHP');
    expect([2024, 2025, 2026].map((y) => s.table.get(y)?.netWorth ?? null)).toEqual([null, '3185.63', '5189.63']);
  });

  it('averages with an opening net worth stored in another unit', async () => {
    const real = [1723.31, 3185.63, 5189.63];
    const profit = [900.61, 1467.88, 2009.23];
    const rows = [
      row(2024, '11112.03', '900.61', { unit: 'MILLION', netWorth: '19.62' }),
      row(2025, '15506.79', '146.788', { unit: 'CRORE', netWorth: '4.298' }),
    ];
    const s = deps(rows);
    await persist(s.deps, final({ pat: profit, nw: real, ronw: [70.51, 59.82, 48.01], avg: null }), 'RHP');
    expect(s.table.get(2025)?.netWorth).toBe('318.56');
  });

  it.each([
    ['ties in only one year', final({ pat: [2450.52, 9000, 9000] })],
    ['prints returns of 100% or more', final({ pat: average.map((v) => v * 1.2), ronw: [120, 120, 120] })],
    ['prints returns under 1%, which a much smaller profit would also tie', final({ pat: [39.95, 51.23, 58.75], ronw: [0.2, 0.2, 0.2] })],
  ])('takes no proof past a draft with no return when the final document %s', async (_name, x) => {
    const s = deps();
    await persist(s.deps, x, 'RHP');
    expect(pats(s)).toEqual([null, null, null]);
  });

  it.each([
    ['prints no return on net worth', final({ ronw: null }), draft()],
    ['has no printed average, so the first year does not tie', final({ avg: null }), draft()],
    ['prints an average that does not tie, though closing net worth would', final({ avg: [30000, 25612.75, 29375.55], ronw: [10.52, 11.52, 11.25] }), draft()],
    ['has a profit ten times its own return', final({ pat: printed.map((v) => v * 10) }), draft()],
    ['is in lakh where it says million, a draft that ties on its own', final({ pat: printed.map((v) => v * 10), nw: netWorth.map((v) => v * 10), avg: average.map((v) => v * 10) }), draft({ pat: '2450.52' })],
    ['is beside a draft return far from its own', final({ pat: printed.map((v) => v * 10), ronw: returns.map((v) => v * 10) }), draft({ pat: '2450.52', ronw: '12.27' })],
  ])('holds the profit when the final document %s', async (_name, x, rows) => {
    const s = deps(rows);
    const summary = await persist(s.deps, x, 'RHP');
    expect([2025, 2026].map((y) => s.table.get(y)?.pat ?? null)).toEqual([null, null]);
    expect(summary.skipped_failed_check.join()).toContain('financial_statements FY2024/RESTATED pat');
  });
});

describe('a second read of a misread document', () => {
  const misread = extraction({ revenue_by_fy: series(1259661, 666048.8, 1359447.9), pat_by_fy: series(3391.31, 1447.87, 4276.11) });
  const own = [2023, 2024, 2025].flatMap((y, i) => [
    receipt('RHP', `${y}:RESTATED`, 'revenue', String([1259661, 666048.8, 1359447.9][i]), 'RHP-9'),
    receipt('RHP', `${y}:RESTATED`, 'pat', String([3391.31, 1447.87, 4276.11][i]), 'RHP-9'),
  ]);
  const afterFirstRead = [row(2023, null, '3391.31'), row(2024, null, '1447.87'), row(2025, null, '4276.11')];
  const blank = { 2023: null, 2024: null, 2025: null };

  it.each([
    ['no draft record at all', [] as Receipt[]],
    ['a draft record for another column only', statementReceipts('DRHP', DRAFT_ROWS).filter((r) => r.fieldName === 'pat')],
  ])('stays blank with %s', async (_name, draftRecords) => {
    const s = makeDeps({ rows: afterFirstRead, statements: [...draftRecords, ...own], financial: [] });
    await persist(s.deps, misread, 'RHP');
    expect(s.column('revenue')).toEqual(blank);
    expect(s.fd.revenueFy2023 ?? null).toBeNull();
  });
});

describe('earnings per share restated after a share split or bonus', () => {
  const eps = ['120.00', '150.00', '180.00'];
  const rows = DRAFT_ROWS.map((r, i) => ({ ...r, epsBasic: eps[i], epsDiluted: eps[i] }));
  const read10 = async (fields: Record<string, unknown>) => {
    const s = makeDeps({ rows, statements: statementReceipts('DRHP', rows), financial: [] });
    await persist(s.deps, extraction({ pat_by_fy: series(3391.31, 1447.87, 4276.11), ...fields }), 'RHP');
    return s;
  };
  const written = (s: Awaited<ReturnType<typeof read10>>, name: string) => Object.values(s.column(name)).map((v) => (v === null ? null : Number(v)));

  it('keeps the tenfold lower basic EPS the RHP reader emits', async () => {
    const s = await read10({ eps_basic_by_fy: series(12, 15, 18) });
    expect(written(s, 'epsBasic')).toEqual([12, 15, 18]);
    expect(Number(s.fd.eps)).toBe(18);
    expect(written(s, 'epsDiluted')).toEqual([null, null, null]);
  });

  it('shows no EPS when the reader could prove none', async () => {
    const s = await read10({ eps_basic_by_fy: f(null, false) });
    expect(written(s, 'epsBasic')).toEqual([null, null, null]);
  });

  // The exemption above stands on this: the RHP reader emits an EPS only when a second place in the
  // document agrees (prove_eps; its refusals are tested in test_financial_tables_doc_pr1a.py).
  it('the RHP reader still passes every EPS it emits through prove_eps', () => {
    const reader = readFileSync(fileURLToPath(new URL('../../../scripts/extract_filing.py', import.meta.url)), 'utf8');
    expect(reader).toMatch(/if key == "eps":\s+values = prove_eps\(/);
  });
});

describe('a figure the column cannot hold', () => {
  it('does not leave the draft figure in its place', async () => {
    const s = makeDeps({ financial: [receipt('DRHP', '', 'netWorth', '237.21')] });
    const summary = await persist(s.deps, extraction({ net_worth_by_fy: f({ '2025': 1e17 }) }), 'RHP');
    expect(summary.skipped_failed_check.join()).toContain('financial_data.netWorth (out_of_numeric_range');
    expect(s.fd.netWorth).toBeNull();
  });
});

describe('with child table consolidation on, as production runs', () => {
  it.each(['resolves', 'throws'] as const)('a 10x figure is still held blank when the consolidator %s', async (mode) => {
    flags.ENABLE_CHILD_TABLE_CONSOLIDATION = true;
    const s = makeDeps();
    (s.deps as unknown as Record<string, unknown>).childRowConsolidator = {
      consolidatedUpsertChildRows: vi.fn(async (_i: string, _t: string, inputs: Array<{ data: Row }>) => {
        if (mode === 'throws') throw new Error('consolidator down');
        return { rows: inputs.map((i) => ({ skipped: false, consolidatedData: i.data })) };
      }),
    };
    await persist(s.deps, read(10), 'RHP');
    expect(s.column('revenue')).toEqual({ 2023: null, 2024: null, 2025: null });
  });
});

describe('balance-sheet figures the final document prints on the same year rows', () => {
  const periods = (...years: number[]) =>
    f(years.map((fiscalYear) => ({ fiscalYear, periodEnd: `${fiscalYear}-03-31`, partYear: false, isConsolidated: false, totalAssets: 500 })));

  it('survive the blanking of the draft figures beside them', async () => {
    const s = makeDeps();
    await persist(s.deps, extraction({ revenue_by_fy: f(null, false), pat_by_fy: f(null, false), period_figures: periods(2025) }), 'RHP');
    expect(s.column('revenue')).toEqual({ 2023: null, 2024: null, 2025: null });
    expect(Number(s.table.get(2025)?.totalAssets)).toBeGreaterThan(0);
  });

  it('keep an older year the document printed only there', async () => {
    const rows = [row(2022, '100000.00', '2000.00'), ...DRAFT_ROWS];
    const s = makeDeps({ rows, statements: statementReceipts('DRHP', rows) });
    await persist(s.deps, extraction({ revenue_by_fy: series(125966.1, 66604.88, 135944.79), period_figures: periods(2022) }), 'RHP');
    expect(s.table.get(2022)).toMatchObject({ revenue: null });
    expect(Number(s.table.get(2022)?.totalAssets)).toBeGreaterThan(0);
  });

  it('hold an operating cash flow about 10x from the draft that only the period rows carry', async () => {
    const rows = DRAFT_ROWS.map((r) => ({ ...r, opCashFlow: r.fiscalYear === 2025 ? '5000.00' : null }));
    const s = makeDeps({ rows, statements: statementReceipts('DRHP', rows) });
    const cash = f([{ fiscalYear: 2025, periodEnd: '2025-03-31', partYear: false, isConsolidated: false, opCashFlow: 500 }]);
    await persist(s.deps, extraction({ revenue_by_fy: series(125966.1, 66604.88, 135944.79), period_figures: cash }), 'RHP');
    expect(s.table.get(2025)?.opCashFlow ?? null).toBeNull();
  });

  it('are not written back by a draft read after the final document', async () => {
    const s = makeDeps({ rows: [], statements: [], financial: [], finalRead: true });
    await persist(s.deps, extraction({ revenue_by_fy: f(null, false), period_figures: periods(2025) }), 'DRHP');
    expect([...s.table.keys()]).toEqual([]);
  });
});

/**
 * InCred (staging, 2026-12-14): an OCR read of the price band advert stored the "contribution to revenue (%)"
 * row as revenue. Every later read of the prospectus was then withheld whole for disagreeing with it.
 */
describe('a stored figure from a lower-ranked document does not withhold the final document', () => {
  const PERCENT_ROWS = [row(2024, '99.72', null), row(2025, '99.91', null), row(2026, '99.85', null)];
  const RIGHT = { '2024': 127270.1, '2025': 187362.1, '2026': 254992.6 };
  const textRead = (ocrPages: number[] = []) =>
    ({ unit: 'LAKH', fiscal_years: [2026, 2025, 2024], ocr_pages: ocrPages, fields: { revenue_by_fy: f(RIGHT) } }) as never;
  const stored = (docType: string) => makeDeps({ rows: PERCENT_ROWS, statements: statementReceipts(docType, PERCENT_ROWS), financial: [] });
  const written = (s: ReturnType<typeof makeDeps>) => Object.values(s.column('revenue')).map(Number);

  it('writes the prospectus figures over an advert OCR read', async () => {
    const s = stored('PRICE_BAND_AD');
    const summary = await persist(s.deps, textRead(), 'PROSPECTUS');
    expect(summary.skipped_cross_document_disagreement).toEqual([]);
    expect(written(s)).toEqual([127270.1, 187362.1, 254992.6]);
    expect(Number(s.fd.revenueFy2024)).toBeCloseTo(1272.7, 2); // crore
  });

  it.each([
    ['another prospectus', 'PROSPECTUS', 'PROSPECTUS'],
    ['another RHP', 'RHP', 'RHP'],
    ['a corrigendum', 'CORRIGENDUM', 'RHP'],
    ['an RHP, so one prospectus misread cannot replace it', 'RHP', 'PROSPECTUS'],
    ['a corrigendum, against a prospectus', 'CORRIGENDUM', 'PROSPECTUS'],
    ['an advert, which outranks an RHP for a post-issue figure', 'PRICE_BAND_AD', 'RHP'],
  ] as const)('is still withheld by %s', async (_name, storedType, incomingType) => {
    const s = stored(storedType);
    const summary = await persist(s.deps, textRead(), incomingType);
    expect(summary.skipped_cross_document_disagreement.join()).toContain('whole financial block withheld');
    expect(written(s)).toEqual([99.72, 99.91, 99.85]);
  });

  const advertOverRhp = (rhpRows: Row[]) =>
    makeDeps({
      rows: PERCENT_ROWS,
      statements: [...statementReceipts('PRICE_BAND_AD', PERCENT_ROWS), ...statementReceipts('RHP', rhpRows)],
      financial: [],
    });
  const rhpRows = (a: number, b: number, c: number) => [row(2024, String(a), null), row(2025, String(b), null), row(2026, String(c), null)];

  it('writes the prospectus figures when the RHP printed the same ones', async () => {
    const s = advertOverRhp(rhpRows(127270.1, 187362.1, 254992.6));
    await persist(s.deps, textRead(), 'PROSPECTUS');
    expect(written(s)).toEqual([127270.1, 187362.1, 254992.6]);
  });

  it('is still withheld when an RHP hidden behind the advert printed something else', async () => {
    const s = advertOverRhp(rhpRows(90000, 120000, 170000));
    const summary = await persist(s.deps, textRead(), 'PROSPECTUS');
    expect(summary.skipped_cross_document_disagreement.join()).toContain('whole financial block withheld');
    expect(written(s)).toEqual([99.72, 99.91, 99.85]);
  });

  it('is still withheld when the same digits are read in another unit than the stored row', async () => {
    const s = advertOverRhp(rhpRows(127270.1, 187362.1, 254992.6));
    for (const r of s.table.values()) r.unit = 'CRORE';
    const summary = await persist(s.deps, textRead(), 'PROSPECTUS');
    expect(summary.skipped_cross_document_disagreement.join()).toContain('whole financial block withheld');
    expect(written(s)).toEqual([99.72, 99.91, 99.85]);
  });

  it('is still withheld when the prospectus figure is itself an OCR read', async () => {
    const s = stored('PRICE_BAND_AD');
    const summary = await persist(s.deps, textRead([0]), 'PROSPECTUS');
    expect(summary.skipped_cross_document_disagreement.join()).toContain('whole financial block withheld');
    expect(written(s)).toEqual([99.72, 99.91, 99.85]);
  });
});

describe('a draft number the checked Chittorgarh fill confirmed (OD-306, Mother Agri, 1 Jan 2027)', () => {
  // Production values: the DRHP printed 8781.05 and 12767.66 lakh, the fill wrote 8781.00 and 12768.00,
  // and the prospectus read printed revenue but no total income.
  const rows = () => [
    row(2024, '8779.81', '450.65', { totalIncome: '8781.00' }),
    row(2025, '12767.60', '587.00', { totalIncome: '12768.00' }),
  ];
  const draft = () => [
    receipt('DRHP', '2024:RESTATED', 'totalIncome', '8781.05'),
    receipt('DRHP', '2025:RESTATED', 'totalIncome', '12767.66'),
  ];
  const prospectus = extraction({
    revenue_by_fy: f({ '2024': 8779.81, '2025': 12767.6 }),
    total_income_by_fy: f(null, false),
  });
  const marked = (marks: Record<string, string>) =>
    vi.fn(async (_i: string, table: string, field: string, rowKey = '') => {
      const value = marks[`${table}.${rowKey}.${field}`];
      return value === undefined ? null : { source: 'CHITTORGARH', dataLineage: { method: 'CHITTORGARH_VALUE_FILL', value } };
    });
  const run = async (marks: Record<string, string>, x: never = prospectus, financial: Receipt[] = []) => {
    const made = makeDeps({ rows: rows(), statements: draft(), financial, finalRead: true });
    (made.deps as unknown as { fieldSources: { findByField: unknown } }).fieldSources.findByField = marked(marks);
    await persist(made.deps, x, 'PROSPECTUS');
    return made;
  };
  const BOTH = {
    'financial_statements.2024:RESTATED.totalIncome': '8781.00',
    'financial_statements.2025:RESTATED.totalIncome': '12768.00',
  };

  it('keeps total income the fill confirmed when the final document does not print it', async () => {
    const { column } = await run(BOTH);
    expect(column('totalIncome')).toEqual({ 2024: '8781.00', 2025: '12768.00' });
  });

  it('still blanks a draft number with no checked fill', async () => {
    const { column } = await run({});
    expect(column('totalIncome')).toEqual({ 2024: null, 2025: null });
  });

  it('still blanks a number the fill marked with another value', async () => {
    const { column } = await run({ ...BOTH, 'financial_statements.2024:RESTATED.totalIncome': '9999.00' });
    expect(column('totalIncome')).toEqual({ 2024: null, 2025: '12768.00' });
  });

  it('takes the final document figure where it prints a different one', async () => {
    const { column } = await run(
      BOTH,
      extraction({ revenue_by_fy: f({ '2024': 8779.81, '2025': 12767.6 }), total_income_by_fy: f({ '2024': 8790.12, '2025': 12770.5 }) })
    );
    expect(column('totalIncome')).toEqual({ 2024: '8790.12', 2025: '12770.5' });
  });

  it('keeps the financial_data copy the fill confirmed, and blanks the one it did not', async () => {
    const financial = [receipt('DRHP', '', 'totalIncomeFy2023', '66.94'), receipt('DRHP', '', 'totalIncomeFy2024', '87.81')];
    const made = makeDeps({ rows: rows(), statements: draft(), financial, finalRead: true });
    (made.deps as unknown as { fieldSources: { findByField: unknown } }).fieldSources.findByField = marked({
      'financial_data..totalIncomeFy2024': '87.81',
    });
    (made.deps.financialData as unknown as { findByIPO: unknown }).findByIPO = vi.fn(async () => ({
      totalIncomeFy2023: '66.94',
      totalIncomeFy2024: '87.81',
    }));
    await persist(made.deps, prospectus, 'PROSPECTUS');
    expect(made.fd.totalIncomeFy2023).toBeNull();
    expect(made.fd).not.toHaveProperty('totalIncomeFy2024');
  });
});
