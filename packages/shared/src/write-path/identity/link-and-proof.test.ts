import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IDENTITY_RULES as R, advertCinMatches, cutAdvertBlocks, decideEarlyBind, evaluateHold, identityRulesFrom,
  judgeStoredLink, nameSimilarity, ownAdvertBlock, pickLink, proveKeys, scoreLink,
} from './index';

const rules = identityRulesFrom([]);
const row = { name: 'ICICI Prudential Asset Management Company Ltd', openDate: '2026-12-12', closeDate: '2026-12-16', segment: 'MAINBOARD' };
const amc = { name: 'ICICI Pru AMC Ltd', openDate: '2026-12-12', closeDate: '2026-12-16' };

describe('link score (OD-250)', () => {
  it('reads printed abbreviations as the same company', () => {
    expect(nameSimilarity(row.name, amc.name)).toBe(1);
  });
  it('links a clear best page and holds a tie', () => {
    expect(pickLink(row, [amc, { name: 'ICICI Securities', openDate: '2026-02-01' }], rules).verdict).toBe('LINK');
    expect(pickLink(row, [amc, { ...amc }], rules)).toMatchObject({ verdict: 'HELD', reason: 'NO_CLEAR_LEAD' });
  });
  it('holds below 9 points and never links under the 70% name ticket', () => {
    expect(pickLink({ name: row.name }, [amc], rules)).toMatchObject({ verdict: 'HELD', reason: 'BELOW_SCORE' });
    expect(pickLink(row, [{ ...amc, name: 'Transline Technologies' }], rules).verdict).toBe('NO_NAME_MATCH');
  });
  it('does not penalise an unwitnessed open date when the close date is exact (OD-211)', () => {
    const shifted = { ...amc, openDate: '2026-12-13' };
    const far = { ...row, openDate: '2026-11-01' };
    expect(scoreLink({ ...far, openDateUnwitnessed: true }, shifted, rules).score).toBe(R['link.name_097'] + R['link.close_same']);
    expect(scoreLink(far, shifted, rules).score).toBeLessThan(R['link.min_score']);
  });
  it('a stored rule overrides its default and junk is ignored', () => {
    expect(identityRulesFrom([{ ruleKey: 'link.min_score', value: '11' }, { ruleKey: 'nope', value: 1 }])['link.min_score']).toBe(11);
    expect(identityRulesFrom([{ ruleKey: 'link.min_score', value: 'abc' }])['link.min_score']).toBe(9);
  });
});

describe('stored link judgement (OD-252)', () => {
  it('passes the right page and fails another company', () => {
    expect(judgeStoredLink(row, amc, null, true, rules)).toMatchObject({ safe: true, verdict: 'PASS' });
    expect(judgeStoredLink(row, { ...amc, name: 'Meta Tech' }, 'PASS', true, rules)).toMatchObject({ safe: false, verdict: 'FAIL' });
  });
  it('an unreadable page keeps the last verdict; never judged is unsafe', () => {
    expect(judgeStoredLink(row, null, 'PASS', true, rules)).toMatchObject({ safe: true, verdict: 'KEPT_PASS' });
    expect(judgeStoredLink(row, null, 'FAIL', true, rules)).toMatchObject({ safe: false, verdict: 'KEPT_FAIL' });
    expect(judgeStoredLink(row, null, null, true, rules)).toMatchObject({ safe: false, verdict: 'NEVER_JUDGED' });
  });
  it('no second source means no new value', () => {
    expect(judgeStoredLink(row, amc, null, false, rules)).toMatchObject({ safe: false, verdict: 'NO_SECOND_SOURCE' });
    expect(judgeStoredLink(row, null, 'PASS', false, rules)).toMatchObject({ safe: false, verdict: 'NO_SECOND_SOURCE' });
  });
});

describe('key proof (OD-248, OD-249)', () => {
  const name = 'Kanohar Electricals Limited';
  const ex = { name, isin: 'INE000A01001', scripCode: '544001' };
  const cover = { name, cin: 'U31909UP1972PLC003635' };
  it('binds only when both official readings agree', () => {
    expect(proveKeys(name, ex, cover, null)).toEqual({ verdict: 'BIND', odd: null, keys: { isin: 'INE000A01001', cin: cover.cin, scripCode: '544001' } });
    expect(proveKeys(name, ex, null, null)).toEqual({ verdict: 'HOLD', reason: 'COVER_MISSING' });
    expect(proveKeys(name, null, cover, null)).toEqual({ verdict: 'HOLD', reason: 'EXCHANGE_MISSING' });
  });
  it('a disagreement needs a third reading, two against one', () => {
    const other = { name: 'Another Company Limited', cin: 'U11111MH2000PLC000001' };
    expect(proveKeys(name, ex, other, null)).toEqual({ verdict: 'HOLD', reason: 'NO_MAJORITY' });
    expect(proveKeys(name, ex, other, { name, isin: 'INE000A01001' })).toMatchObject({ verdict: 'BIND', odd: 'cover' });
    expect(proveKeys(name, { ...ex, cin: 'U11111MH2000PLC000001' }, cover, null)).toEqual({ verdict: 'HOLD', reason: 'NO_MAJORITY' });
  });
});

