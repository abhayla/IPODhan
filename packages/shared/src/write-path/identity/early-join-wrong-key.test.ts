import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveIpoRow, type IpoIdentity } from '../../repositories/ipo-identity';
import { normalizeCompanyNameForMatching } from '../../utils/company-name-normalizer';
import { generateIPOSlug } from '../../utils/slug';
import { companyNameRelation } from './early-row';
import { DEFAULT_IDENTITY_RULES as R } from './rules';

// Requirement 1.18: with the switch on, an ISIN or symbol never takes a record from its own page to another one.

const ISIN = 'INE000A01011';
const current = { openDate: '2026-12-28', closeDate: '2026-12-30', priceRangeMin: 100, priceRangeMax: 105 };
const yearsAgo = { openDate: '2023-03-01', closeDate: '2023-03-03', priceRangeMin: 40, priceRangeMax: 42 };

interface Page {
  id: string; companyName: string; status: string; offeringType: string; segment: string;
  openDate: string | null; closeDate: string | null; priceRangeMin: number | null; priceRangeMax: number | null;
  isin: string | null; symbol: string | null; nseKey?: boolean;
}

const page = (id: string, companyName: string, over: Partial<Page> = {}): Page => ({
  id, companyName, status: 'UPCOMING', offeringType: 'IPO', segment: 'SME', ...current, isin: null, symbol: null, ...over,
});

/** The finders behave as the repository does: exact name, key column, and the 180-day window of the early pages. */
function repository(pages: Page[], nameFinders = true) {
  const held: unknown[] = [];
  const refused: unknown[][] = [];
  const withSlug = (p: Page) => ({ ...p, slug: `${generateIPOSlug(p.companyName)}-${p.id}`, cin: null });
  const rows = pages.map(withSlug);
  const byName = (name: string, keyBoundId?: string | null) => {
    if (!nameFinders) return null;
    const same = rows.filter((r) => normalizeCompanyNameForMatching(r.companyName) === name);
    return same.find((r) => r.id === keyBoundId) ?? same[0] ?? null;
  };
  const repo = {
    findByCin: async () => [],
    findByIsin: async (v: string) => rows.find((r) => r.isin === v) ?? null,
    findBySymbol: async (v: string) => rows.find((r) => r.symbol === v) ?? null,
    findByIdUncached: async (id: string) => rows.find((r) => r.id === id) ?? null,
    findByNormalizedName: async (name: string, _type?: string, narrowing?: { keyBoundId?: string | null }) => byName(name, narrowing?.keyBoundId),
    findByNormalizedNamePrefix: async () => [],
    findBySlug: async () => null,
    findByFuzzyName: async () => null,
    findLiveByOpenDate: async () => [],
    loadEarlyJoinInput: async () => ({
      rows: rows
        .filter((r) => (r.openDate ?? '9999') >= '2026-07-01')
        .map((r) => ({ id: r.id, slug: r.slug, name: r.companyName, segment: r.segment, status: r.status, cin: null, isin: r.isin,
          openDate: r.openDate, closeDate: r.closeDate, priceMin: r.priceRangeMin, priceMax: r.priceRangeMax, early: !r.nseKey, unkeyed: !r.nseKey })),
      rules: R,
    }),
    recordEarlyJoinHold: async (...a: unknown[]) => { held.push(a); },
    recordAliasIdentityHold: async (...a: unknown[]) => { held.push(a); },
    closeEarlyJoinHolds: async () => {},
    recordSymbolJoinRefused: async (...a: unknown[]) => { refused.push(a); },
  };
  return { repo: repo as unknown as Parameters<typeof resolveIpoRow>[0], held, refused };
}

const arrive = (repo: Parameters<typeof resolveIpoRow>[0], companyName: string, over: Partial<IpoIdentity> = {}) =>
  resolveIpoRow(repo, {
    companyName,
    normalizedName: normalizeCompanyNameForMatching(companyName),
    slug: generateIPOSlug(companyName),
    ...current,
    segment: 'SME',
    offeringType: 'IPO',
    sourceKeys: [{ source: 'NSE', keyType: 'NSE_ISSUE', keyValue: 'T118' }],
    ...over,
  }).then((row) => row?.id ?? 'create', () => 'held');

const NAME = 'Kwality Pharma Limited';

