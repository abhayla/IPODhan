// BSE SME pages: sponsor banks, tick size and market timings are printed on BSE's own detail
// record, so the walk's BSE fetcher serves them (row E-plan-bse-sme-bid-facts). Real BSE replies.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, '../../fixtures/bse', name), 'utf-8')).IPONO_0[0];
const mainboard = fixture('bse-detail-8022-2026-10-02.json');
const sme = fixture('bse-detail-8015-2026-10-02.json');

const fetchBSEBoardMock = vi.fn();
const fetchBSEDetailMock = vi.fn();
vi.mock('../../../src/scrapers/bse-api-scraper.js', async () => ({
  ...(await vi.importActual<object>('../../../src/scrapers/bse-api-scraper.js')),
  fetchBSEBoard: (...args: unknown[]) => fetchBSEBoardMock(...args),
  fetchBSEDetail: (...args: unknown[]) => fetchBSEDetailMock(...args),
}));

import { buildBseFetcher, BseFieldFetcherState } from '../../../src/services/field-plan-walk-bse-fetcher.js';

beforeEach(() => {
  fetchBSEBoardMock.mockReset();
  fetchBSEDetailMock.mockReset();
});

async function ask(detail: Record<string, unknown>, field: string) {
  fetchBSEBoardMock.mockResolvedValue([{ Scrip_name: detail.ScripName, IPO_NO: Number(detail.IPO_NO) }]);
  fetchBSEDetailMock.mockResolvedValue(detail);
  const fetcher = buildBseFetcher(
    {
      ipoRepository: { findById: vi.fn().mockResolvedValue({ companyName: detail.ScripName }) } as never,
      isBseCapable: () => true,
    },
    new BseFieldFetcherState()
  );
  return fetcher('00000000-0000-4000-8000-000000008015', 'ipo_details', '', field);
}

describe('BSE fetcher: bid facts BSE prints', () => {
  it('serves the sponsor bank names without the address and e-mail tail', async () => {
    expect(await ask(sme, 'sponsor_banks')).toEqual({ outcome: 'SUPPLIED', value: ['AXIS BANK'] });
  });

  it('serves the tick size as a number', async () => {
    expect(await ask(sme, 'tick_size')).toEqual({ outcome: 'SUPPLIED', value: 1 });
  });

  it('serves the market timings as printed', async () => {
    expect(await ask(mainboard, 'ipo_market_timings')).toEqual({ outcome: 'SUPPLIED', value: '10.00 am to 5.00 pm' });
  });

  it('keeps asking when BSE leaves the market timings blank', async () => {
    expect(await ask(sme, 'ipo_market_timings')).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });

  it('refuses a timing longer than the column, never cuts it', async () => {
    const answer = await ask({ ...mainboard, IPO_Market_Timings: 'x'.repeat(51) }, 'ipo_market_timings');
    expect(answer.outcome).toBe('CHECK_FAILED');
  });

  it('refuses a sponsor bank cell that is not a bank name', async () => {
    const answer = await ask({ ...sme, Sponsor_Bank: 'AXIS BANK LIMITED AND THE REGISTRAR TO THE ISSUE IS 400025' }, 'sponsor_banks');
    expect(answer.outcome).toBe('CHECK_FAILED');
  });
});
