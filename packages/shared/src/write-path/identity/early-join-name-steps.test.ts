import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveIpoRow } from '../../repositories/ipo-identity';
import { normalizeCompanyNameForMatching } from '../../utils/company-name-normalizer';
import { generateIPOSlug } from '../../utils/slug';
import { DEFAULT_IDENTITY_RULES as R } from './rules';

// Requirement 1.18: with the switch on, no resolver step may join an early page by name on its own.

/** Every step of the resolver that looks a row up by name, and the shape its finder returns. */
const NAME_FINDERS = {
  findByNormalizedName: 'one',
  findByNormalizedNamePrefix: 'list',
  findBySlug: 'one',
  findByFuzzyName: 'one',
  findLiveByOpenDate: 'list',
} as const;
/** Finders that go by an identifier, not a name. */
const KEY_FINDERS = ['findByCin', 'findByIsin', 'findAllByIsin', 'findBySymbol', 'findAllBySymbol', 'findByIdUncached', 'findDisputedKeysOnRow'];

const dates = { openDate: '2026-12-28', closeDate: '2026-12-30' };
const pairs: Array<[string, string, number | null]> = [
  ['Kwality Pharma (Delhi)', 'Kwality Pharma (Agra) Limited', 130],
  ['Kwality Pharma (Delhi)', 'Kwality Pharma (Agra) Limited', null],
  ['Kwality Pharma (Unit Two)', 'Kwality Pharma (Unit Five) Limited', 130],
  ['Kwality Pharma', 'Kwality Pharma (Exports) Limited', 130],
  ['Kwality Pharma (Exports)', 'Kwality Pharma Limited', 130],
];

function repositoryOffering(step: keyof typeof NAME_FINDERS, pageName: string) {
  const page = {
    id: 'page-1', slug: generateIPOSlug(pageName), companyName: pageName, segment: 'SME', offeringType: 'IPO', status: 'UPCOMING',
    ...dates, priceRangeMin: 100, priceRangeMax: 105, cin: null, isin: null, symbol: null,
  };
  const repo: Record<string, unknown> = {
    findByCin: async () => [],
    findByIsin: async () => null,
    findBySymbol: async () => null,
    findByIdUncached: async () => page,
    loadEarlyJoinInput: async () => ({
      rows: [{ id: page.id, slug: page.slug, name: pageName, segment: 'SME', status: 'UPCOMING', cin: null, ...dates, priceMin: 100, priceMax: 105, early: true, unkeyed: true }],
      rules: R,
    }),
    recordEarlyJoinHold: async () => {},
    closeEarlyJoinHolds: async () => {},
  };
  for (const [name, shape] of Object.entries(NAME_FINDERS)) {
    repo[name] = async () => (name !== step ? (shape === 'list' ? [] : null) : shape === 'list' ? [page] : page);
  }
  return repo as unknown as Parameters<typeof resolveIpoRow>[0];
}

const arrive = (repo: Parameters<typeof resolveIpoRow>[0], companyName: string, max: number | null) =>
  resolveIpoRow(repo, {
    companyName,
    normalizedName: normalizeCompanyNameForMatching(companyName),
    slug: generateIPOSlug(companyName),
    ...dates,
    priceRangeMin: 100,
    priceRangeMax: max,
    segment: 'SME',
    offeringType: 'IPO',
    sourceKeys: [{ source: 'NSE', keyType: 'NSE_ISSUE', keyValue: 'T118' }],
  }).then((row) => (row ? 'joined' : 'not joined'), () => 'held');

describe('no name step joins an early page on its own', () => {
  let flag: string | undefined;
  beforeEach(() => { flag = process.env.ENABLE_EARLY_PAGE_JOIN; process.env.ENABLE_EARLY_PAGE_JOIN = 'true'; });
  afterEach(() => { if (flag === undefined) delete process.env.ENABLE_EARLY_PAGE_JOIN; else process.env.ENABLE_EARLY_PAGE_JOIN = flag; });

  it.each(Object.keys(NAME_FINDERS) as Array<keyof typeof NAME_FINDERS>)('%s', async (step) => {
    for (const [page, record, max] of pairs) {
      expect([page, record, max, await arrive(repositoryOffering(step, page), record, max)]).not.toContain('joined');
    }
  });

  it('knows every finder the resolver names, so a new name step has to be walked above', () => {
    const source = readFileSync(new URL('../../repositories/ipo-identity.ts', import.meta.url), 'utf8');
    // Every finder named in the file, however it is called: a cast, a destructure or a string lookup included.
    const named = new Set(source.match(/\bfind[A-Z]\w*/g) ?? []);
    expect([...named].filter((f) => !KEY_FINDERS.includes(f)).sort()).toEqual(Object.keys(NAME_FINDERS).sort());
  });
});
