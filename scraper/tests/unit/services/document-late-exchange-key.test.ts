/**
 * OD-313: a LISTED IPO's offer document is asked once more when its BSE issue number is bound after the last visit.
 *
 * Real case (production, provenance reading 51550723384, 24 Dec 2026): Cloud Interiors (BSE SME, IPO_NO 8120). RHP row
 * BLOCKED_ALL, attempted at LISTED on 2026-12-14T19:01:08Z with BSE answering not_on_board (no number held then);
 * ADDENDUM retired NOT_APPLICABLE at CLOSED. The number was bound later and nothing asked BSE again.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const dbExecuteMock = vi.fn();
const listForIpo = vi.fn();

vi.mock('@ipodhan/shared', () => ({
  db: { execute: (...args: unknown[]) => dbExecuteMock(...args), insert: vi.fn() },
  getRedisClient: () => ({}),
  DocumentRepository: vi.fn().mockImplementation(() => ({ findByIPO: vi.fn().mockResolvedValue([]) })),
  DocumentFetchStateRepository: vi.fn().mockImplementation(() => ({ listForIpo })),
  IPORepository: vi.fn().mockImplementation(() => ({})),
  IpoPipelineStepsRepository: vi.fn().mockImplementation(() => ({ findByIpo: vi.fn().mockResolvedValue([]) })),
  IpoFieldPlanRepository: vi.fn().mockImplementation(() => ({})),
}));

import { isDiscoveryCandidate, planIpoCycle, type StateRow } from '../../../src/services/document-state-machine.js';
import { loadCandidateIpos } from '../../../src/services/document-cycle.js';

const LAST_VISIT = new Date('2026-12-14T19:01:08.813Z');
const BOUND_AFTER = new Date('2026-12-23T12:00:00Z');
const NOW = new Date('2026-12-24T09:00:00Z');

const row = (docType: string, state: string, over: Partial<StateRow> = {}) =>
  ({
    docType, state, attempts: 50, nextRetryAt: new Date('2026-12-15T02:30:00Z'), blockedSinceAt: null, filingDate: null,
    extractorVersion: null, lastAttemptAt: LAST_VISIT, attemptedAtStage: 'LISTED', ...over,
  }) as StateRow;

const cloudRows = [
  row('RHP', 'BLOCKED_ALL'),
  row('PROSPECTUS', 'BLOCKED_ALL'),
  row('ADDENDUM', 'NOT_APPLICABLE', { attemptedAtStage: 'CLOSED' }),
];

const plan = (exchangeKeyBoundAt: Date | null, rows = cloudRows) =>
  planIpoCycle({ stage: 'LISTED', rows, options: { now: NOW, exchangeKeyBoundAt } });

describe('OD-313 planIpoCycle', () => {
  it('asks RHP and PROSPECTUS again when the BSE number was bound after the last visit', () => {
    expect(plan(BOUND_AFTER).due).toEqual(expect.arrayContaining(['RHP', 'PROSPECTUS']));
  });
  it('does not when no number is held, or it was already held at the last visit', () => {
    for (const bound of [null, new Date('2026-12-03T16:05:12Z'), LAST_VISIT]) {
      expect(plan(bound).due).not.toContain('RHP');
      expect(plan(bound).due).not.toContain('PROSPECTUS');
    }
  });
  it('asks once only: after that visit the same number does not make the row due', () => {
    const visited = [row('RHP', 'BLOCKED_ALL', { lastAttemptAt: new Date('2026-12-24T02:30:00Z') })];
    expect(plan(BOUND_AFTER, visited).due).not.toContain('RHP');
  });
});

describe('OD-313 isDiscoveryCandidate', () => {
  const cloud = {
    status: 'LISTED', listingDate: new Date('2026-12-14'), neverSettled: false, bseIpoNo: 8120, symbol: 'CLOUD',
    listingExchanges: ['BSE'], now: new Date('2026-12-30T00:00:00Z'),
  };
  it('a settled LISTED row outside the window is a candidate when the number arrived after its last visit', () => {
    expect(isDiscoveryCandidate({ ...cloud, keyUnasked: true })).toBe(true);
  });
  it('and is not otherwise', () => {
    expect(isDiscoveryCandidate(cloud)).toBe(false);
    expect(isDiscoveryCandidate({ ...cloud, keyUnasked: false })).toBe(false);
  });
});

describe('OD-313 loadCandidateIpos', () => {
  beforeEach(() => {
    dbExecuteMock.mockReset();
    listForIpo.mockReset();
    listForIpo.mockResolvedValue(cloudRows.map((r) => ({ ...r, lastAttempt: [] })));
  });

  it('takes the Cloud Interiors row and plans its offer documents', async () => {
    dbExecuteMock.mockResolvedValueOnce({
      rows: [
        {
          id: 'cloud', company_name: 'Cloud Interiors Limited', slug: 'cloud-interiors-ltd', symbol: 'CLOUD', segment: 'SME',
          status: 'LISTED', price_range_min: 64, price_range_max: 66, open_date: '2026-12-07', close_date: '2026-12-09',
          listing_date: '2026-12-14', bse_ipo_no: 8120, listing_exchanges: ['BSE'], offering_type: 'IPO',
          has_rhp_on_file: false, never_settled: false, key_unasked: true,
          exchange_key_bound_ms: String(BOUND_AFTER.getTime()),
        },
      ],
    });
    const out = await loadCandidateIpos({
      store: { listForIpo },
      documents: { findByIPO: vi.fn().mockResolvedValue([]) },
    } as never);
    expect(out.candidates.map((c) => c.id)).toEqual(['cloud']);
    expect(out.candidates[0].exchangeKeyBoundAt).toEqual(BOUND_AFTER);
    expect(out.candidates[0].precomputedPlan?.due).toEqual(expect.arrayContaining(['RHP', 'PROSPECTUS']));
  });
});
