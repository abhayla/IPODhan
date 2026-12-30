import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveIpoRow } from '../../repositories/ipo-identity';
import { normalizeCompanyNameForMatching } from '../../utils/company-name-normalizer';
import { generateIPOSlug } from '../../utils/slug';
import { companyNameRelation } from './early-row';
import { DEFAULT_IDENTITY_RULES as R } from './rules';

// Requirement 1.18: one decision for every way a record reaches a page by name.

interface Page {
  id: string; companyName: string; status: string; openDate: string; closeDate: string;
  priceRangeMin: number; priceRangeMax: number; isin?: string; symbol?: string; nseKey?: boolean; bseKey?: boolean;
}
const page = (id: string, companyName: string, over: Partial<Page> = {}): Page =>
  ({ id, companyName, status: 'UPCOMING', openDate: '2026-12-01', closeDate: '2026-12-03', priceRangeMin: 100, priceRangeMax: 105, ...over });
const full = (p: Page) => ({ isin: null, symbol: null, cin: null, ...p, slug: generateIPOSlug(p.companyName), segment: 'SME', offeringType: 'IPO' });

/** Every name step offers `named`; the key steps find a page only by an equal identifier. */
function repository(pages: Page[], named?: Page, step = 'findByFuzzyName') {
  const found = named ? full(named) : null;
  const one = (s: string) => async () => (s === step ? found : null);
  const many = (s: string) => async () => (s === step && found ? [found] : []);
  return {
    findByCin: async () => [],
    findByIsin: async (v: string) => pages.map(full).find((p) => p.isin === v) ?? null,
    findBySymbol: async (v: string) => pages.map(full).find((p) => p.symbol === v) ?? null,
    findByIdUncached: async (id: string) => pages.map(full).find((p) => p.id === id) ?? null,
    findByNormalizedName: one('findByNormalizedName'),
    findByNormalizedNamePrefix: many('findByNormalizedNamePrefix'),
    findBySlug: one('findBySlug'),
    findByFuzzyName: one('findByFuzzyName'),
    findLiveByOpenDate: many('findLiveByOpenDate'),
    loadEarlyJoinInput: async (exchange: 'NSE' | 'BSE') => ({
      rules: R,
      rows: pages.map((p) => ({
        id: p.id, slug: generateIPOSlug(p.companyName), name: p.companyName, segment: 'SME', status: p.status, cin: null,
        isin: p.isin ?? null, openDate: p.openDate, closeDate: p.closeDate, priceMin: p.priceRangeMin, priceMax: p.priceRangeMax,
        early: !(exchange === 'NSE' ? p.nseKey : p.bseKey), unkeyed: !p.nseKey && !p.bseKey,
      })),
    }),
    recordEarlyJoinHold: async () => {},
    closeEarlyJoinHolds: async () => {},
  } as unknown as Parameters<typeof resolveIpoRow>[0];
}

type Extra = Partial<Parameters<typeof resolveIpoRow>[1]>;
const arrive = (repo: Parameters<typeof resolveIpoRow>[0], companyName: string, over: Extra = {}) =>
  resolveIpoRow(repo, {
    companyName,
    normalizedName: normalizeCompanyNameForMatching(companyName),
    slug: generateIPOSlug(companyName),
    openDate: '2026-12-01',
    closeDate: '2026-12-03',
    priceRangeMin: 100,
    priceRangeMax: 105,
    segment: 'SME',
    offeringType: 'IPO',
    sourceKeys: [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '118' }],
    ...over,
  }).then((row) => (row ? row.id : 'own page'), () => 'held');

const STEPS = ['findByNormalizedName', 'findByNormalizedNamePrefix', 'findBySlug', 'findByFuzzyName', 'findLiveByOpenDate'];
let flag: string | undefined;
const setSwitch = (on: boolean) => { if (on) process.env.ENABLE_EARLY_PAGE_JOIN = 'true'; else delete process.env.ENABLE_EARLY_PAGE_JOIN; };
beforeEach(() => { flag = process.env.ENABLE_EARLY_PAGE_JOIN; setSwitch(true); });
afterEach(() => { if (flag === undefined) delete process.env.ENABLE_EARLY_PAGE_JOIN; else process.env.ENABLE_EARLY_PAGE_JOIN = flag; });

