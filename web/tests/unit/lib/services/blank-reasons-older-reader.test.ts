/** Requirement 10.4 / row E-version-step-loses-reason: a reader version step must not drop a proven reason. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTableName } from 'drizzle-orm';
import { blankEvidence, loadBlankReasons } from '@/lib/services/blank-reasons-read';

const tables = vi.hoisted(() => ({ rows: {} as Record<string, unknown[]> }));
vi.mock('@/lib/db', () => ({
  db: {
    select: () => ({
      from: (table: Parameters<typeof getTableName>[0]) => {
        const rows = () => tables.rows[getTableName(table)] ?? [];
        return {
          where: () => ({
            orderBy: async () => rows(),
            then: (ok: (v: unknown[]) => unknown) => Promise.resolve(rows()).then(ok),
          }),
        };
      },
    }),
  },
}));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));

const OLDER = 'extract_filing.py@2026-12-27a';
const failure = {
  tableName: 'peer_companies', fieldName: 'companyName', ruleId: 'NOT_PRINTED', documentId: 'rhp',
  cause: 'RHP peer_companies: peer_comparison_issuer_states_no_listed_peers',
};
const rhp = { id: 'rhp', type: 'RHP', extractionStatus: 'COMPLETED', isActive: true };
const read = (extractorVersion: string | null) => ({ documentId: 'rhp', extractorVersion });
const evidence = (over: Record<string, unknown> = {}) =>
  blankEvidence({
    failures: [failure], documents: [rhp], reads: [read(OLDER)], plan: [], notReadAgain: true, ...over,
  } as Parameters<typeof blankEvidence>[0]);

describe('blankEvidence: an absence proven by an earlier reader', () => {
  it('stays for an IPO that is not read again', () => {
    expect([...evidence().statedAbsent]).toEqual(['peers']);
    expect(evidence().unconfirmed.size).toBe(0);
  });

  it('keeps the page number of figures that differ', () => {
    const failures = [{
      tableName: 'ipos', fieldName: 'objectives', ruleId: 'EXTRACTION_FAILED', documentId: 'rhp',
      cause: 'RHP objects_table: objects_figures_differ_between_pages (page 24)',
    }];
    expect([...evidence({ failures }).filingDisagrees]).toEqual([['ipos.objectives', 24]]);
  });

  it('does not stay for a current IPO that waits for its new reading', () => {
    expect(evidence({ notReadAgain: false }).statedAbsent.size).toBe(0);
  });

  it('does not stay for a reader known to state absences wrongly, or with no recorded reading', () => {
    expect(evidence({ reads: [read('extract_filing.py@2026-12-24v')] }).statedAbsent.size).toBe(0);
    expect(evidence({ reads: [read('extract_filing.py@2026-12-26b')] }).statedAbsent.size).toBe(0);
    expect(evidence({ reads: [read(null)] }).statedAbsent.size).toBe(0);
    expect(evidence({ reads: [] }).statedAbsent.size).toBe(0);
  });

  it('never hides that a newer reading failed', () => {
    for (const status of ['FAILED', 'MANUAL_REVIEW']) {
      expect(evidence({ documents: [{ ...rhp, extractionStatus: status }] }).statedAbsent.size).toBe(0);
      const prospectus = { id: 'p', type: 'PROSPECTUS', extractionStatus: status, isActive: true };
      expect(evidence({ documents: [rhp, prospectus] }).statedAbsent.size).toBe(0);
    }
    const miss = { ...failure, cause: 'RHP peer_companies: peer_comparison_table_not_in_document' };
    expect(evidence({ failures: [miss, failure] }).statedAbsent.size).toBe(0);
  });

  it('never hides a value a source gave since', () => {
    const plan = [{ tableName: 'peer_companies', fieldName: 'company_name', state: 'SUPPLIED', answers: null }];
    expect([...evidence({ plan }).unconfirmed]).toEqual(['peers']);
  });
});

describe('loadBlankReasons: which IPOs are read again (D177)', () => {
  const TYPES = [
    { name: 'Mainboard', segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'] },
    { name: 'NSE SME', segment: 'SME', listingExchanges: ['NSE'] },
    { name: 'BSE SME', segment: 'SME', listingExchanges: ['BSE'] },
  ];
  const load = (type: (typeof TYPES)[number], over: Record<string, unknown>) =>
    loadBlankReasons(
      { id: '00000000-0000-4000-8000-000000000001', offeringType: 'IPO', documents: [rhp], ...type, ...over } as unknown as Parameters<typeof loadBlankReasons>[0],
      { financialData: null, statements: [] }
    );

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
    tables.rows = { field_extraction_failures: [failure], document_fetch_state: [read(OLDER)] };
  });
  afterEach(() => vi.useRealTimers());

  for (const type of TYPES) {
    it(`${type.name}: closed 8 days ago keeps "not stated", a current one shows "not confirmed"`, async () => {
      expect((await load(type, { status: 'LISTED', closeDate: '2026-12-22' })).peers).toBe('NOT_IN_FILING');
      expect((await load(type, { status: 'CLOSED', closeDate: '2026-12-23' })).peers).toBe('UNCONFIRMED');
      expect((await load(type, { status: 'OPEN', closeDate: '2027-01-02' })).peers).toBe('UNCONFIRMED');
      expect((await load(type, { status: 'UPCOMING', closeDate: null })).peers).toBe('UNCONFIRMED');
    });
  }
});
