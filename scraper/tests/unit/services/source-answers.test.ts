import { afterEach, describe, expect, it, vi } from 'vitest';
import { mapBSEToScrapedIPO } from '../../../src/scrapers/bse-api-scraper';
import { transformIPOData } from '../../../src/scrapers/nse-api-client';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags';
import { answerCell, recordScrapedAnswers, recordWebAnswers, recordingFetchers } from '../../../src/services/source-answers';

const flags = FEATURE_FLAGS as unknown as { ENABLE_SOURCE_ROWS: boolean };
const IPO = '11111111-1111-4111-8111-111111111111';
afterEach(() => { flags.ENABLE_SOURCE_ROWS = false; });

describe('source answers', () => {
  it('the BSE and NSE readers keep the offered share count the source states', () => {
    const bse = mapBSEToScrapedIPO({ Scrip_name: 'Cabikon Industries Limited', Start_Dt: '2027-01-04T00:00:00', End_Dt: '2027-01-06T00:00:00', Status: 'L', IR_flag: 'IPO' } as never,
      { Issue_Size_No_of_shares: '32,00,000', Price_Band: '100.00-105.00' } as never);
    const nse = transformIPOData({ companyName: 'Cabikon Industries Limited', symbol: 'CABI', noOfSharesOffered: '3100000', issuePrice: 'Rs.100 to Rs.105' } as never, 'ipo');
    expect((bse as { offeredShares?: number }).offeredShares).toBe(3200000);
    expect((nse as { offeredShares?: number }).offeredShares).toBe(3100000);
  });

  it('keeps a value that fails its check, marked FAILED with a reason', () => {
    expect(answerCell('lot_size', -5)).toMatchObject({ status: 'FAILED', value: -5, errorCode: 'WRITE_CHECK' });
    expect(answerCell('lot_size', 130)).toEqual({ status: 'STATED', value: 130 });
  });

  it('never files an exchange share value as issue size, nor a date BSE did not state', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    const record = mapBSEToScrapedIPO({ Scrip_name: 'Cabikon Industries Limited', Status: 'L', IR_flag: 'IPO' } as never,
      { Issue_Size_No_of_shares: '3200000', Price_Band: '100.00-105.00' } as never);
    await recordScrapedAnswers({ execute }, IPO, 'BSE', record);
    const sent = JSON.stringify(execute.mock.calls[0][0]);
    expect(sent).toContain('issue_size_shares');
    for (const key of ['\\"issue_size\\"', 'open_date', 'close_date']) expect(sent).not.toContain(key);
  });

  it('writes nothing while the switch is off', async () => {
    const execute = vi.fn();
    await recordWebAnswers({ execute }, { ipoId: IPO, source: 'NSE', values: { lot_size: 130 } });
    expect(execute).not.toHaveBeenCalled();
  });

  it('a failed save never reaches the caller', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn().mockRejectedValue(new Error('table missing'));
    await expect(recordWebAnswers({ execute }, { ipoId: IPO, source: 'NSE', values: { lot_size: 130 } })).resolves.toBeUndefined();
    expect(execute).toHaveBeenCalledOnce();
  });

  it('a walk fetcher returns its answer unchanged and keeps it, asking the source once', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    const answer = { outcome: 'SUPPLIED' as const, value: ['Tolvan Securities Limited'] };
    const nse = vi.fn().mockResolvedValue(answer);
    const wrapped = recordingFetchers({ execute }, { NSE: nse, DOC: nse });
    expect(await wrapped.NSE(IPO, 'ipos', '', 'lead_managers')).toBe(answer);
    expect(nse).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledOnce();
    expect(wrapped.DOC).toBe(nse);
  });
});
