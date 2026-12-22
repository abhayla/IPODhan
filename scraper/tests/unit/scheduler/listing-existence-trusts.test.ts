/**
 * Row E-witness-smreit: "not found" needs an identifier to look up and a list that carries the issue kind.
 * Rows are the staging reading of 22 Dec 2026 (run 51189390501); NSE trust rows are REITS_L.csv / INVITS_L.csv
 * as served by nsearchives.nseindia.com on 23 Dec 2026 (3 REITs listed there, so absence proves nothing).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ rows: [] as any[], bseExtra: [] as any[] }));

vi.mock('@ipodhan/shared/db', () => ({ db: { execute: async () => ({ rows: state.rows }) } }));
vi.mock('@ipodhan/shared', () => ({ FieldSourcesRepository: class {}, getRedisClient: () => null }));
vi.mock('../../../src/utils/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../../../src/scrapers/nse-equity-master.js', async (orig) => {
  const real = await orig<typeof import('../../../src/scrapers/nse-equity-master.js')>();
  const board = (b: 'MAIN' | 'SME') => Array.from({ length: 60 }, (_, i) => ({ symbol: `${b}${i}`, name: `${b} Filler ${i} Limited`, listingIso: '2001-01-01', isin: '', board: b }));
  return { ...real, fetchNseEquityMasters: async () => ({ rows: [...board('MAIN'), ...board('SME')] }) };
});
vi.mock('../../../src/scrapers/bse-scrip-master.js', () => ({
  fetchBseScripMaster: async () => ({ rows: Array.from({ length: 1100 }, (_, i) => ({ scripCode: `9${i}`, name: `Filler ${i} Ltd`, isin: '', group: 'X', status: 'Active' })).concat(state.bseExtra) }),
}));

import { runListingExistenceJob } from '../../../src/scheduler/jobs/listing-existence-job.js';

const REITS_CSV = 'SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE\nEMBASSY,Embassy Office Parks REIT,RR,1-Apr-19,300,400,INE041025011,300\n,,,,,,,\n"Note: the Market lot is updated as on the date of listing,,,,,,,\n';
const INVITS_CSV = 'SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE\nPGINVIT,POWERGRID Infrastructure Investment Trust,IV,14-May-21,100,1,INE0GGX23010,100\n';

const row = (over: Record<string, unknown>) => ({
  id: String(over.slug), symbol: null, isin: null, bse_scrip_code: null, segment: 'MAINBOARD', offering_type: 'IPO',
  open_date: '2026-04-10', close_date: '2026-04-16', listing_date: '2026-04-24', listing_date_source: 'CHITTORGARH', ...over,
});
const celestia = row({ slug: 'propshare-celestia', company_name: 'Property Share Investment Trust-Propshare Celestia' });
const priyanka = row({ slug: 'sri-priyanka-geo-commex', company_name: 'Sri Priyanka Geo Commex', symbol: 'SPGCL', segment: 'SME', open_date: '2026-06-22', close_date: '2026-06-29' });
const old = [{ source: 'NSE', value: null, outcome: 'NOT_LISTED', at: '2026-12-22T00:00:00Z' }, { source: 'BSE', value: null, outcome: 'NOT_LISTED', at: '2026-12-22T00:00:00Z' }];

async function run(rows: any[]) {
  state.rows = rows;
  const stored: Record<string, unknown> = {};
  const fieldSources = {
    updateWitnessesOnly: async ({ ipoId, merge }: any) => {
      const next = merge(old, null);
      if (next) stored[ipoId] = next.witnesses;
      return { updated: next !== null };
    },
  };
  const result = await runListingExistenceJob({ fieldSources: fieldSources as never, now: new Date('2026-12-23T00:00:00Z') });
  return { result, stored };
}

beforeEach(() => {
  state.bseExtra = [];
  vi.stubGlobal('fetch', async (url: string) => new Response(String(url).includes('REITS_L') ? REITS_CSV : INVITS_CSV));
});

describe('runListingExistenceJob: issue kinds and missing identifiers', () => {
  it('a row with no symbol, ISIN or scrip code is undetermined, and its old NOT_LISTED answers are removed', async () => {
    const sobo = row({ slug: 'sobo-films', company_name: 'Sobo Films Holdings Ltd.', segment: 'SME' });
    const { result, stored } = await run([sobo]);
    expect(result.tally).toEqual({ UNDETERMINED_NO_IDENTIFIER: 1 });
    expect(stored['sobo-films']).toEqual([]);
  });

  it('a symbol that neither exchange lists stays not found (Sri Priyanka)', async () => {
    const { result } = await run([priyanka]);
    expect(result.tally).toEqual({ NOT_FOUND_ON_NSE_OR_BSE: 1 });
  });

  it('trust units are never "not found", even with an identifier: the trust lists are incomplete', async () => {
    const nexus = row({ slug: 'nexus', company_name: 'Nexus Select Trust', symbol: 'NXST', offering_type: 'REITS' });
    const smReit = { ...celestia, bse_scrip_code: '544752' };
    const { result, stored } = await run([nexus, smReit, celestia]);
    expect(result.tally.NOT_FOUND_ON_NSE_OR_BSE).toBeUndefined();
    expect(result.tally).toEqual({ UNDETERMINED_LISTS_DO_NOT_COVER_TRUSTS: 2, UNDETERMINED_NO_IDENTIFIER: 1 });
    expect(stored['propshare-celestia']).toEqual([]);
  });

  it('REIT and InvIT units are found on the NSE trust lists', async () => {
    const embassy = row({ slug: 'embassy', company_name: 'Embassy Office Parks REIT', symbol: 'EMBASSY', offering_type: 'REITS', open_date: '2019-03-18', close_date: '2019-03-20' });
    const pg = row({ slug: 'pginvit', company_name: 'PowerGrid Infrastructure Investment Trust', symbol: 'PGINVIT', offering_type: 'INVITS', open_date: '2021-04-29', close_date: '2021-05-03' });
    const { result } = await run([embassy, pg]);
    expect(result.tally).toEqual({ FOUND_ON_EXCHANGE: 2 });
  });
});

describe('runListingExistenceJob: review warnings on PR 2051', () => {
  it('a placeholder such as ISIN "NA" or symbol "-" is not an identifier', async () => {
    const { result } = await run([row({ slug: 'na', company_name: 'Sobo Films Holdings Ltd.', isin: 'NA', symbol: '-', bse_scrip_code: '0', segment: 'SME' })]);
    expect(result.tally).toEqual({ UNDETERMINED_NO_IDENTIFIER: 1 });
  });

  it('a BSE name differing only by a plural on the same board is found (Sobo Films, BSE 545064 MT)', async () => {
    state.bseExtra = [{ scripCode: '545064', name: 'SOBO Films Holding Ltd', isin: 'INE1NXX01015', group: 'MT', status: 'Active' }];
    const { result } = await run([row({ slug: 'sobo', company_name: 'Sobo Films Holdings Ltd.', symbol: 'SOBO', segment: 'SME' })]);
    expect(result.tally).toEqual({ FOUND_ON_EXCHANGE: 1 });
  });

  it('a trust stored as an IPO, with no "REIT" or "Investment Trust" in its name, is still never "not found"', async () => {
    const { result } = await run([row({ slug: 'nexus', company_name: 'Nexus Select Trust', symbol: 'NXST' })]);
    expect(result.tally).toEqual({ UNDETERMINED_LISTS_DO_NOT_COVER_TRUSTS: 1 });
  });
});
