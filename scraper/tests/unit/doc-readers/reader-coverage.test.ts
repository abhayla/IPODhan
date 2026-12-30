// Requirement 13.11: every file that reads a document is tried on the test documents, and a worse reading fails.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs runner, no types
import { cases } from '../../doc-readers/run-other-readers.mjs';
// @ts-expect-error plain .mjs scoring, no types
import { gateOther, scoreCover, scoreExact, scoreFinancials, scorePageText, toBaseline } from '../../doc-readers/other-scoring.mjs';

const scraper = join(__dirname, '../../..');
const workflow = readFileSync(join(scraper, '../.github/workflows/doc-reader-accuracy.yml'), 'utf8');
const paths = workflow.slice(workflow.indexOf('  pull_request:'), workflow.indexOf('  push:'));
const tried = new Set<string>(cases().map((c: { reader: string }) => c.reader));

const filesUnder = (dir: string): string[] =>
  readdirSync(join(scraper, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(`${dir}/${e.name}`) : [`${dir}/${e.name}`]
  );

// Python entry points that are not a case of run-other-readers.mjs, each with why.
const PYTHON_ELSEWHERE: Record<string, string> = {
  'extract_filing.py': 'run-doc-readers.mjs',
  'ocr_pages.py': 'runs inside the anchor, corrigendum, cover and filing readers',
  'kpi_unconfirmed.py': 'NO TEST DOCUMENT: the test set has no answers for ratios, net asset value or reserves',
};
// TypeScript files that import pdf-parse but that no scheduled path calls.
const UNSCHEDULED = ['src/scrapers/financial-data-scraper.ts', 'src/scrapers/objectives-scraper.ts'];

describe('every document reader is watched and tried', () => {
  it('each python entry point is a case, or is listed with the reason it is not', () => {
    const entries = readdirSync(join(scraper, 'scripts')).filter(
      (f) => f.endsWith('.py') && !f.startsWith('test_') && readFileSync(join(scraper, 'scripts', f), 'utf8').includes("__name__ == \"__main__\"")
    );
    const missing = entries.filter((f) => !(f in PYTHON_ELSEWHERE) && ![...tried].some((r) => r.split('+').includes(f)));
    expect(missing).toEqual([]);
    expect(paths).toContain("'scraper/scripts/*.py'");
  });

  it('each TypeScript file that parses a PDF is watched and is a case', () => {
    const parsers = filesUnder('src').filter((f) => f.endsWith('.ts') && /['"]pdf-parse['"]/.test(readFileSync(join(scraper, f), 'utf8')));
    for (const f of parsers.filter((f) => !UNSCHEDULED.includes(f))) {
      expect(paths, f).toContain(`scraper/${f}`);
      expect([...tried].some((r) => r.split('+').includes(f.split('/').pop()!)), f).toBe(true);
    }
    expect(paths).toContain('scraper/src/scrapers/anchor-report-parser.ts');
    const jobs = filesUnder('src').filter((f) => !f.startsWith('src/jobs/') && /jobs\/(financial-data|objectives)-job/.test(readFileSync(join(scraper, f), 'utf8')));
    expect(jobs, 'a scheduled path now calls an unwatched PDF reader').toEqual([]);
  });

  it('a change that touches no reader does not start the run', () => {
    for (const other of ['web/', 'scraper/src/**', 'docs/', 'packages/']) expect(paths).not.toContain(`'${other}`);
  });
});

const stated = (value: unknown, extra: object = {}) => ({ status: 'STATED', value, ...extra });

// For each reader: the reading of a sound reader, then the same reading with one value made worse.
const planted: Array<[string, Record<string, string>, Record<string, string>]> = [
  [
    'extract_financials_pdf.py',
    scoreFinancials({ pat_by_fy: stated({ 2025: 36.731 }) }, { unit: 'lakhs', metrics: { profit: { 2025: 367.31 } } }),
    scoreFinancials({ pat_by_fy: stated({ 2025: 36.731 }) }, { unit: 'lakhs', metrics: { profit: { 2025: 367.13 } } }),
  ],
  [
    'read_corrigendum_pages.py',
    scorePageText({ lot_size: stated(1200, { page: 2, quote: 'Lot size of 1,200' }) }, [{ page: 2, text: 'the Lot  size of 1,200 shares' }]),
    scorePageText({ lot_size: stated(1200, { page: 2, quote: 'Lot size of 1,200' }) }, [{ page: 3, text: 'the Lot size of 1,200 shares' }]),
  ],
  ['read_cover_ocr.py', scoreCover({ cin: stated('U17299GJ2012PLC069123') }, 'CIN: U17299GJ2012PLC069123'), scoreCover({ cin: stated('U17299GJ2012PLC069123') }, 'CIN: U17299GJ2O12PLC069123')],
  ['pdf-cover-text.ts', scoreCover({ cin: stated('L1') }, 'CIN L1'), scoreCover({ cin: stated('L1') }, '')],
  ['anchor_report_text.py+anchor-report-parser.ts', scoreExact({ total_shares: 6484999 }, { total_shares: 6484999 }), scoreExact({ total_shares: 6484999 }, { total_shares: 648499 })],
  ['bse-circular-step.ts', scoreExact({ status: 'POSTPONED' }, { status: 'POSTPONED' }), scoreExact({ status: 'POSTPONED' }, { status: null })],
];

describe('a planted worse reading blocks the change', () => {
  it('covers every reader that is a case', () => {
    expect(planted.map(([r]) => r).sort()).toEqual([...tried].sort());
  });

  it.each(planted)('%s', (reader, good, worse) => {
    const baseline = toBaseline([{ key: `${reader} doc`, verdicts: good }]);
    expect(gateOther(baseline, [{ key: `${reader} doc`, verdicts: good }])).toEqual([]);
    expect(gateOther(baseline, [{ key: `${reader} doc`, verdicts: worse }]).length).toBeGreaterThan(0);
  });

  it('a reader that returns nothing, or a case nobody ran, fails', () => {
    const baseline = toBaseline([{ key: 'a doc', verdicts: { x: 'CORRECT' } }]);
    expect(gateOther(baseline, [{ key: 'a doc', verdicts: {} }])).toHaveLength(1);
    expect(gateOther(baseline, [])).toHaveLength(1);
  });
});
