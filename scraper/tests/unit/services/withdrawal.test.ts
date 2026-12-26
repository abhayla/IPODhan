import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { readChittorgarhWithdrawn } from '../../../src/scrapers/chittorgarh-detail-offer';
import { runWithdrawalJob, type WithdrawalCandidate, type WithdrawalJobDeps } from '../../../src/scheduler/jobs/withdrawal-job';
import { AUTO_WITHDRAWAL_METHOD } from '../../../src/services/withdrawal-decision';

const page = (name: string) => readFileSync(resolve(__dirname, `../../fixtures/chittorgarh/chittorgarh-${name}-2026-12-26.html`), 'utf8');

describe('readChittorgarhWithdrawn (real pages, 26 Dec 2026)', () => {
  it('reads the two withdrawn issues', () => {
    expect(readChittorgarhWithdrawn(page('twinkle-papers-withdrawn'))).toBe(true);
    expect(readChittorgarhWithdrawn(page('sri-priyanka-withdrawn'))).toBe(true);
  });
  it('reads a live issue as not withdrawn, and an unreadable or disagreeing page as unknown', () => {
    expect(readChittorgarhWithdrawn(page('conceptia-technologies-not-withdrawn'))).toBe(false);
    expect(readChittorgarhWithdrawn('<html></html>')).toBeNull();
    expect(readChittorgarhWithdrawn('"issue_withdraw":1 "flags":{"withdrawn":false')).toBeNull();
  });
});

const row = (over: Partial<WithdrawalCandidate> = {}): WithdrawalCandidate => ({
  id: 't', slug: 'twinkle-papers-ltd', company_name: 'Twinkle Papers', symbol: 'TWINKLE', isin: null, bse_scrip_code: null,
  segment: 'SME', offering_type: 'IPO', status: 'LISTED', open_date: '2026-06-26', close_date: '2026-07-03',
  listing_date: '2026-07-06', listing_date_source: 'CHITTORGARH', listing_price: null, witnesses: null,
  verifier_url: 'https://www.chittorgarh.com/ipo/twinkle-papers-ipo/2438/', status_method: null, ...over,
});
const nse = (extra: { symbol: string; name: string }[] = []) =>
  [...Array.from({ length: 60 }, (_, i) => ({ symbol: `M${i}`, name: `Main ${i} Ltd`, board: 'MAIN' })),
    ...Array.from({ length: 60 }, (_, i) => ({ symbol: `S${i}`, name: `Sme ${i} Ltd`, board: 'SME' })),
    ...extra.map((e) => ({ ...e, board: 'SME' }))].map((r) => ({ isin: '', listingIso: '', ...r })) as never;
const bse = () => Array.from({ length: 1200 }, (_, i) => ({ scripCode: String(500000 + i), isin: '', name: `Bse ${i} Ltd` })) as never;

async function run(c: WithdrawalCandidate, over: Partial<WithdrawalJobDeps> = {}) {
  const writes: Array<{ status: string; lineage: Record<string, unknown> }> = [];
  const result = await runWithdrawalJob({
    loadCandidates: async () => [c],
    fetchNse: async () => nse(),
    fetchBse: async () => bse(),
    fetchHtml: async () => page('twinkle-papers-withdrawn'),
    pageIsOwn: async () => true,
    pageUrlByName: async () => null,
    writeStatus: async (_c, status, lineage) => { writes.push({ status, lineage }); return true; },
    today: '2026-12-26',
    ...over,
  });
  return { result, writes };
}

describe('OD-388 the daily withdrawal read', () => {
  it('sets WITHDRAWN when all four facts hold, and records each one', async () => {
    const { writes, result } = await run(row());
    expect(result.withdrawn).toEqual(['twinkle-papers-ltd']);
    expect(writes).toEqual([{ status: 'WITHDRAWN', lineage: expect.objectContaining({ method: AUTO_WITHDRAWAL_METHOD, pageWithdrawn: true, listingDate: '2026-07-06', verdict: 'NOT_FOUND_ON_NSE_OR_BSE', nseRows: 120, bseRows: 1200 }) }]);
  });
  it.each<[string, Partial<WithdrawalCandidate>, Partial<WithdrawalJobDeps>]>([
    ['the page does not say withdrawn', {}, { fetchHtml: async () => page('conceptia-technologies-not-withdrawn') }],
    ['the listing date has not passed', { listing_date: '2026-12-26' }, {}],
    ['NSE is empty', {}, { fetchNse: async () => [] }],
    ['the BSE list is short', {}, { fetchBse: async () => (bse() as unknown as unknown[]).slice(0, 10) as never }],
    ['the BSE read fails', {}, { fetchBse: async () => { throw new Error('down'); } }],
    ['an exchange list holds the issue', {}, { fetchNse: async () => nse([{ symbol: 'TWINKLE', name: 'Twinkle Papers Ltd' }]) }],
    ['a listing price exists', { listing_price: 69 }, {}],
    ['the page is another company\'s', {}, { pageIsOwn: async () => false }],
  ])('writes nothing when %s', async (_why, c, deps) => {
    expect((await run(row(c), deps)).writes).toEqual([]);
  });
  // Global Ocean Logistics India is really listed (BSE 544665) but its row holds no ISIN, scrip code or symbol.
  const globalOcean = row({ slug: 'global-ocean-logistics-india', company_name: 'Global Ocean Logistics India', symbol: null });
  const onBse = async () => [...(bse() as unknown as object[]), { scripCode: '544665', isin: '', name: 'Global Ocean Logistics India Ltd' }] as never;
  it('leaves a listed issue with no identifier alone when the BSE list holds its name, even under a withdrawn flag', async () => {
    expect((await run(globalOcean, { fetchBse: onBse })).writes).toEqual([]);
  });
  it('leaves that issue alone when its page does not say withdrawn and no list matches the name', async () => {
    expect((await run(globalOcean, { fetchHtml: async () => page('conceptia-technologies-not-withdrawn') })).writes).toEqual([]);
  });
  it('lifts its own withdrawal when an exchange record appears', async () => {
    const found = { fetchNse: async () => nse([{ symbol: 'TWINKLE', name: 'Twinkle Papers Ltd' }]) };
    const { writes } = await run(row({ status: 'WITHDRAWN', status_method: AUTO_WITHDRAWAL_METHOD }), found);
    expect(writes.map((w) => w.status)).toEqual(['CLOSED']);
  });
  it('never lifts a withdrawn status an admin or an official notice set', async () => {
    const found = { fetchNse: async () => nse([{ symbol: 'TWINKLE', name: 'Twinkle Papers Ltd' }]) };
    expect((await run(row({ status: 'WITHDRAWN', status_method: null }), found)).writes).toEqual([]);
  });
});