describe('held claims (OD-256)', () => {
  const now = new Date('2026-12-22T12:00:00Z');
  const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
  const base = { firstSeenAt: ago(0), lastSeenAt: ago(0), decided: false, resolved: false, candidateStatus: 'OPEN', escalatedAt: null };
  it('escalates the same day for a live IPO, after 3 days for a listed one, once', () => {
    expect(evaluateHold(base, now, rules)).toEqual({ state: 'OPEN', escalate: true });
    expect(evaluateHold({ ...base, candidateStatus: 'LISTED' }, now, rules).escalate).toBe(false);
    expect(evaluateHold({ ...base, candidateStatus: 'LISTED', firstSeenAt: ago(3) }, now, rules).escalate).toBe(true);
    expect(evaluateHold({ ...base, escalatedAt: ago(0) }, now, rules).escalate).toBe(false);
  });
  it('closes when decided, resolved or not seen for 30 days', () => {
    expect(evaluateHold({ ...base, decided: true }, now, rules).state).toBe('DECIDED');
    expect(evaluateHold({ ...base, resolved: true }, now, rules).state).toBe('RESOLVED');
    expect(evaluateHold({ ...base, firstSeenAt: ago(40), lastSeenAt: ago(30) }, now, rules).state).toBe('EXPIRED');
  });
});

describe('early row bind (OD-255, recorder only)', () => {
  const early = [{ id: 't', name: 'Transline Technologies Limited', segment: 'MAINBOARD', openDate: '2026-12-28', priceMax: 100 }];
  const rec = { name: 'Transline Technologies Ltd', segment: 'MAINBOARD', openDate: '2026-12-28', priceMax: 100 };
  it('binds one clear name and holds every contradiction', () => {
    expect(decideEarlyBind(rec, early, rules)).toMatchObject({ verdict: 'BIND', id: 't' });
    expect(decideEarlyBind({ ...rec, segment: 'SME' }, early, rules)).toMatchObject({ reason: 'SEGMENT' });
    expect(decideEarlyBind({ ...rec, priceMax: 120 }, early, rules)).toMatchObject({ reason: 'BAND_CONTRADICTS' });
    expect(decideEarlyBind({ ...rec, openDate: '2027-09-01' }, early, rules)).toMatchObject({ reason: 'OPEN_DATE_WINDOW' });
    expect(decideEarlyBind(rec, [...early, { ...early[0], id: 'u' }], rules)).toMatchObject({ reason: 'NOT_AHEAD' });
  });
});

describe('advert block (OD-251, replay only)', () => {
  const mine = 'U31909UP1972PLC003635';
  const theirs = 'U74999MH2010PLC207187';
  const page = `KANOHAR ELECTRICALS LIMITED\nCIN: ${mine}\nPrice Band: ₹ 601 to ₹ 632 per Equity Share\n${' filler'.repeat(60)}\nGLASS WALL SYSTEMS (INDIA) LIMITED\nCIN: ${theirs}\nPrice Band: ₹ 10 to ₹ 12 per Equity Share`;
  const owner = { cin: mine, name: 'Kanohar Electricals Limited', priceMin: 601, priceMax: 632 };
  it('takes only the block where CIN, name and band all agree', () => {
    expect(ownAdvertBlock(cutAdvertBlocks(page), owner)).toMatchObject({ verdict: 'OWN_BLOCK', block: { cin: mine, priceMax: 632 } });
    expect(ownAdvertBlock(cutAdvertBlocks(page), { ...owner, priceMax: 700 })).toMatchObject({ reason: 'NO_QUALIFYING_BLOCK' });
    expect(ownAdvertBlock(cutAdvertBlocks('no identifiers here'), owner)).toMatchObject({ reason: 'NO_CIN_PRINTED' });
  });
  it('tolerates one OCR digit, not two', () => {
    expect(advertCinMatches(mine, mine.slice(0, 20) + '6')).toBe(true);
    expect(advertCinMatches(mine, mine.slice(0, 19) + '99')).toBe(false);
  });
});

describe('a changed ISIN and a bracketed trade name (OD-362)', () => {
  const window = { openDate: '2026-06-23', closeDate: '2026-06-25', issueSize: 5_850_000_000 };
  const waterways = { name: 'Waterways Leisure Tourism Ltd.', isin: 'INE0LZF01013', ...window };
  const page = { name: 'Waterways Leisure Tourism', isin: 'INE0LZF01039', ...window };

  it('does not count a reissued equity ISIN of the same issuer against the page', () => {
    expect(judgeStoredLink(waterways, page, null, true, rules)).toMatchObject({ safe: true, verdict: 'PASS' });
  });
  it('still counts another issuer, or another security type, against it', () => {
    const same = scoreLink(waterways, { ...page, isin: waterways.isin }, rules).score;
    for (const isin of ['INE0LZX01039', 'INE0LZF07013']) {
      expect(scoreLink(waterways, { ...page, isin }, rules).score).toBe(same - R['link.isin_same'] + R['link.isin_differs']);
    }
  });

  const ace = { name: 'AceVector Limited', openDate: '2026-09-25', closeDate: '2026-09-29', isin: 'INE580P01029' };
  const snapdeal = { name: 'Acevector (Snapdeal)', openDate: '2026-09-25', closeDate: '2026-09-29', isin: 'INE580P01029' };

  it('reads past a bracketed trade name when the ISIN or the listing date also agrees', () => {
    expect(judgeStoredLink(ace, snapdeal, null, true, rules)).toMatchObject({ safe: true, verdict: 'PASS' });
    const dated = { ...ace, isin: null, listingDate: '2026-10-06' };
    expect(scoreLink(dated, { ...snapdeal, isin: null, listingDate: '2026-10-06' }, rules).name).toBe(1);
  });
  it('never reads past it on the name alone', () => {
    expect(judgeStoredLink({ ...ace, isin: null }, snapdeal, null, true, rules)).toMatchObject({ safe: false, verdict: 'FAIL' });
  });
});
