/**
 * Requirement 3.2: a record carrying another symbol than the page writes nothing, whichever step bound it. The
 * database is faked here; the real NSE and BSE save path is in scraper/tests/integration/live-name-rename.integration.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('./ipo-source-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ipo-source-keys')>()),
  resolveBySourceKeys: vi.fn(async () => ({ kind: 'miss' })),
  findDisputedKeysOnRow: vi.fn(async () => []),
  planSourceKeyWrite: vi.fn(async () => ({ ok: true })),
}));

import { fieldSources, ipoSourceKeys } from '../db/schema';
import { resolveIpoRow, type IpoIdentity } from './ipo-identity';
import type { IPORepository } from './ipo-repository';

const PAGE = {
  id: 'ipo-1', slug: 'jai-shree-oswal-limited', companyName: 'Jai Shree Oswal Limited', segment: 'SME', offeringType: 'IPO',
  status: 'OPEN', symbol: 'PAGESYM', openDate: '2026-12-28', priceRangeMin: 100, priceRangeMax: 105,
};
const SHARES = { shares: 4_000_000, priceMin: 100, priceMax: 105 };
const nseKey = (symbol: string, attrs: object = SHARES) => ({ source: 'NSE', keyType: 'NSE_ISSUE', keyValue: `${symbol}|SME`, attrs, recordOpenDate: '2026-12-28' });
const bseKey = { source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '7001', attrs: SHARES, recordOpenDate: '2026-12-28' };

interface World {
  page?: Record<string, unknown>;
  /** The record's symbol is one the page is remembered under. */
  alias?: boolean;
  /** Which source wrote the page's symbol; with `saved`, it gives the repository a database. */
  writer?: string | null;
  saved?: Array<Record<string, unknown>>;
  /** The record's ISIN is one the page is remembered under. */
  keptIsin?: boolean;
  /** No name step finds the page: the record's name is not the page's. */
  nameMiss?: boolean;
  /** The name the page carried before an admin wrote the current one. */
  formerName?: string;
}

function send(over: Partial<IpoIdentity> = {}, world: World = {}) {
  const page = { ...PAGE, ...world.page };
  const flag = vi.fn(async () => {});
  const rowsOf = (table: unknown) => (table === fieldSources ? (world.writer || world.formerName ? [{ source: world.writer, previous: world.formerName }] : [])
    : table === ipoSourceKeys ? (world.saved ?? []) : []);
  const db = {
    select: () => ({ from: (table: unknown) => ({ where: () => Object.assign(Promise.resolve(rowsOf(table)), { limit: async () => rowsOf(table) }) }) }),
  };
  const repo = {
    findByNormalizedName: async () => (world.nameMiss ? null : page),
    findByNormalizedNamePrefix: async () => [],
    findBySlug: async () => null,
    findByFuzzyName: async () => null,
    findAllByIsin: async () => (world.keptIsin ? [page] : []),
    findAllBySymbol: async () => (world.alias ? [page] : []),
    findByIdUncached: async () => page,
    recordAliasIdentityHold: flag,
    ...(world.writer !== undefined || world.saved ? { sourceKeyDb: () => db } : {}),
  };
  const identity = {
    companyName: 'Jai Shree Oswal Limited', normalizedName: 'jai shree oswal', slug: 'jai-shree-oswal-limited',
    symbol: 'OTHER', segment: 'SME', offeringType: 'IPO', openDate: '2026-12-28', closeDate: '2026-12-30',
    priceRangeMin: 100, priceRangeMax: 105, sourceKeys: [nseKey('OTHER')], ...over,
  } as IpoIdentity;
  return { flag, bound: resolveIpoRow(repo as unknown as IPORepository, identity) };
}

async function held(over: Partial<IpoIdentity> = {}, world: World = {}) {
  const { flag, bound } = send(over, world);
  await expect(bound).rejects.toMatchObject({ name: 'IdentityHeldForReviewError' });
  expect(flag).toHaveBeenCalledTimes(1);
}

