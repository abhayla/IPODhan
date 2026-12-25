/**
 * OD-346 (row E-sebi-regulation-wrong): Ecofuel (SME) showed "Regulation 6(1)" from its draft's cover
 * text while the RHP says 229(2). Real documents on 25 Dec 2026: ecofuel-systems-india (DRHP cover),
 * a-j-packaging-ltd and optimystix-entertainment-india-ltd (RHP body), all SME.
 *
 * Class: every citation from the other chapter, on either board, from any offer document.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { resetShadowCounters } from '@ipodhan/shared/write-path';
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { refusedByFinalDocument } from '../../../src/services/final-document-refusals.js';
import { servedIpoDetails } from '@ipodhan/shared/utils/sebi-regulation';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown, passed = true) => ({ value: passed ? value : null, check: { passed }, state: passed ? 'VALUE' : 'MISSED' });
const extraction = (fields: Record<string, unknown>) => ({ unit: 'LAKH', fiscal_years: [2025, 2024, 2023], fields }) as never;

interface Failure {
  tableName: string;
  fieldName: string;
  rowKey: string;
  documentId: string | null;
  ruleId: string;
  extractedValue: string | null;
  cause: string;
  resolvedAt: Date | null;
}

function makeDeps(opts: { receipts?: unknown[]; segment?: string } = {}) {
  const failures: Failure[] = [];
  const detailsUpsert = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Fixture Ltd', slug: 'fixture-ltd', segment: opts.segment ?? 'MAINBOARD', offeringType: 'IPO',
        status: 'UPCOMING', listingExchanges: ['BSE'], lotSize: null, faceValue: null, registrar: null,
      })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: detailsUpsert },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => true),
      tableReceipts: vi.fn(async () => opts.receipts ?? []),
    },
    fieldExtractionFailures: {
      recordFailure: vi.fn(async (r: Omit<Failure, 'resolvedAt'>) => void failures.push({ ...r, resolvedAt: null })),
      markResolved: vi.fn(async (_i: string, t: string, n: string) => {
        for (const x of failures) if (x.tableName === t && x.fieldName === n) x.resolvedAt = new Date();
        return 1;
      }),
      findUnresolvedForIPO: vi.fn(async () => failures.filter((x) => !x.resolvedAt)),
    },
  } as unknown as FilingPersisterDeps;
  const open = () => failures.filter((x) => !x.resolvedAt).map((x) => `${x.tableName}.${x.fieldName}:${x.ruleId}`);
  const blocked = () => [...refusedByFinalDocument(failures.filter((x) => !x.resolvedAt))];
  return { deps, failures, open, blocked, detailsUpsert };
}

const persist = (s: ReturnType<typeof makeDeps>, x: never, docType: 'DRHP' | 'RHP' | 'PROSPECTUS') =>
  persistFilingExtraction(IPO_ID, x, { docType, documentId: `${docType}-1`, apply: true }, s.deps);

const flags = FEATURE_FLAGS as Record<string, unknown>;
const original = { ...flags };
beforeEach(() => {
  flags.ENABLE_CHILD_TABLE_CONSOLIDATION = false;
  upsertIPOMock.mockClear();
  resetShadowCounters();
});
afterEach(() => {
  Object.assign(flags, original);
});

describe('a regulation from the other ICDR chapter', () => {
  const written = (s: ReturnType<typeof makeDeps>) =>
    s.detailsUpsert.mock.calls.flatMap((call) =>
      (call as unknown[]).map((a) => (a as Record<string, unknown>)?.sebiRegulationCited).filter(Boolean)
    );
  const read = async (segment: string, regulation: string, docType: 'DRHP' | 'RHP' = 'RHP') => {
    const s = makeDeps({ segment });
    await persist(s, extraction({ book_building_regulation: f(regulation) }), docType);
    return s;
  };

  it.each([
    ['SME', '6(1)'],
    ['SME', '6(2)'],
    ['MAINBOARD', '229(2)'],
    ['MAINBOARD', '253(1)'],
  ])('%s issue: "%s" is not written, and a final filing records the refusal', async (segment, regulation) => {
    const s = await read(segment, regulation);
    expect(written(s)).toEqual([]);
    expect(s.blocked()).toContain('ipo_details.sebiRegulationCited');
  });

  it('a draft citing the wrong chapter writes nothing either', async () => {
    expect(written(await read('SME', '6(1)', 'DRHP'))).toEqual([]);
  });

  it.each([
    ['SME', '253(1)'],
    ['SME', '229(2)'],
    ['MAINBOARD', '6(1)'],
    ['MAINBOARD', '6(2)'],
  ])('%s issue: "%s" is written', async (segment, regulation) => {
    expect(written(await read(segment, regulation))).toEqual([`Regulation ${regulation}`]);
  });
});

describe('served details (stored rows written before this rule)', () => {
  it('blanks an impossible citation and keeps everything else', () => {
    const row = { sebiRegulationCited: 'Regulation 6(1)', faceValue: 10 };
    expect(servedIpoDetails('SME', row)).toEqual({ sebiRegulationCited: null, faceValue: 10 });
    expect(servedIpoDetails('MAINBOARD', row)).toBe(row);
    expect(servedIpoDetails(null, row)).toBe(row);
    expect(servedIpoDetails('SME', null)).toBeNull();
  });
});
