import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveIpoRow, type IpoIdentity } from '../../repositories/ipo-identity';
import { normalizeCompanyNameForMatching } from '../../utils/company-name-normalizer';
import { generateIPOSlug } from '../../utils/slug';
import { DEFAULT_IDENTITY_RULES as R } from './rules';

// Requirement 3.2: a Shree / Shri / Sri variant is one company only while nothing else says otherwise.

const terms = { openDate: '2026-12-28', closeDate: '2026-12-30', priceRangeMin: 100, priceRangeMax: 105 };
const BOARDS = [
  ['MAINBOARD', 'NSE', 'NSE_ISSUE', 'T1|EQ'], ['MAINBOARD', 'BSE', 'BSE_IPO_NO', '7001'],
  ['SME', 'NSE', 'NSE_ISSUE', 'T1|SME'], ['SME', 'BSE', 'BSE_IPO_NO', '7002'],
] as const;
type Board = readonly ['MAINBOARD' | 'SME', 'NSE' | 'BSE', string, string];

interface Page { symbol: string | null; status?: string; name?: string }

function repository(board: Board, stored: Page) {
  const held: unknown[] = [];
  const name = stored.name ?? 'Shree Oswal Cables Limited';
  const row = {
    id: 'old', companyName: name, slug: generateIPOSlug(name), status: stored.status ?? 'UPCOMING', offeringType: 'IPO',
    segment: board[0], ...terms, symbol: stored.symbol, isin: null, cin: null,
  };
  const nothing = async () => null;
  const none = async () => [];
  const byName = async (normalized: string) => (normalizeCompanyNameForMatching(name) === normalized ? row : null);
  const repo = {
    findByCin: none, findByIsin: nothing, findBySymbol: async (v: string) => (row.symbol === v ? row : null),
    findByIdUncached: async (id: string) => (id === row.id ? row : null),
    findByNormalizedName: byName, findByNormalizedNamePrefix: none, findBySlug: nothing, findByFuzzyName: nothing, findLiveByOpenDate: none,
    // As the repository loads them: the early rows carry no symbol, and an NSE symbol is the NSE key.
    loadEarlyJoinInput: async (exchange: string) => ({
      rules: R,
      rows: [{ id: row.id, slug: row.slug, name, segment: row.segment, status: row.status, cin: null, isin: null,
        openDate: row.openDate, closeDate: row.closeDate, priceMin: row.priceRangeMin, priceMax: row.priceRangeMax,
        early: exchange === 'BSE' || !row.symbol, unkeyed: !row.symbol }],
    }),
    recordEarlyJoinHold: async (...a: unknown[]) => { held.push(a); },
    recordAliasIdentityHold: async (...a: unknown[]) => { held.push(a); },
    closeEarlyJoinHolds: async () => {},
    recordSymbolJoinRefused: async () => {},
  };
  return repo as unknown as Parameters<typeof resolveIpoRow>[0];
}

const arrive = (board: Board, stored: Page, over: Partial<IpoIdentity> = {}) => {
  const [segment, source, keyType, keyValue] = board;
  const companyName = over.companyName ?? 'Shri Oswal Cables Limited';
  return resolveIpoRow(repository(board, stored), {
    normalizedName: normalizeCompanyNameForMatching(companyName), slug: generateIPOSlug(companyName), ...terms,
    segment, offeringType: 'IPO', symbol: 'PXS', sourceKeys: [{ source, keyType, keyValue }], ...over, companyName,
  } as IpoIdentity).then((found) => found?.id ?? 'create', () => 'held');
};

const MOVED = [
  ['moved dates', { openDate: '2027-01-09', closeDate: '2027-01-12' }],
  ['a new band', { priceRangeMin: 90, priceRangeMax: 95 }],
  ['moved dates and a new band', { openDate: '2027-01-09', closeDate: '2027-01-12', priceRangeMin: 90, priceRangeMax: 95 }],
] as const;

describe.each([['on', 'true'], ['off', 'false']])('join switch %s', (_label, value) => {
  const on = value === 'true';
  let flag: string | undefined;
  beforeEach(() => { flag = process.env.ENABLE_EARLY_PAGE_JOIN; process.env.ENABLE_EARLY_PAGE_JOIN = value; });
  afterEach(() => { if (flag === undefined) delete process.env.ENABLE_EARLY_PAGE_JOIN; else process.env.ENABLE_EARLY_PAGE_JOIN = flag; });

  describe.each(BOARDS)('%s %s', (...board) => {
    it('another symbol under a variant spelling never reaches the page', async () => {
      expect(await arrive(board, { symbol: 'PXS' }, { symbol: 'ZZQ' })).toBe(on ? 'held' : 'create');
    });

    it.each(MOVED)('the same symbol with %s joins the page', async (_what, over) => {
      for (const status of ['UPCOMING', 'OPEN', 'POSTPONED']) {
        expect(await arrive(board, { symbol: 'PXS', status }, over)).toBe('old');
      }
    });

    // With the switch off the join rule does not run: the second page is today's behaviour, not changed here.
    it.each([['2026-12-27'], ['2026-12-29']])('no symbol on the page, opening %s: no second page', async (openDate) => {
      expect(await arrive(board, { symbol: null }, { openDate })).toBe(on ? 'held' : 'create');
    });

    it('a different company with a similar name still gets its own page', async () => {
      expect(await arrive(board, { symbol: null }, { companyName: 'Shri Oswal Wires Limited', openDate: '2026-12-29' })).toBe('create');
    });

    it('the same spelling under another symbol never reaches the page either', async () => {
      const found = await arrive(board, { symbol: 'PXS' }, { companyName: 'Shree Oswal Cables Limited', symbol: 'ZZQ' });
      expect(found).toBe('held');
    });
  });
});