describe('an equal ISIN or exchange symbol beats a similar name', () => {
  const coded = page('coded', 'Zed Holdings', { isin: 'INE000A01011', symbol: 'SHRI', nseKey: true, bseKey: true });
  const alike = page('alike', 'Shriran Food Industry', { nseKey: true, bseKey: true });
  it.each(STEPS)('ISIN and symbol against the page found by %s', async (step) => {
    const repo = () => repository([coded, alike], alike, step);
    expect(await arrive(repo(), 'Shriram Food Industry', { isin: coded.isin })).toBe('coded');
    // A symbol alone never takes a record to another company's page, however weak the name it competes with.
    expect(await arrive(repo(), 'Shriram Food Industry', { symbol: coded.symbol })).not.toBe('coded');
  });

  it.each(STEPS)('a symbol on a page the rule joins beats the page found by %s', async (step) => {
    const short = page('short', 'Shriram Food', { symbol: 'SHRI', nseKey: true, bseKey: true });
    expect(await arrive(repository([short, alike], alike, step), 'Shriram Food Industry', { symbol: 'SHRI' })).toBe('short');
  });

  it('an ISIN beats the same name too; a reused symbol does not', async () => {
    const same = page('same', 'Shriram Food Industry', { nseKey: true, bseKey: true });
    const repo = () => repository([coded, same], same, 'findByNormalizedName');
    expect(await arrive(repo(), 'Shriram Food Industry', { isin: coded.isin })).toBe('coded');
    expect(await arrive(repo(), 'Shriram Food Industry', { symbol: coded.symbol })).toBe('same');
  });

  it('leaves the choice as it was while the switch is off', async () => {
    setSwitch(false);
    expect(await arrive(repository([coded, alike], alike), 'Shriram Food Industry', { isin: coded.isin })).toBe('alike');
  });
});

describe.each(['LISTED', 'CLOSED'])('beside a %s page', (status) => {
  const past = page('past', 'Shriram Food Industry', { status, nseKey: true });
  const other = { openDate: '2026-12-20', closeDate: '2026-12-22', priceRangeMin: 130, priceRangeMax: 140 };

  it.each(STEPS)('same name, other dates and band is held (%s)', async (step) => {
    expect(await arrive(repository([past], past, step), 'Shriram Food Industry', other)).toBe('held');
  });

  it('same name and band still joins the page for its second exchange', async () => {
    expect(await arrive(repository([past]), 'Shriram Food Industry')).toBe('past');
  });

  it('a one-letter slip with one other date is held, keyed for this exchange or not', async () => {
    for (const bseKey of [false, true]) {
      for (const over of [{ openDate: '2026-12-02' }, { closeDate: '2026-12-04' }]) {
        expect(await arrive(repository([{ ...past, bseKey }]), 'Shriran Food Industry', over)).toBe('held');
      }
    }
  });

  it('a slip with both dates or the band different stays another company', async () => {
    expect(await arrive(repository([past]), 'Shriran Food Industry', other)).toBe('own page');
    expect(await arrive(repository([past]), 'Shriran Food Industry', { openDate: '2026-12-02', priceRangeMin: 90 })).toBe('own page');
  });

  it('is not held while the switch is off', async () => {
    setSwitch(false);
    expect(await arrive(repository([past]), 'Shriran Food Industry', { openDate: '2026-12-02' })).toBe('own page');
  });
});

describe('a record that may be from an exchange never joins by name alone', () => {
  const early = page('early', 'Shriram Food Industry Exports');
  const wrong = { closeDate: '2026-12-05' };
  it.each(STEPS)('with no source key (%s)', async (step) => {
    expect(await arrive(repository([early], early, step), 'Shriram Food Industry', { ...wrong, sourceKeys: [] })).toBe('own page');
  });
  it.each(STEPS)('typed FPO (%s)', async (step) => {
    expect(await arrive(repository([early], early, step), 'Shriram Food Industry', { ...wrong, offeringType: 'FPO' })).toBe('own page');
  });
  it('with no source key joins the early page when the rule says so', async () => {
    expect(await arrive(repository([early]), 'Shriram Food Industry', { sourceKeys: null })).toBe('early');
  });
  it('a list record is not judged as an exchange record', async () => {
    const own = repository([early], early);
    expect(await arrive(own, 'Shriram Food Industry', { sourceKeys: [{ source: 'CHITTORGARH', keyType: 'CG_PAGE_ID', keyValue: '9' }] })).toBe('early');
  });
});

