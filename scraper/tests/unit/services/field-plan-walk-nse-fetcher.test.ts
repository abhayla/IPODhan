/**
 * Item 6 (#705 / #759): the NSE fetcher's answer contract.
 *
 * The behaviour under test is not "does it fetch" — it is WHICH OUTCOME it
 * returns when it cannot answer, because the walk treats the three very
 * differently:
 *
 *   NOT_PRINTED        settled; every rank answering this retires the field
 *                      (EXHAUSTED, next_due_at nulled, never asked again)
 *   CHECK_FAILED       transient; backs off and is re-asked
 *   NOT_AVAILABLE_YET  re-askable; taken the moment the source publishes
 *
 * Getting that wrong is exactly how #858 happened: 36 fields retired for good
 * because a "not here" was read as settled rather than not-yet. So each test
 * below pins one outcome, and the manifest-capability boundary is the only
 * place NOT_PRINTED may come from.
 */
import { describe, it, expect, vi } from 'vitest';
import { buildNseFetcher, NseFieldFetcherState } from '../../../src/services/field-plan-walk-nse-fetcher.js';

vi.mock('../../../src/scrapers/nse-scraper.js', () => ({
  scrapeNSEIPOs: vi.fn(async () => ({ ipos: [], subscriptions: [] })),
}));

const IPO_ID = '11111111-1111-1111-1111-111111111111';

function depsWith(capable: boolean, ipo: unknown = null) {
  return {
    ipoRepository: { findById: vi.fn(async () => ipo) } as never,
    isNseCapable: () => capable,
  };
}

