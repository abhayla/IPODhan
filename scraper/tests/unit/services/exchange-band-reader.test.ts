import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readExchangeBand, type ExchangeBandReaderDeps, type ExchangeBandRow } from '../../../src/services/exchange-band-reader.js';

/** OD-218: the owning exchange's own band statement, read through the existing identity-proving parsers. */
const here = path.dirname(fileURLToPath(import.meta.url));
const runwalPayload = JSON.parse(fs.readFileSync(path.join(here, '../../fixtures/nse/ipo-detail-RUNWALENTR.live-2026-10-03.json'), 'utf8'));
const row: ExchangeBandRow = { id: 'ipo-1', companyName: 'Runwal Enterprises Limited', openDate: '2026-09-25', closeDate: '2026-09-29', bseIpoNo: null, issueType: 'BOOK_BUILDING' };
const deps = (over: Partial<ExchangeBandReaderDeps> = {}): ExchangeBandReaderDeps => ({
  nseIssueKeys: async () => ['RUNWALENTR|EQ'], fetchNseDetail: async () => runwalPayload, fetchBseDetail: async () => null, ...over,
});

describe('readExchangeBand', () => {
  it("NSE's real reply for Runwal states 290 to 305 (302 is only a demand-graph point)", async () => {
    expect(await readExchangeBand(deps(), row, 'NSE')).toEqual({ status: 'read', exchange: 'NSE', min: 290, max: 305 });
  });
  it('no key, two keys, a failed fetch, an empty reply and another company are all unavailable, never a value', async () => {
    for (const d of [
      deps({ nseIssueKeys: async () => [] }),
      deps({ nseIssueKeys: async () => ['A|EQ', 'B|EQ'] }),
      deps({ fetchNseDetail: async () => { throw new Error('HTTP 403'); } }),
      deps({ fetchNseDetail: async () => ({}) }),
    ]) expect((await readExchangeBand(d, row, 'NSE')).status).toBe('unavailable');
    expect((await readExchangeBand(deps(), { ...row, companyName: 'Some Other Limited' }, 'NSE')).status).toBe('unavailable');
  });
  it('E-band-xchg-3: the answers that make no request carry noKey, so the pass spends no read and counts no failure on them', async () => {
    for (const d of [
      deps({ nseIssueKeys: async () => [] }),
      deps({ nseIssueKeys: async () => ['A|EQ', 'B|EQ'] }),
      deps({ nseIssueKeys: async () => ['RUNWALENTR|MAIN'] }),
      deps({ nseIssueKeys: async () => ['MALFORMED'] }),
    ]) expect(await readExchangeBand(d, row, 'NSE')).toMatchObject({ status: 'unavailable', noKey: true });
    // OD-214: a mainboard key stored as SYM|EQUITY is a real issue and is asked (with the canonical series EQ)
    const asked: string[] = [];
    const equity = deps({ nseIssueKeys: async () => ['RUNWALENTR|EQUITY'], fetchNseDetail: async (sym: string, series: string) => { asked.push(`${sym}|${series}`); return runwalPayload; } });
    expect(await readExchangeBand(equity, row, 'NSE')).toMatchObject({ status: 'read', exchange: 'NSE', max: 305 });
    expect(asked).toEqual(['RUNWALENTR|EQ']);
    // a request that fails or answers nothing is a real failed read: no noKey
    expect(await readExchangeBand(deps({ fetchNseDetail: async () => ({}) }), row, 'NSE')).not.toHaveProperty('noKey');
  });
  it('BSE: needs the issue number and a matching scrip name; reads the printed band', async () => {
    const bse = (over = {}) => deps({ fetchBseDetail: async () => ({ ScripName: 'Runwal Enterprises Limited', Price_Band: '290.00-305.00', ...over }) as never });
    expect((await readExchangeBand(bse(), row, 'BSE')).status).toBe('unavailable');
    expect(await readExchangeBand(bse(), { ...row, bseIpoNo: 1234 }, 'BSE')).toEqual({ status: 'read', exchange: 'BSE', min: 290, max: 305 });
    expect(await readExchangeBand(bse({ Price_Band: '305.00-290.00' }), { ...row, bseIpoNo: 1234 }, 'BSE'))
      .toMatchObject({ status: 'unavailable', cause: 'BSE price band 305.00-290.00 BAND_MAX_BELOW_MIN: band max 290 is below min 305', answered: true });
    // a timeout, an error page or an empty answer is not an answer: it still counts towards the 3-failure stop
    for (const fetchBseDetail of [async () => null, async () => { throw new Error('timeout'); }, async () => '<html>error</html>' as never]) {
      expect(await readExchangeBand(deps({ fetchBseDetail }), { ...row, bseIpoNo: 1234 }, 'BSE')).not.toHaveProperty('answered');
    }
    expect((await readExchangeBand(bse({ ScripName: 'Glass Wall Ltd' }), { ...row, bseIpoNo: 1234 }, 'BSE')).status).toBe('unavailable');
  });
});