// Tester of PR 2425 (W7): the NSE browser fallback sends records with no source key. They follow the rule a keyed record follows.
describe('a record with no source key follows the same rule as one with a key', () => {
  const PAIRS = [
    ['Krishnamurthy Agro Infrastructure', 'Krishnamurthy Aqua Infrastructure Limited'],
    ['Global Infotech Solutions', 'Global Infratech Solutions Limited'],
    ['Kwality Pharma (Agra)', 'Kwality Pharma (Delhi) Limited'],
  ] as const;
  const PAGE_KEYS = [['no exchange key', {}], ['the BSE key', { bseKey: true }], ['the NSE key', { nseKey: true }]] as const;

  describe.each(PAGE_KEYS)('page holding %s', (_label, keys) => {
    it.each(PAIRS)('%s / %s', async (pageName, record) => {
      const p = page('p', pageName, keys);
      for (const step of STEPS) {
        expect(await arrive(repository([p], p, step), record, { sourceKeys: null })).toBe('own page');
      }
    });
  });
});

describe('an ISIN ends an early-page hold', () => {
  it('a page with another known ISIN is not the page a short name is waiting for', async () => {
    const p = page('p', 'Shriram Food', { isin: 'INE000A01011' });
    const missing = { closeDate: null };
    expect(await arrive(repository([p]), 'Shriram Food Industry', missing)).toBe('held');
    expect(await arrive(repository([p]), 'Shriram Food Industry', { ...missing, isin: 'INE000B01019' })).toBe('own page');
    expect(await arrive(repository([p]), 'Shriram Food Industry', { ...missing, isin: 'INE000A01011' })).toBe('p');
  });
});

// Tester of PR 2434: a page whose stored name still carries title text, and a late record from the other exchange.
describe.each(['LISTED', 'CLOSED'])('a %s page with title text in its name', (status) => {
  const NAME = 'Rays of Belief Limited- For Profit Social Enterprise';
  const otherClose = { closeDate: '2026-12-04' };
  const nse = { sourceKeys: [{ source: 'NSE' as const, keyType: 'NSE_ISSUE' as const, keyValue: 'RAYS|EQ' }] };

  it.each([['BSE', { bseKey: true }, nse], ['NSE', { nseKey: true }, {}]] as const)(
    'keyed by %s is joined by the other exchange, never doubled',
    async (_exchange, keys, record) => {
      const p = page('p', NAME, { status, ...keys });
      expect(await arrive(repository([p]), 'Rays of Belief Limited', { ...otherClose, ...record })).toBe('p');
    }
  );

  it('holds a record with other dates and band, and changes nothing', async () => {
    const p = page('p', NAME, { status, bseKey: true });
    const other = { openDate: '2026-12-20', closeDate: '2026-12-22', priceRangeMin: 130, priceRangeMax: 140, ...nse };
    expect(await arrive(repository([p]), 'Rays of Belief Limited', other)).toBe('held');
  });
});

describe('text after the legal form is title text, a dash inside a name is not', () => {
  it('reads the title text off a name', () => {
    expect(companyNameRelation('Rays of Belief Limited- For Profit Social Enterprise', 'Rays of Belief Limited')).toBe('SAME');
    expect(companyNameRelation('Sunrise Foods - Unit Two', 'Sunrise Foods - Unit Five')).toBe('DIFFERENT');
  });
});

// The cases required before the switch goes on (row E-late-record-closed-page-slip), with the dates as tested.
describe('required before the join switch: a late record beside a listed page', () => {
  const listed = { status: 'LISTED', openDate: '2026-12-09', closeDate: '2026-12-11', priceRangeMin: 100, priceRangeMax: 105 };
  const nse = [{ source: 'NSE' as const, keyType: 'NSE_ISSUE' as const, keyValue: 'T|EQ' }];
  const bse = [{ source: 'BSE' as const, keyType: 'BSE_IPO_NO' as const, keyValue: '118' }];

  it.each([['BSE', { bseKey: true }, nse], ['NSE', { nseKey: true }, bse]] as const)(
    'title text: the page keyed by %s takes the other exchange, one day apart on closing',
    async (_e, keys, sourceKeys) => {
      const p = page('p', 'Rays of Belief Limited- For Profit Social Enterprise', { ...listed, ...keys });
      expect(await arrive(repository([p]), 'Rays of Belief Limited', { openDate: '2026-12-09', closeDate: '2026-12-12', sourceKeys })).toBe('p');
    }
  );

  it.each([['BSE', { bseKey: true }, nse], ['NSE', { nseKey: true }, bse]] as const)(
    'same name, later dates and another band: the page keyed by %s is left alone',
    async (_e, keys, sourceKeys) => {
      const p = page('p', 'Kamal Polyplast', { ...listed, ...keys });
      const later = { openDate: '2027-01-28', closeDate: '2027-01-31', priceRangeMin: 210, priceRangeMax: 221, sourceKeys };
      for (const step of STEPS) expect(await arrive(repository([p], p, step), 'Kamal Polyplast Limited', later)).toBe('held');
    }
  );
});
