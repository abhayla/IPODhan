import { afterEach, describe, expect, it } from 'vitest';
import { resolveIpoRow } from '../../repositories/ipo-identity';
import { normalizeCompanyNameForMatching } from '../../utils/company-name-normalizer';
import { generateIPOSlug } from '../../utils/slug';
import { DEFAULT_IDENTITY_RULES as R } from './rules';

// W1-20: with no server line the join runs on the test site only; an explicit value wins on both.

const ORIGINAL = { ...process.env };
/** vi.stubEnv writes the text "undefined" for an unset value, so unset is a delete here. */
const setEnv = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };

const NAME = 'Shriram Food Industry';
const past = { id: 'past', companyName: NAME, slug: generateIPOSlug(NAME), status: 'LISTED', segment: 'SME', offeringType: 'IPO',
  openDate: '2026-12-01', closeDate: '2026-12-03', priceRangeMin: 100, priceRangeMax: 105, isin: null, symbol: null, cin: null };

const nothing = async () => null;
const none = async () => [];
const repository = () => ({
  findByCin: none, findByIsin: nothing, findBySymbol: nothing, findByIdUncached: nothing,
  findByNormalizedName: nothing, findByNormalizedNamePrefix: none, findBySlug: nothing, findByFuzzyName: nothing, findLiveByOpenDate: none,
  loadEarlyJoinInput: async () => ({
    rules: R,
    rows: [{ id: past.id, slug: past.slug, name: NAME, segment: 'SME', status: 'LISTED', cin: null, isin: null,
      openDate: past.openDate, closeDate: past.closeDate, priceMin: 100, priceMax: 105, early: false, unkeyed: false }],
  }),
  recordEarlyJoinHold: async () => {},
  closeEarlyJoinHolds: async () => {},
}) as unknown as Parameters<typeof resolveIpoRow>[0];

/** A one-letter slip with one other date: held when the join runs, its own page when it does not. */
const arrive = () =>
  resolveIpoRow(repository(), {
    companyName: 'Shriran Food Industry',
    normalizedName: normalizeCompanyNameForMatching('Shriran Food Industry'),
    slug: generateIPOSlug('Shriran Food Industry'),
    openDate: '2026-12-02', closeDate: '2026-12-03', priceRangeMin: 100, priceRangeMax: 105, segment: 'SME', offeringType: 'IPO',
    sourceKeys: [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '118' }],
  }).then((row) => (row ? row.id : 'own page'), () => 'held');

describe('early-page join default by site', () => {
  afterEach(() => { process.env = { ...ORIGINAL }; });

  it.each([
    ['staging', undefined, 'held'],
    ['prod', undefined, 'own page'],
    [undefined, undefined, 'own page'],
    ['qa', undefined, 'own page'],
    ['prod', 'true', 'held'],
    ['staging', 'true', 'held'],
    ['staging', 'false', 'own page'],
    ['prod', 'false', 'own page'],
  ])('site %s, server value %s: %s', async (slot, value, expected) => {
    setEnv('DEPLOY_SLOT', slot);
    setEnv('ENABLE_EARLY_PAGE_JOIN', value);
    expect(await arrive()).toBe(expected);
  });
});
