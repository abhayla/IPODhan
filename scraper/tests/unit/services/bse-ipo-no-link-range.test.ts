/**
 * E-bse-ipo-no-gap, 23 Dec 2026 prod dry run: black-opal-consultants-ltd has two BSE records (8017 and 8059) with the
 * same name and dates. The tool read them in different 150-number chunks, so each chunk saw one and printed LINK.
 * Ambiguity is only judged when every number in the range was read; anything less links nothing.
 */
import { describe, it, expect } from 'vitest';
import { planBseKeyLinks, repairNumberRange, type KeyRow, type BseDetail, type KeyDecision } from '../../../src/services/bse-ipo-no-link-plan.js';
import { runBseKeyPass } from '../../../src/services/bse-ipo-no-link.js';
import type { BSEDetailRow } from '../../../src/scrapers/bse-api-scraper.js';

const NAME = 'BLACK OPAL CONSULTANTS LIMITED';
/** A database that answers the pass's two reads: the stored rows, then the bound numbers. */
const fakeDb = (rows: Record<string, unknown>[], bound: { value: string; openDate: string }[] = []) => {
  let call = 0;
  return { execute: async () => ({ rows: call++ === 0 ? rows : bound }) } as never;
};
const stored = (o: Record<string, unknown> = {}) => ({
  id: 'r1', slug: 'black-opal-consultants-ltd', companyName: NAME, status: 'LISTED', openDate: '2026-09-29', closeDate: '2026-10-01',
  priceMax: '101', lotSize: 600, inScope: true, scraper_locked: false, hidden_at: null, hasBseKey: false, needsPerson: false, bseIpoNo: null, activeKeyNo: null, keys: null, ...o,
});
const record = (n: number): BSEDetailRow =>
  ({ IPO_NO: String(n), ScripName: NAME, Issue_Period: '29 Sep 2026 to 01 Oct 2026', Price_Band: '96.00-101.00', Market_Lot: '600', Security_Type: 'Equity' }) as BSEDetailRow;
/** Below the range BSE holds issues from before this one, which is where the downward read stops. */
const earlier = { ScripName: 'Earlier Issue Limited', Issue_Period: '01 Jul 2026 to 03 Jul 2026' } as BSEDetailRow;
const fetchDetail = async (n: number) => (n === 8017 || n === 8059 ? record(n) : n < 8000 ? earlier : null);
const range = (hi: number, lo: number) => Array.from({ length: hi - lo + 1 }, (_, i) => hi - i);
const pass = (o: Partial<Parameters<typeof runBseKeyPass>[0]> = {}) =>
  runBseKeyPass({ db: fakeDb([stored()]), today: '2026-12-23', apply: false, mode: 'repair', numbers: range(8070, 8000), readCap: 1000, fetchDetail, paceMs: 0, ...o });

describe('ambiguity is judged over the whole number range', () => {
  it('both records read: AMBIGUOUS', async () => {
    const res = await pass();
    expect(res.counts).toEqual({ AMBIGUOUS: 1 });
  });

  it('a range cut off by the read cap (the chunk that saw only 8059) links nothing', async () => {
    const res = await pass({ readCap: 30 });
    expect(res.counts).toEqual({ INCOMPLETE: 1 });
    expect(res.decisions[0].reason).toMatch(/not all read/);
  });

  it('one failed read (8017 unreadable) links nothing', async () => {
    const res = await pass({ fetchDetail: async (n) => { if (n === 8017) throw new Error('HTTP 403'); return fetchDetail(n); } });
    expect(res.counts).toEqual({ INCOMPLETE: 1 });
  });

  it('the live pass with more unread numbers than its cap links nothing', async () => {
    const res = await pass({ db: fakeDb([stored()], [{ value: '8050', openDate: '2026-12-01' }]), mode: 'live', numbers: undefined, readCap: 25, today: '2026-11-01' });
    expect(res.counts).toEqual({ INCOMPLETE: 1 });
  });

  it('the repair range always covers the derived window; --from/--to only widen it', () => {
    expect(repairNumberRange([7900, 8100], [7900], null, null)).toEqual({ hi: 8130, lo: 7890 });
    expect(repairNumberRange([7900, 8100], [7900], 8172, 8023)).toEqual({ hi: 8172, lo: 7890 });
    expect(repairNumberRange([7900, 8100], [7900], null, 7000)).toEqual({ hi: 8130, lo: 7000 });
    expect(repairNumberRange([], [], null, null)).toBeNull();
  });
});

const keyRow = (o: Partial<KeyRow> = {}): KeyRow => ({
  id: 'a', slug: 'meta-tech-ventures', companyName: 'Meta Tech Ventures', status: 'LISTED', openDate: '2026-12-15', closeDate: '2026-12-17',
  priceMax: 77, inScope: true, held: false, hasBseKey: false, bseKeyNeedsPerson: false, ...o,
});
const OPTS = { today: '2026-12-23', closedWithinDays: null };
const run = (rows: KeyRow[], details: BseDetail[] = [], opts: Parameters<typeof planBseKeyLinks>[3] = OPTS) => {
  const skipped: string[] = [];
  const out: KeyDecision[] = planBseKeyLinks(rows, details, new Set(), { ...opts, onSkip: (r, why) => skipped.push(`${r.slug}: ${why}`) });
  return { verdicts: out.map((d) => d.verdict), skipped };
};

describe('no row is skipped without a line', () => {
  it('names the reason for every skipped row', () => {
    expect(run([keyRow({ inScope: false })]).skipped).toEqual([expect.stringMatching(/not an IPO, or hidden/)]);
    expect(run([keyRow({ held: true })]).skipped).toEqual([expect.stringMatching(/locked from scraper writes/)]);
    expect(run([keyRow({ hasBseKey: true, keySummary: '8144 SUPERSEDED' })]).skipped).toEqual([expect.stringContaining('8144 SUPERSEDED')]);
    expect(run([keyRow({ closeDate: '2026-09-01' })], [], { today: '2026-12-23', closedWithinDays: 45 }).skipped).toEqual([expect.stringMatching(/more than 45 days/)]);
  });

  it('an ACTIVE key whose number never reached the row is filled; a different number is named for a person', () => {
    expect(run([keyRow({ hasBseKey: true, activeKeyNo: 8144, bseIpoNo: null })]).verdicts).toEqual(['COLUMN_FILL']);
    expect(run([keyRow({ hasBseKey: true, activeKeyNo: 8144, bseIpoNo: 8001 })]).verdicts).toEqual(['KEY_COLUMN_DIFFERS']);
    expect(run([keyRow({ hasBseKey: true, activeKeyNo: 8144, bseIpoNo: 8144 })]).verdicts).toEqual([]);
  });

  it('a row that already shows another number is never offered a different one', () => {
    const d: BseDetail = { ipoNo: 8059, name: 'Meta Tech Ventures', open: '2026-12-15', close: '2026-12-17', extended: false, priceMax: 77 };
    expect(run([keyRow({ bseIpoNo: 8017 })], [d]).verdicts).toEqual(['NUMBER_DIFFERS']);
    expect(run([keyRow({ bseIpoNo: 8059 })], [d]).verdicts).toEqual(['LINK']);
  });
});
