import { describe, it, expect, vi } from 'vitest';
import { runClosedListedWitnessJob } from '../../src/scheduler/jobs/closed-listed-witness-job.js';
import { hasListingEvidence } from '@ipodhan/shared/utils/ipo-status-ladder';

// Real rows: BSE ListofScripData, read 22 Dec 2026.
const bseRows = [{ scripCode: '545064', name: 'SOBO Films Holding Ltd', isin: 'INE1NXX01015', group: 'MT', status: 'Active' }];
const sobo = {
  id: 'i1', slug: 'sobo-films-holdings', company_name: 'Sobo Films Holdings', symbol: null, isin: null, bse_scrip_code: null,
  segment: 'SME', open_date: '2026-12-09', close_date: '2026-12-11', listing_date: '2026-12-16', listing_date_source: 'CHITTORGARH',
};
const chitt = { source: 'CHITTORGARH', value: '2026-12-16', at: '2026-12-14T02:41:26Z' };

function deps(candidates: unknown[], stored: unknown[] = [chitt]) {
  let witnesses: unknown = stored;
  const updateWitnessesOnly = vi.fn(async ({ merge }: any) => {
    const next = merge(witnesses, null);
    if (next) witnesses = next.witnesses;
    return { updated: next !== null };
  });
  return {
    loadCandidates: vi.fn(async () => candidates as never),
    fetchNse: vi.fn(async () => []),
    fetchBse: vi.fn(async () => bseRows),
    fieldSources: { updateWitnessesOnly },
    loadSilent: vi.fn(async () => [] as never),
    now: new Date('2026-12-22T18:00:00Z'),
    stored: () => witnesses,
  };
}

describe('closed IPO past its listing date and held by the exchange list', () => {
  it('records the exchange witness, and the status ladder then has its evidence', async () => {
    const d = deps([sobo]);
    const r = await runClosedListedWitnessJob(d);
    expect(r.written).toEqual(['sobo-films-holdings']);
    expect(hasListingEvidence({
      listingDate: '2026-12-16', listingDateSource: 'CHITTORGARH', listingPrice: null, today: '2026-12-23',
      openDate: '2026-12-09', closeDate: '2026-12-11', status: 'CLOSED', listingDateWitnesses: d.stored(),
    })).toBe(true);
  });
  it('writes nothing for an issue the lists do not hold', async () => {
    const d = deps([{ ...sobo, company_name: 'No Such Issue' }]);
    const r = await runClosedListedWitnessJob(d);
    expect(r.written).toEqual([]);
    expect(d.stored()).toEqual([chitt]);
  });
  it('does not take a plural-only name match from the other board or from two rows', async () => {
    const mainboard = deps([{ ...sobo, segment: 'MAINBOARD' }]);
    expect((await runClosedListedWitnessJob(mainboard)).written).toEqual([]);
    const twice = deps([sobo]);
    twice.fetchBse.mockResolvedValue([...bseRows, { ...bseRows[0], scripCode: '999999' }]);
    expect((await runClosedListedWitnessJob(twice)).written).toEqual([]);
  });
  it('does not fetch the exchange lists when nothing is waiting', async () => {
    const d = deps([]);
    await runClosedListedWitnessJob(d);
    expect(d.fetchBse).not.toHaveBeenCalled();
  });
});

describe('requirement 9.4: the exchange listing date read that stops answering is reported once', () => {
  const silentRow = (id: string, slug: string) => ({ id, slug, company_name: slug, segment: 'SME', listing_date: '2026-12-16', listing_date_source: 'CHITTORGARH' });

  function alarmDeps(silent: unknown[], sendResult = { sent: true } as { sent: boolean; reason?: string }) {
    const claimed = new Set<string>();
    const send = vi.fn(async () => sendResult);
    return {
      ...deps([]),
      loadSilent: vi.fn(async () => silent as never),
      alert: {
        env: 'staging',
        send,
        isClaimed: async (k: string) => claimed.has(k),
        claim: async (k: string) => { claimed.add(k); },
      },
      send,
    };
  }

  it('sends one alarm that names every silent IPO, also when no row waits for a witness', async () => {
    const d = alarmDeps([silentRow('i1', 'sobo-films'), silentRow('i2', 'other-co')]);
    const r = await runClosedListedWitnessJob(d);
    expect(d.send).toHaveBeenCalledTimes(1);
    const [, title, opts] = d.send.mock.calls[0] as unknown as [string, string, { body: string }];
    expect(title).toContain('2');
    expect(opts.body).toContain('sobo-films');
    expect(opts.body).toContain('other-co');
    expect(r.silentReported).toEqual(['sobo-films', 'other-co']);
  });

  it('does not repeat the alarm for an IPO already reported', async () => {
    const d = alarmDeps([silentRow('i1', 'sobo-films')]);
    await runClosedListedWitnessJob(d);
    const again = await runClosedListedWitnessJob(d);
    expect(d.send).toHaveBeenCalledTimes(1);
    expect(again.silentReported).toEqual([]);
  });

  it('tries again on the next run when the alarm was not sent', async () => {
    const d = alarmDeps([silentRow('i1', 'sobo-films')], { sent: false, reason: 'HTTP 500' });
    const r = await runClosedListedWitnessJob(d);
    await runClosedListedWitnessJob(d);
    expect(r.silentReported).toEqual([]);
    expect(d.send).toHaveBeenCalledTimes(2);
  });

  it('sends nothing when the exchange has answered for every IPO', async () => {
    const d = alarmDeps([]);
    await runClosedListedWitnessJob(d);
    expect(d.send).not.toHaveBeenCalled();
  });

  it('a failed alarm read does not stop the witness job', async () => {
    const d = { ...deps([sobo]), loadSilent: vi.fn(async () => { throw new Error('db down'); }) };
    expect((await runClosedListedWitnessJob(d)).written).toEqual(['sobo-films-holdings']);
  });
});
