// implements: requirement 1.16 (closed IPO job: an IPO that has all its values is recorded completed), OD-60.
// Class: every financial_data per-year column (total income, profit, EBITDA x FY2022-2024) of every IPO whose
// Chittorgarh table has already moved past that year. The table prints the last three full years (all 13 pages
// with these rows, fetched 2026-12-29, print FY2024-FY2026 only) and only ever moves forward, so an older year
// is a "never", not a "not yet".
import { readFileSync } from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  buildChittorgarhFetcher,
  ChittorgarhFieldFetcherState,
} from '../../../src/services/field-plan-walk-chittorgarh-fetcher.js';
import { walkFieldPlanForIPO, type FieldPlanWalkDeps } from '../../../src/services/field-plan-walk.js';
import { buildFieldPlanIpoGapKeys } from '../../../src/services/field-plan-gap-keys.js';

const FIX = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '../../fixtures/chittorgarh');
const read = (f: string) => readFileSync(nodePath.join(FIX, f), 'utf8');
const report82 = read('chittorgarh-report82-2026-10-02.json');
// Real page: its financial table prints 31 Mar 2026 / 2025 / 2024.
const RUNWAL = read('chittorgarh-runwal-enterprises-detail-2026-10-02.html');

/** The real page with its period header replaced, column for column. */
function withPeriods(relabel: (label: string) => string): string {
  return RUNWAL.replace(/<table[^>]*id=['"]financialTable['"][\s\S]*?<\/table>/i, (table) =>
    table.replace(/\d{1,2} [A-Z][a-z]{2} 20\d{2}/g, relabel)
  );
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(report82, { status: 200, headers: { 'content-type': 'application/json' } }))
  );
});
afterEach(() => vi.unstubAllGlobals());

const ask = (field: string, html: string) =>
  buildChittorgarhFetcher(
    {
      ipoRepository: { findById: vi.fn().mockResolvedValue({ companyName: 'Runwal Enterprises Limited' }) } as any,
      isChittorgarhCapable: () => true,
      fetchDetailHtml: vi.fn().mockResolvedValue(html),
    },
    new ChittorgarhFieldFetcherState()
  )('00000000-0000-4000-8000-000000000116', 'financial_data', '', field);

const OLD = ['total_income', 'profit', 'ebitda'].flatMap((p) => [`${p}_fy2022`, `${p}_fy2023`]);

describe('a financial year older than the Chittorgarh table', () => {
  it.each(OLD)('financial_data.%s is NOT_PRINTED: the page will never print it', async (field) => {
    expect(await ask(field, RUNWAL)).toEqual({ outcome: 'NOT_PRINTED' });
  });

  it('a year the table prints is still supplied', async () => {
    expect(await ask('total_income_fy2024', RUNWAL)).toEqual({ outcome: 'SUPPLIED', value: 2436.68 });
  });
});

describe('a financial year that can still appear stays open', () => {
  const OPEN = { outcome: 'NOT_AVAILABLE_YET' };

  it('a year newer than the table (the next filing adds it)', async () => {
    const older = withPeriods((l) => l.replace('2026', '2023').replace('2025', '2022').replace('2024', '2021'));
    expect(await ask('total_income_fy2024', older)).toEqual(OPEN);
  });

  it('a table with fewer than three full years (the window is not full yet)', async () => {
    const short = withPeriods((l) => (l === '31 Mar 2024' ? '30 Sep 2024' : l));
    expect(await ask('total_income_fy2023', short)).toEqual(OPEN);
  });

  it('a page with no financial table yet', async () => {
    const bare = RUNWAL.replace(/<table[^>]*id=['"]financialTable['"][\s\S]*?<\/table>/gi, '');
    expect(await ask('total_income_fy2023', bare)).toEqual(OPEN);
  });

  it('a printed year whose figure is not on the page', async () => {
    const noEbitda = RUNWAL.replace(/(<table[^>]*id=['"]financialTable['"][\s\S]*?)>EBITDA</i, '$1>Other<');
    expect(noEbitda).not.toBe(RUNWAL);
    expect(await ask('ebitda_fy2024', noEbitda)).toEqual(OPEN);
  });
});

describe('what the walk then records for the plan row', () => {
  const keys = buildFieldPlanIpoGapKeys({
    manifestFields: { 'financial_data.total_income_fy2023': { rank: { MAINBOARD: ['DOC', 'CHITTORGARH'] }, documentType: 'RHP' } } as never,
    coverageFingerprint: 'cov',
    extractorVersion: 'x1',
    documents: [],
    stage: 'CLOSED',
    validationRulesFingerprint: 'rules-v1',
  });

  async function record(docAnswer: unknown) {
    const recorded: any[] = [];
    const queue = [{
      id: 'plan-116', ipoId: 'ipo-116', tableName: 'financial_data', rowKey: '', fieldName: 'total_income_fy2023',
      rank1Source: 'DOC', rank2Source: 'CHITTORGARH', rank3Source: null, state: 'PENDING', chosenSource: null,
      chosenRank: null, attempts: 0, cause: null, claimToken: 'tok', manifestVersion: 2, policyOrigin: 'registry:2',
      reopenedUnderPolicy: null,
    }];
    const deps = {
      fieldPlanRepository: {
        claimNextDueField: vi.fn(async () => queue.shift() ?? null),
        recordOutcome: vi.fn(async (p: unknown) => (recorded.push(p), { written: true })),
        releaseClaimUnrecorded: vi.fn(async () => ({ released: true })),
      },
      orchestrator: { consolidatedUpsertIPO: vi.fn(), consolidatedUpsertChildRows: vi.fn() },
      sourceFetchers: { DOC: async () => docAnswer, CHITTORGARH: async () => ({ outcome: 'NOT_PRINTED' }) },
      ipoRepository: {
        findById: vi.fn(async () => ({ id: 'ipo-116', companyName: 'Old Year Ltd', offeringType: 'IPO', segment: 'MAINBOARD' })),
      },
      resolvePolicy: () => ({ ranks: ['DOC', 'CHITTORGARH'], origin: { kind: 'registry', version: 2 }, na: false, incapable: {} }),
      gapKeys: { forIpo: async () => keys },
    } as unknown as FieldPlanWalkDeps;
    await walkFieldPlanForIPO('ipo-116', deps, { deadlineMs: 1_000_000, now: () => 0 });
    expect(recorded).toHaveLength(1);
    return recorded[0];
  }

  it('the document has no such year either: parked under the gap key (re-asked on a new document), not "not yet"', async () => {
    const row = await record({
      outcome: 'CHECK_FAILED', reason: 'no document provenance', transient: true, gap: 'NO_DOCUMENT_PROVENANCE',
    });
    expect(row.state).toBe('CHECK_FAILED');
    expect(row.gapKey).toEqual(expect.any(String));
  });

  it('no document has been read yet: the row stays "not yet"', async () => {
    expect((await record({ outcome: 'NOT_AVAILABLE_YET' })).state).toBe('NOT_AVAILABLE_YET');
  });
});
