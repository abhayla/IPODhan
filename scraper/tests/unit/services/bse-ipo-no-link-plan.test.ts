import { describe, it, expect } from 'vitest';
import { planBseKeyLinks, numbersToRead, type KeyRow, type BseDetail } from '../../../src/services/bse-ipo-no-link-plan.js';

const row = (o: Partial<KeyRow> & { id: string; companyName: string }): KeyRow => ({
  slug: o.id,
  status: 'LISTED',
  openDate: '2026-11-10',
  closeDate: '2026-11-12',
  priceMax: 100,
  inScope: true,
  held: false,
  hasBseKey: false,
  bseKeyNeedsPerson: false,
  ...o,
});
const det = (o: Partial<BseDetail> & { ipoNo: number; name: string }): BseDetail => ({
  open: '2026-11-10',
  close: '2026-11-12',
  extended: false,
  priceMax: 100,
  ...o,
});
const OPTS = { today: '2026-12-14', closedWithinDays: null };
const verdicts = (rows: KeyRow[], details: BseDetail[], bound: number[] = [], opts = OPTS) =>
  planBseKeyLinks(rows, details, new Set(bound), opts).map((d) => `${d.row.id}:${d.verdict}`);

describe('planBseKeyLinks (E-bse-ipo-no-gap)', () => {
  it('links on exact normalized name, open, close and band', () => {
    expect(verdicts([row({ id: 'a', companyName: 'Deepa Jewellers Limited' })], [det({ ipoNo: 7922, name: 'DEEPA JEWELLERS LTD.' })])).toEqual(['a:LINK']);
  });

  it('refuses a fuzzy name', () => {
    expect(verdicts([row({ id: 'a', companyName: 'Deepa Jewellers Limited' })], [det({ ipoNo: 1, name: 'Deepa Jewellery Limited' })])).toEqual(['a:NO_MATCH']);
  });

  it('name matches but the open date differs: DATE_DIFFERS, never linked', () => {
    expect(verdicts([row({ id: 'a', companyName: 'Acme Ltd' })], [det({ ipoNo: 1, name: 'Acme Ltd', open: '2026-10-01', close: '2026-10-03' })])).toEqual(['a:DATE_DIFFERS']);
  });

  it('a different price max is DATE_DIFFERS; an unknown stored band does not block', () => {
    expect(verdicts([row({ id: 'a', companyName: 'Acme Ltd' })], [det({ ipoNo: 1, name: 'Acme Ltd', priceMax: 110 })])).toEqual(['a:DATE_DIFFERS']);
    expect(verdicts([row({ id: 'a', companyName: 'Acme Ltd', priceMax: null })], [det({ ipoNo: 1, name: 'Acme Ltd', priceMax: 110 })])).toEqual(['a:LINK']);
  });

  it('an extended issue compares the open date only (Antala 8070 shape)', () => {
    const d = det({ ipoNo: 8070, name: 'Antala Ltd', close: '2026-11-05', extended: true });
    expect(verdicts([row({ id: 'a', companyName: 'Antala Ltd', closeDate: '2026-11-09' })], [d])).toEqual(['a:LINK']);
    const notExtended = { ...d, extended: false };
    expect(verdicts([row({ id: 'a', companyName: 'Antala Ltd', closeDate: '2026-11-09' })], [notExtended])).toEqual(['a:DATE_DIFFERS']);
  });

  it('a twin row (hidden or non-IPO too) blocks both rows: rays-of-belief shape', () => {
    const a = row({ id: 'rays-of-belief-ltd', companyName: 'Rays of Belief Ltd' });
    const b = row({ id: 'rays-of-belief-ltd-o', companyName: 'Rays of Belief Ltd', inScope: false });
    expect(verdicts([a, b], [det({ ipoNo: 5, name: 'Rays of Belief Ltd' })])).toEqual(['rays-of-belief-ltd:TWIN']);
    const c = row({ id: 'rays-2', companyName: 'Rays of Belief Ltd' });
    expect(verdicts([a, c], [det({ ipoNo: 5, name: 'Rays of Belief Ltd' })])).toEqual(['rays-of-belief-ltd:TWIN', 'rays-2:TWIN']);
  });

  it('a same-name row more than 180 days away is not a twin', () => {
    const a = row({ id: 'a', companyName: 'Acme Ltd' });
    const old = row({ id: 'old', companyName: 'Acme Ltd', openDate: '2025-01-01', hasBseKey: true });
    expect(verdicts([a, old], [det({ ipoNo: 1, name: 'Acme Ltd' })])).toEqual(['a:LINK']);
  });

  it('two BSE records that fit are AMBIGUOUS; a relaunch pair links only the matching open date (7794/7900 shape)', () => {
    const a = row({ id: 'a', companyName: 'Dhanwel Ltd' });
    expect(verdicts([a], [det({ ipoNo: 1, name: 'Dhanwel Ltd' }), det({ ipoNo: 2, name: 'Dhanwel Ltd' })])).toEqual(['a:AMBIGUOUS']);
    expect(verdicts([a], [det({ ipoNo: 7794, name: 'Dhanwel Ltd', open: '2026-08-01', close: '2026-08-03' }), det({ ipoNo: 7900, name: 'Dhanwel Ltd' })])).toEqual(['a:LINK']);
  });

  it('a number any row already holds is TAKEN', () => {
    expect(verdicts([row({ id: 'a', companyName: 'Acme Ltd' })], [det({ ipoNo: 9, name: 'Acme Ltd' })], [9])).toEqual(['a:TAKEN']);
  });

  it('one number is never offered to two rows in one run', () => {
    const rows = [row({ id: 'a', companyName: 'Acme Ltd' }), row({ id: 'b', companyName: 'Acme Ltd', inScope: false })];
    const out = verdicts(rows, [det({ ipoNo: 9, name: 'Acme Ltd' })]);
    expect(out).toEqual(['a:TWIN']);
  });

  it('a row with a key in any state is skipped; DISPUTED or RELEASED is listed for a person', () => {
    expect(verdicts([row({ id: 'a', companyName: 'Acme Ltd', hasBseKey: true })], [det({ ipoNo: 1, name: 'Acme Ltd' })])).toEqual([]);
    expect(verdicts([row({ id: 'a', companyName: 'Acme Ltd', hasBseKey: true, bseKeyNeedsPerson: true })], [])).toEqual(['a:HAS_KEY']);
  });

  it('no open date is NO_DATE; held and out-of-scope rows are not judged', () => {
    expect(verdicts([row({ id: 'a', companyName: 'Acme Ltd', openDate: null })], [])).toEqual(['a:NO_DATE']);
    expect(verdicts([row({ id: 'a', companyName: 'Acme Ltd', held: true }), row({ id: 'b', companyName: 'Zed Ltd', inScope: false })], [])).toEqual([]);
  });

  it('the live window judges unclosed rows and rows closed within 45 days only', () => {
    const live = { today: '2026-12-14', closedWithinDays: 45 };
    const rows = [
      row({ id: 'recent', companyName: 'Recent Ltd', closeDate: '2026-12-01' }),
      row({ id: 'old', companyName: 'Old Ltd', closeDate: '2026-09-01' }),
      row({ id: 'open', companyName: 'Open Ltd', closeDate: null }),
    ];
    expect(verdicts(rows, [], [], live)).toEqual(['recent:NO_MATCH', 'open:NO_MATCH']);
  });
});

describe('numbersToRead', () => {
  it('reads unbound numbers newest first inside [lowest recent - 10, highest + 30], capped', () => {
    const bound = new Set([100, 101, 103]);
    const out = numbersToRead([100, 101, 103], bound, 5);
    expect(out).toEqual([133, 132, 131, 130, 129]);
    const all = numbersToRead([100, 103], bound, 1000);
    expect(all[0]).toBe(133);
    expect(all[all.length - 1]).toBe(90);
    expect(all).not.toContain(101);
  });
  it('reads nothing without a recent anchor or with cap 0', () => {
    expect(numbersToRead([], new Set(), 10)).toEqual([]);
    expect(numbersToRead([5], new Set([5]), 0)).toEqual([]);
  });
});