async function accepted(over: Partial<IpoIdentity> = {}, world: World = {}) {
  const { flag, bound } = send(over, world);
  await expect(bound).resolves.toMatchObject({ id: 'ipo-1' });
  expect(flag).not.toHaveBeenCalled();
}

describe('a record under another symbol than the page (requirement 3.2)', () => {
  it.each([
    ['the same spelling', 'Jai Shree Oswal Limited'],
    ['a Sri spelling', 'Jai Sri Oswal Limited'],
  ])('is held and flagged every time it comes, with %s', async (_what, companyName) => {
    for (let cycle = 0; cycle < 3; cycle++) await held({ companyName });
  });

  it('is held when it names no source, as an exchange may have sent it', async () => {
    await held({ sourceKeys: [] });
  });

  it.each<[string, Partial<IpoIdentity>, World]>([
    ['the same symbol', { symbol: ' pagesym ' }, {}],
    ['no symbol on the record', { symbol: null }, {}],
    ['no symbol on the page', {}, { page: { symbol: null } }],
    ['another source than an exchange', { sourceKeys: [{ source: 'CHITTORGARH', keyType: 'CG_PAGE_ID', keyValue: '1' }] }, {}],
    ["an admin's create form", { holdOrigin: 'admin-create' }, {}],
  ])('is judged as before with %s', async (_what, over, world) => {
    await accepted(over, world);
  });
});

describe('symbols of two exchanges are not compared', () => {
  it('accepts a BSE record on a page whose symbol NSE wrote', async () => {
    await accepted({ sourceKeys: [bseKey] as IpoIdentity['sourceKeys'] }, { writer: 'NSE' });
  });

  it.each(['NSE', 'CHITTORGARH', null])('holds an NSE record where the page symbol was written by %s', async (writer) => {
    await held({}, { writer });
  });
});

describe('a symbol the page is remembered under (spec 9.2 item 26)', () => {
  it('accepts the record when the rule proves it is this offering', async () => {
    await accepted({}, { alias: true });
  });

  it('holds it when the record states no open date', async () => {
    await held({ openDate: null }, { alias: true });
  });
});

describe.each<[string, string, object]>([
  ['mainboard', 'MAINBOARD', nseKey('OTHER', SHARES)],
  ['NSE SME', 'SME', nseKey('OTHER')],
  ['BSE SME', 'SME', bseKey],
])('a record that arrives through a kept old symbol, %s', (_type, segment, key) => {
  const record = (over: Partial<IpoIdentity> = {}) => ({ segment, sourceKeys: [key], ...over }) as Partial<IpoIdentity>;
  const other = record({ companyName: 'Vraj Iron and Steel Limited', normalizedName: 'vraj iron and steel', slug: 'vraj-iron-and-steel-limited' });
  const kept: World = { page: { segment }, alias: true, writer: null, nameMiss: true };

  it('is held and flagged under another company’s name, on the same open date and price band', async () => {
    await held(other, kept);
  });

  it('is accepted under the page’s own name', async () => {
    await accepted(record(), kept);
  });

  it('is accepted under the name the page had before an admin renamed it', async () => {
    await accepted(record(), { ...kept, page: { segment, companyName: 'Oswal Agro Foods Limited' }, formerName: 'Jai Shree Oswal Limited' });
  });

  it('is accepted under the new symbol after a real symbol change', async () => {
    await accepted(record({ symbol: 'PAGESYM', sourceKeys: [] }), { ...kept, alias: false, nameMiss: false });
  });
});