describe('NSE fetcher — outcome contract (item 6)', () => {
  it('answers NOT_PRINTED only when the manifest says NSE is not capable', async () => {
    const fetcher = buildNseFetcher(depsWith(false), new NseFieldFetcherState());
    const answer = await fetcher(IPO_ID, 'ipos', '', 'open_date');
    expect(answer.outcome).toBe('NOT_PRINTED');
  });

  it('answers CHECK_FAILED TRANSIENT for a capable field this adapter cannot serve yet', async () => {
    // The manifest ranks NSE for ipos.status, but the board shape this fetcher
    // reads does not carry it. That is a code gap, not a settled "not here" —
    // retiring the field would mean extending the mapping later could not
    // bring it back without a manual requeue.
    const fetcher = buildNseFetcher(depsWith(true), new NseFieldFetcherState());
    const answer = await fetcher(IPO_ID, 'ipos', '', 'status');
    expect(answer.outcome).toBe('CHECK_FAILED');
    expect((answer as { transient?: boolean }).transient).toBe(true);
    expect((answer as { reason?: string }).reason).toMatch(/coverage gap, not a manifest no/);
  });

  it('answers NOT_AVAILABLE_YET when the IPO is not on the board — re-askable, never terminal', async () => {
    const fetcher = buildNseFetcher(depsWith(true, null), new NseFieldFetcherState());
    const answer = await fetcher(IPO_ID, 'ipos', '', 'open_date');
    expect(answer.outcome).toBe('NOT_AVAILABLE_YET');
  });

  it('a serveable field on a resolvable IPO is SUPPLIED with the board value', async () => {
    const nse = await import('../../../src/scrapers/nse-scraper.js');
    (nse.scrapeNSEIPOs as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ipos: [{ symbol: 'ACME', companyName: 'Acme Ltd', openDate: '2026-10-01' }],
      subscriptions: [],
    });
    const fetcher = buildNseFetcher(
      depsWith(true, { id: IPO_ID, symbol: 'ACME', companyName: 'Acme Ltd', isin: null }),
      new NseFieldFetcherState()
    );
    const answer = await fetcher(IPO_ID, 'ipos', '', 'open_date');
    expect(answer.outcome).toBe('SUPPLIED');
    expect((answer as { value?: unknown }).value).toBe('2026-10-01');
  });

  it('refuses to guess when two board rows share the symbol — CHECK_FAILED (UNKNOWN, OD-145), not a wrong SUPPLIED', async () => {
    const nse = await import('../../../src/scrapers/nse-scraper.js');
    (nse.scrapeNSEIPOs as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ipos: [
        { symbol: 'DUP', companyName: 'One Ltd', openDate: '2026-10-01' },
        { symbol: 'DUP', companyName: 'Two Ltd', openDate: '2026-11-01' },
      ],
      subscriptions: [],
    });
    const fetcher = buildNseFetcher(
      depsWith(true, { id: IPO_ID, symbol: 'DUP', companyName: 'One Ltd', isin: null }),
      new NseFieldFetcherState()
    );
    const answer = await fetcher(IPO_ID, 'ipos', '', 'open_date');
    expect(answer.outcome).toBe('CHECK_FAILED');
    expect((answer as { transient?: boolean }).transient).toBe(true);
    expect((answer as { reason?: string }).reason).toMatch(/ambiguous NSE match: 2 NSE rows share symbol DUP/);
  });

  it('OD-145 proof 4: an EMPTY board (scrapeNSEIPOs swallowed a total failure) answers CHECK_FAILED, never "not found"', async () => {
    const nse = await import('../../../src/scrapers/nse-scraper.js');
    (nse.scrapeNSEIPOs as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ipos: [], subscriptions: [], source: undefined });
    const state = new NseFieldFetcherState();
    const fetcher = buildNseFetcher(depsWith(true, { id: IPO_ID, symbol: 'ACME', companyName: 'Acme Ltd', isin: null }), state);
    const answer = await fetcher(IPO_ID, 'ipos', '', 'close_date');
    expect(answer.outcome).toBe('CHECK_FAILED');
    expect((answer as { transient?: boolean }).transient).not.toBe(false);
    expect((answer as { reason?: string }).reason).toMatch(/NSE board empty/);
    // Memoised for the cycle: a second field of the same cycle is CHECK_FAILED too, never NOT_AVAILABLE_YET.
    expect((await fetcher(IPO_ID, 'ipos', '', 'open_date')).outcome).toBe('CHECK_FAILED');
  });

  it('a non-empty board without this IPO is NOT_AVAILABLE_YET (re-askable; the override rule reads it as UNKNOWN)', async () => {
    const nse = await import('../../../src/scrapers/nse-scraper.js');
    (nse.scrapeNSEIPOs as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ipos: [{ symbol: 'OTHER', companyName: 'Other Ltd', openDate: '2026-10-01' }],
      subscriptions: [],
    });
    const fetcher = buildNseFetcher(
      depsWith(true, { id: IPO_ID, symbol: 'ACME', companyName: 'Acme Ltd', isin: null }),
      new NseFieldFetcherState()
    );
    expect((await fetcher(IPO_ID, 'ipos', '', 'close_date')).outcome).toBe('NOT_AVAILABLE_YET');
  });

  it('the board row of THIS IPO with a blank date says so (recordBlank); an IPO not on the board does not (8.3)', async () => {
    const nse = await import('../../../src/scrapers/nse-scraper.js');
    vi.mocked(nse.scrapeNSEIPOs).mockResolvedValueOnce({ ipos: [{ symbol: 'ACME', companyName: 'Acme Ltd', openDate: '2026-10-01' }], subscriptions: [] } as never);
    const fetcher = buildNseFetcher(depsWith(true, { id: IPO_ID, symbol: 'ACME', companyName: 'Acme Ltd', isin: null }), new NseFieldFetcherState());
    expect(await fetcher(IPO_ID, 'ipos', '', 'close_date')).toEqual({ outcome: 'NOT_AVAILABLE_YET', recordBlank: true });
  });

  it('fetches the board AT MOST ONCE per state instance (ruling 33)', async () => {
    const nse = await import('../../../src/scrapers/nse-scraper.js');
    const spy = nse.scrapeNSEIPOs as unknown as ReturnType<typeof vi.fn>;
    spy.mockClear();
    spy.mockResolvedValue({ ipos: [{ symbol: 'ACME', companyName: 'Acme Ltd', openDate: '2026-10-01' }], subscriptions: [] });

    const state = new NseFieldFetcherState();
    const deps = depsWith(true, { id: IPO_ID, symbol: 'ACME', companyName: 'Acme Ltd', isin: null });
    const fetcher = buildNseFetcher(deps, state);

    await fetcher(IPO_ID, 'ipos', '', 'open_date');
    await fetcher(IPO_ID, 'ipos', '', 'close_date');
    await fetcher(IPO_ID, 'ipos', '', 'lot_size');

    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('NSE walk: a one-day exchange window never answers over a longer stored one (E-utazzo-dates-conflict)', () => {
  const stored = { id: IPO_ID, symbol: 'ACME', companyName: 'Acme Ltd', isin: null, offeringType: 'IPO', openDate: '2026-12-28', closeDate: '2026-12-30' };

  it.each(['open_date', 'close_date'])('board %s: not supplied', async (field) => {
    const { scrapeNSEIPOs } = await import('../../../src/scrapers/nse-scraper.js');
    vi.mocked(scrapeNSEIPOs).mockResolvedValueOnce({ ipos: [{ symbol: 'ACME', companyName: 'Acme Ltd', openDate: '2026-12-24', closeDate: '2026-12-24' }], subscriptions: [] } as never);
    const answer = await buildNseFetcher(depsWith(true, stored), new NseFieldFetcherState())(IPO_ID, 'ipos', '', field);
    expect(answer).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });

  it.each(['open_date', 'close_date'])('ipo-detail %s: not supplied', async (field) => {
    const payload = {
      companyName: 'Acme Limited',
      issueInfo: { dataList: [{ title: 'Acme Limited', value: null }, { title: 'Symbol', value: 'ACME' }, { title: 'Issue Period', value: '24-Dec-2026 to 24-Dec-2026' }] },
    };
    const { scrapeNSEIPOs } = await import('../../../src/scrapers/nse-scraper.js');
    vi.mocked(scrapeNSEIPOs).mockResolvedValue({ ipos: [], subscriptions: [] } as never);
    const deps = { ...depsWith(true, stored), nseIssueKeys: async () => ['ACME|EQ'], fetchNseDetail: async () => payload };
    const answer = await buildNseFetcher(deps, new NseFieldFetcherState())(IPO_ID, 'ipos', '', field);
    expect(answer).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });
});

describe('NSE walk: a later event of the same company never supplies the IPO page (requirement 3.9)', () => {
  const stored = { id: IPO_ID, symbol: 'ACME', companyName: 'Acme Ltd', isin: 'INE000A01011', offeringType: 'IPO', openDate: '2026-09-01', closeDate: '2026-09-03' };
  const rights = { offeringType: 'RIGHTS', openDate: '2026-12-21', closeDate: '2026-12-29' };
  async function ask(rows: unknown[], ipo: unknown = stored) {
    const nse = await import('../../../src/scrapers/nse-scraper.js');
    (nse.scrapeNSEIPOs as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ipos: rows, subscriptions: [] });
    const fetcher = buildNseFetcher(depsWith(true, ipo), new NseFieldFetcherState());
    return fetcher(IPO_ID, 'ipos', '', 'close_date');
  }

  it.each([
    ['symbol', { symbol: 'ACME', companyName: 'Acme Ltd' }],
    ['isin', { isin: 'INE000A01011', companyName: 'Acme Limited Rights' }],
    ['name', { companyName: 'Acme Ltd' }],
  ])('does not supply from a rights row matched by %s', async (_key, identity) => {
    expect((await ask([{ ...identity, ...rights }])).outcome).toBe('NOT_AVAILABLE_YET');
  });

  it.each(['RIGHTS', 'BUYBACK', 'TENDER', 'OFS'])('takes the IPO row when a %s row shares the symbol', async (offeringType) => {
    const answer = await ask([
      { symbol: 'ACME', companyName: 'Acme Ltd', ...rights, offeringType },
      { symbol: 'ACME', companyName: 'Acme Ltd', offeringType: 'IPO', closeDate: '2026-09-04' },
    ]);
    expect(answer).toMatchObject({ outcome: 'SUPPLIED', value: '2026-09-04' });
  });

  it('still supplies a rights record its own dates', async () => {
    const answer = await ask([{ symbol: 'ACME', companyName: 'Acme Ltd', ...rights }], { ...stored, offeringType: 'RIGHTS' });
    expect(answer).toMatchObject({ outcome: 'SUPPLIED', value: '2026-12-29' });
  });
});