describe('with the join switch on', () => {
  let flag: string | undefined;
  beforeEach(() => { flag = process.env.ENABLE_EARLY_PAGE_JOIN; process.env.ENABLE_EARLY_PAGE_JOIN = 'true'; });
  afterEach(() => { if (flag === undefined) delete process.env.ENABLE_EARLY_PAGE_JOIN; else process.env.ENABLE_EARLY_PAGE_JOIN = flag; });

  describe('a one-day record: its date still sets the 180-day limit', () => {
    const oneDay = { openDate: '2026-12-28', closeDate: '2026-12-28' };
    const farPage = (status: string, over: Partial<Page> = {}) => page('old', NAME, { ...yearsAgo, status, symbol: 'KWAL', ...over });

    it('symbol on a withdrawn page of the same name opened years ago: its own page, no join', async () => {
      const { repo, held, refused } = repository([farPage('WITHDRAWN')]);
      expect(await arrive(repo, NAME, { ...oneDay, symbol: 'KWAL' })).toBe('create');
      expect(held).toHaveLength(0);
      expect(refused).toHaveLength(1);
    });

    it('symbol on a listed page with another band: its own page, no hold', async () => {
      const { repo, held } = repository([farPage('LISTED')]);
      expect(await arrive(repo, NAME, { ...oneDay, symbol: 'KWAL' })).toBe('create');
      expect(held).toHaveLength(0);
    });

    it('a mainboard record is limited the same way', async () => {
      const { repo } = repository([farPage('LISTED', { segment: 'MAINBOARD' })]);
      expect(await arrive(repo, NAME, { ...oneDay, segment: 'MAINBOARD', symbol: 'KWAL' })).toBe('create');
    });

    it('a symbol page with no open date is measured by the date it has', async () => {
      const { repo } = repository([farPage('LISTED', { openDate: null })]);
      expect(await arrive(repo, NAME, { ...oneDay, symbol: 'KWAL' })).toBe('create');
    });

    // 2026-12-28 minus 179 and 181 days.
    it.each([['2026-07-02', 'old'], ['2026-06-30', 'create']])('page opened %s: %s', async (openDate, expected) => {
      const { repo } = repository([page('old', NAME, { openDate, closeDate: openDate, symbol: 'KWAL', nseKey: true })]);
      expect(await arrive(repo, NAME, { ...oneDay, symbol: 'KWAL' })).toBe(expected);
    });

    it('with the switch off the symbol page is taken as before', async () => {
      process.env.ENABLE_EARLY_PAGE_JOIN = 'false';
      const { repo } = repository([farPage('LISTED')]);
      expect(await arrive(repo, NAME, { ...oneDay, symbol: 'KWAL' })).toBe('old');
    });
  });

  describe('an equal ISIN on a page listed years ago', () => {
    const old = page('old', 'Old Holdings Limited', { ...yearsAgo, status: 'LISTED', isin: ISIN });
    const oldSameName = page('old', NAME, { ...yearsAgo, status: 'LISTED', isin: ISIN });

    it.each([
      ['its own page keyed by the exchange', old, page('own', NAME, { nseKey: true }), true],
      ['its own early page', old, page('own', NAME), true],
      ['its own page only the fixed name rule finds', old, page('own', NAME), false],
      ['an old page of the same name', oldSameName, page('own', NAME, { nseKey: true }), true],
    ])('leaves the record on %s', async (_label, other, own, nameFinders) => {
      expect(await arrive(repository([other, own], nameFinders).repo, NAME, { isin: ISIN })).toBe('own');
    });

    it('does not take an FPO record from its own page to an IPO page', async () => {
      const ipoPage = page('old', 'Old Holdings Limited', { openDate: '2026-11-02', status: 'LISTED', isin: ISIN });
      const own = page('own', NAME, { offeringType: 'FPO', nseKey: true });
      expect(await arrive(repository([ipoPage, own]).repo, NAME, { isin: ISIN, offeringType: 'FPO' })).toBe('own');
    });

    it('holds the record when two pages could be its own', async () => {
      const { repo, held } = repository([old, page('a', NAME), page('b', NAME)]);
      expect(await arrive(repo, NAME, { isin: ISIN })).toBe('held');
      expect(held).toHaveLength(1);
    });

    it('leaves a one-day-window record on its own page too', async () => {
      const oneDay = { isin: ISIN, closeDate: current.openDate };
      expect(await arrive(repository([old, page('own', NAME, { nseKey: true })]).repo, NAME, oneDay)).toBe('own');
    });

    it('still joins that page when the record has no page of its own', async () => {
      expect(await arrive(repository([old]).repo, NAME, { isin: ISIN })).toBe('old');
    });
  });

  // Requirement 1.18: the rule reads no page status for the symbol - an upcoming or open holder is no more trusted.
  describe('a symbol held by another page, whatever its status', () => {
    const STATUSES = ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED', 'POSTPONED', 'WITHDRAWN'];
    const otherTerms = { openDate: '2026-11-02', closeDate: '2026-11-04', priceRangeMin: 40, priceRangeMax: 42 };
    const OWN = [
      ['same name', 'Kamal Polyplast', 'Kamal Polyplast Limited'],
      ['short name', 'Sona Metals', 'Sona Metals Industries Limited'],
      ['one spelling slip', 'Vertex Securities Holdings', 'Vertex Securitees Holdings Limited'],
      ['none', null, 'Kamal Polyplast Limited'],
    ] as const;
    const table = STATUSES.flatMap((status) => OWN.flatMap(([kind, ownName, recordName]) =>
      (['NSE', 'BSE'] as const).map((source) => [status, kind, source, ownName, recordName] as const)));

    it.each(table)('other page %s, own page %s, %s record', async (status, _kind, source, ownName, recordName) => {
      const other = page('other', 'Zeta Widgets', { status, symbol: 'KWAL', ...otherTerms });
      const record = { symbol: 'KWAL', sourceKeys: [{ source, keyType: 'NSE_ISSUE', keyValue: 'T118' }] } as Partial<IpoIdentity>;
      for (const nameFinders of [true, false]) {
        const pages = ownName ? [other, page('own', ownName)] : [other];
        expect(await arrive(repository(pages, nameFinders).repo, recordName, record)).toBe(ownName ? 'own' : 'create');
      }
    });

    it.each(STATUSES)('takes its own page of the very same name over a short-name page that holds the symbol (%s)', async (status) => {
      const holder = page('holder', 'Sona Metals', { status, symbol: 'KWAL' });
      const own = page('own', 'Sona Metals Industries');
      expect(await arrive(repository([holder, own], false).repo, 'Sona Metals Industries Limited', { symbol: 'KWAL' })).toBe('own');
    });

    it.each(STATUSES)('keeps the symbol page the rule joins when no page has the very same name (%s)', async (status) => {
      const holder = page('holder', 'Sona Metals', { status, symbol: 'KWAL' });
      const another = page('another', 'Sona Metals Industries India Holdings');
      expect(await arrive(repository([holder, another], false).repo, 'Sona Metals Industries Limited', { symbol: 'KWAL' })).toBe('holder');
    });

    it.each(STATUSES)('still joins the page of the same company that carries the symbol (%s)', async (status) => {
      const keyed = page('keyed', NAME, { status, symbol: 'KWAL', nseKey: true });
      expect(await arrive(repository([keyed]).repo, NAME, { symbol: 'KWAL' })).toBe('keyed');
    });

    it.each(STATUSES)('leaves the switch-off join as it was (%s)', async (status) => {
      process.env.ENABLE_EARLY_PAGE_JOIN = 'false';
      const other = page('other', 'Zeta Widgets', { status, symbol: 'KWAL', ...otherTerms });
      expect(await arrive(repository([other], false).repo, NAME, { symbol: 'KWAL' })).toBe('other');
    });
  });

  describe("a symbol held by another company's closed or listed page", () => {
    it.each(['CLOSED', 'LISTED'])('does not take the record from its own page (%s)', async (status) => {
      const other = page('other', 'Old Holdings Limited', { status, symbol: 'KWAL', openDate: '2026-11-02' });
      for (const [own, nameFinders] of [[page('own', NAME), true], [page('own', NAME), false], [page('own', NAME, { nseKey: true }), true]] as const) {
        expect(await arrive(repository([other, own], nameFinders).repo, NAME, { symbol: 'KWAL' })).toBe('own');
      }
    });

    // The own page is whatever rule 1.18 would join, not only the same name.
    it.each([
      ['a short name', 'Sona Metals', 'Sona Metals Industries Limited'],
      ['the longer name on the page', 'Sona Metals Industries', 'Sona Metals Limited'],
      ['one spelling slip', 'Vertex Securities Holdings', 'Vertex Securitees Holdings Limited'],
    ])('does not take the record from its own page found by %s', async (_label, ownName, recordName) => {
      for (const status of ['CLOSED', 'LISTED']) {
        const other = page('other', 'Zeta Widgets', { status, symbol: 'KWAL' });
        for (const nseKey of [false, true]) {
          expect(await arrive(repository([other, page('own', ownName, { nseKey })], false).repo, recordName, { symbol: 'KWAL' })).toBe('own');
        }
      }
    });

    it.each(['CLOSED', 'LISTED'])('gives a record with no page of its own a new one, never that page (%s)', async (status) => {
      const other = page('other', 'Zeta Widgets', { status, symbol: 'KWAL' });
      expect(await arrive(repository([other], false).repo, NAME, { symbol: 'KWAL' })).toBe('create');
      // A name step may not put it back there either.
      const fuzzy = repository([other], false).repo as unknown as Record<string, unknown>;
      fuzzy.findByFuzzyName = async () => ({ ...other, slug: 'zeta-widgets', cin: null });
      expect(await arrive(fuzzy as never, NAME, { symbol: 'KWAL' })).toBe('create');
    });

    it('holds the record where rule 1.18 cannot tell the page and the record apart yet', async () => {
      const other = page('other', 'Sona Metals', { status: 'LISTED', symbol: 'KWAL' });
      const { repo, held } = repository([other], false);
      expect(await arrive(repo, 'Sona Metals Industries Limited', { symbol: 'KWAL', priceRangeMin: null, priceRangeMax: null })).toBe('held');
      expect(held).toHaveLength(1);
    });

    // Rule 1.18 is not asked about a rights record; requirement 3.9 keeps it off both IPO pages.
    it('gives a record of another offering type (rights) its own record, never an IPO page', async () => {
      const other = page('other', 'Zeta Widgets', { status: 'LISTED', symbol: 'KWAL' });
      const own = page('own', NAME);
      expect(await arrive(repository([other, own], false).repo, NAME, { symbol: 'KWAL', offeringType: 'RIGHTS' })).toBe('create');
    });

    it('still joins the page of the same company that carries the symbol', async () => {
      const keyed = page('keyed', NAME, { status: 'LISTED', symbol: 'KWAL', nseKey: true });
      expect(await arrive(repository([keyed]).repo, NAME, { symbol: 'KWAL' })).toBe('keyed');
    });
  });

  // Requirement 1.18: "The board must match where the exchange states it."
  describe("a symbol on the same company's page, by board", () => {
    const stored = () => page('old', NAME, { segment: 'MAINBOARD', symbol: 'KWALITY', nseKey: true });
    const send = (over: Partial<IpoIdentity>) => {
      const world = repository([stored()]);
      return arrive(world.repo, NAME, { symbol: 'KWALITY', ...over }).then((got) => ({ got, ...world }));
    };

    it.each([['the same board', 'MAINBOARD'], ['no board', null]] as const)('joins when the exchange states %s', async (_l, segment) => {
      const { got, refused } = await send({ segment });
      expect(got).toBe('old');
      expect(refused).toHaveLength(0);
    });

    it('does not join when the exchange states another board, and records the refusal for the page', async () => {
      const { got, refused } = await send({ segment: 'SME' });
      expect(got).toBe('create');
      expect(refused).toMatchObject([[{ id: 'old' }, { companyName: NAME }, expect.stringContaining('SME')]]);
    });

    it('records nothing when the record stays on its own page', async () => {
      const world = repository([page('old', 'Old Holdings Limited', { symbol: 'KWALITY', nseKey: true }), page('own', NAME)]);
      expect(await arrive(world.repo, NAME, { symbol: 'KWALITY' })).toBe('own');
      expect(world.refused).toHaveLength(0);
    });
  });

  describe('an admin create (OD-111)', () => {
    const listed = page('listed', NAME, { status: 'LISTED' });
    const create = (over: Partial<IpoIdentity>) =>
      arrive(repository([listed], false).repo, NAME, {
        openDate: undefined, closeDate: undefined, priceRangeMin: undefined, priceRangeMax: undefined,
        sourceKeys: [], holdOrigin: 'admin-create', ...over,
      });

    it.each([['CIN', { cin: 'U24100MH2001PLC131111' }], ['symbol', { symbol: 'KWAL' }]])('with only a %s is not held', async (_label, over) => {
      expect(await create(over)).toBe('create');
      process.env.ENABLE_EARLY_PAGE_JOIN = 'false';
      expect(await create(over)).toBe('create');
    });
  });
});

describe('a page-status token is not part of a name (OD-68)', () => {
  it.each([
    ['Rays of Belief Limited- For Profit Social Enterprise', 'Rays of Belief Ltd. O'],
    ['G.V.Electricals Ltd.', 'G.V. Electricals Ltd. O'],
  ])('%s is the same name as %s', (stored, incoming) => {
    expect(companyNameRelation(stored, incoming)).toBe('SAME');
  });

  it('keeps a last letter that does not follow Ltd/Limited', () => {
    expect(companyNameRelation('Om Metallogic', 'Om Metallogic P')).not.toBe('SAME');
  });
});