describe.each<[string, string, object]>([
  ['mainboard', 'MAINBOARD', nseKey('PAGESYM', SHARES)],
  ['NSE SME', 'SME', nseKey('PAGESYM')],
  ['BSE SME', 'SME', bseKey],
])('a record that arrives through a kept old ISIN, %s', (_type, segment, key) => {
  const OLD_ISIN = 'INE000A01010';
  const record = (over: Partial<IpoIdentity> = {}) =>
    ({ segment, isin: OLD_ISIN, symbol: 'PAGESYM', sourceKeys: [key], ...over }) as Partial<IpoIdentity>;
  const other = record({ companyName: 'Vraj Iron and Steel Limited', normalizedName: 'vraj iron and steel', slug: 'vraj-iron-and-steel-limited' });
  const named = (companyName: string) =>
    record({ companyName, normalizedName: companyName.toLowerCase(), slug: 'jai-shree-oswal-limited-2' });
  /** The admin deleted the ISIN, or replaced it with another. */
  const deleted: World = { page: { segment, isin: null }, keptIsin: true, writer: null, nameMiss: true };
  const replaced: World = { ...deleted, page: { segment, isin: 'INE999Z01019' } };

  it.each<[string, World]>([['deleted', deleted], ['replaced', replaced]])(
    'is held and flagged under another company’s name when the ISIN was %s', async (_how, world) => {
      await held(other, world);
    });

  it('is held and flagged when the other company’s record carries no symbol', async () => {
    await held({ ...other, symbol: null }, deleted);
  });

  it('is accepted under the page’s own name', async () => {
    await accepted(record(), deleted);
  });

  it.each(['Jai Shree Oswal Ltd', 'Jai Shree Oswal Ltd.', 'JAI SHREE OSWAL LIMITED'])(
    'is accepted as %s', async (companyName) => {
      await accepted(named(companyName), deleted);
    });

  it('is accepted with "&" for "and"', async () => {
    await accepted(named('Jai Shree Oswal & Sons Limited'), { ...deleted, page: { segment, isin: null, companyName: 'Jai Shree Oswal and Sons Limited' } });
  });

  it('is accepted under a name shortened to 25 letters', async () => {
    await accepted(named('Jai Shree Oswal Industries'), { ...deleted, page: { segment, isin: null, companyName: 'Jai Shree Oswal Industries and Exports Limited' } });
  });

  it('is accepted under the name the page had before an admin renamed it', async () => {
    await accepted(record(), { ...deleted, page: { segment, isin: null, companyName: 'Oswal Agro Foods Limited' }, formerName: 'Jai Shree Oswal Limited' });
  });
});

describe('an NSE relaunch under a new symbol (OD-83)', () => {
  const old = (attrs: object, over: object = {}) => ({ ...nseKey('PAGESYM', attrs), state: 'ACTIVE', ...over });
  const postponed = old({ ...SHARES, postponed: true });

  it('accepts it against the saved NSE key', async () => {
    await accepted({}, { writer: 'NSE', saved: [postponed] });
  });

  it.each<[string, World]>([
    ['no saved NSE key', { writer: 'NSE', saved: [] }],
    ['another share count', { saved: [old({ ...SHARES, shares: 9_000_000, postponed: true })] }],
    ['an older record neither postponed nor earlier', { saved: [old(SHARES)] }],
    ["a saved key that is not the page's symbol", { saved: [old({ ...SHARES, postponed: true }, { keyValue: 'THIRD|SME' })] }],
    ['a superseded saved key', { saved: [old({ ...SHARES, postponed: true }, { state: 'SUPERSEDED' })] }],
  ])('holds it with %s', async (_what, world) => {
    await held({}, world);
  });

  // A run that writes no symbol (live figures, opening day) may save the relaunch before the full run.
  const replaced = (over: object = {}) => old({ ...SHARES, postponed: true }, { id: 'k1', state: 'SUPERSEDED', supersededBy: 'k2', stateReason: 'OD-83 relaunch', ...over });
  const newer = (symbol: string) => ({ ...nseKey(symbol), id: 'k2', state: 'ACTIVE' });

  it('accepts it once the relaunch key is saved in place of the page symbol key', async () => {
    await accepted({}, { writer: 'NSE', saved: [replaced(), newer('OTHER')] });
  });

  it.each<[string, World]>([
    ['the key that replaced it is not the record’s', { writer: 'NSE', saved: [replaced(), newer('THIRD')] }],
    ['an admin removed the page symbol key', { writer: 'NSE', saved: [replaced({ stateReason: 'admin_edit: symbol' }), newer('OTHER')] }],
  ])('still holds it when %s', async (_what, world) => {
    await held({}, world);
  });
});
