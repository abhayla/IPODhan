import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags';
import { answerCell, recordRefusedBand, recordScrapedRefusal, recordWebAnswers } from '../../../src/services/source-answers';

const flags = FEATURE_FLAGS as unknown as { ENABLE_SOURCE_ROWS: boolean };
const IPO = '11111111-1111-4111-8111-111111111111';
const lot = { ipoId: IPO, source: 'NSE' as const, values: { lot_size: 130 } };
afterEach(() => { flags.ENABLE_SOURCE_ROWS = false; });

describe('source answers', () => {
  it('is off by default, and then queries nothing', async () => {
    expect(FEATURE_FLAGS.ENABLE_SOURCE_ROWS).toBe(false);
    const execute = vi.fn();
    await recordWebAnswers({ execute }, lot);
    await recordWebAnswers({ execute }, { ...lot, source: 'CHITTORGARH' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('marks a value that fails its check FAILED with a reason and no value', () => {
    expect(answerCell('lot_size', -5)).toEqual({ status: 'FAILED', errorCode: 'WRITE_CHECK', reason: 'not a valid positive value; the source said -5', refused: true });
    expect(answerCell('initiation_of_refunds_date', '2026-12-31junk')).toMatchObject({ status: 'FAILED', errorCode: 'WRITE_CHECK' });
    expect(answerCell('open_date', '2026-12-31T00:00:00')).toMatchObject({ status: 'STATED' });
    expect(answerCell('lot_size', 130)).toEqual({ status: 'STATED', value: 130 });
  });

  it('does not save an answer that is matched to no IPO, or that holds no value', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn();
    await recordWebAnswers({ execute }, { ...lot, ipoId: null });
    await recordWebAnswers({ execute }, { ...lot, values: { lot_size: null, lead_managers: [] } });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ['mainboard', 130], ['NSE SME', 1200], ['BSE SME', 2000],
  ])('checks each value before the save, and one bad value loses no other (%s)', async (_type, lotSize) => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    await recordWebAnswers({ execute }, {
      ...lot, values: { lot_size: lotSize, open_date: 'soon', issue_size_shares: 500000, subscription: 'x' },
    });
    const saved = JSON.stringify(execute.mock.lastCall![0]);
    const json = JSON.parse(saved).queryChunks.find((c: unknown) => typeof c === 'string' && c.startsWith('{'));
    const fields = JSON.parse(json);
    expect(fields.lot_size).toMatchObject({ status: 'STATED', value: lotSize });
    expect(fields.issue_size_shares).toMatchObject({ status: 'STATED', value: 500000 });
    expect(fields.open_date).toMatchObject({ status: 'FAILED', errorCode: 'DATE_FORMAT_AMBIGUOUS' });
    expect(fields.subscription).toMatchObject({ status: 'FAILED', errorCode: 'CONTRACT_SHAPE' });
    expect(fields.open_date).not.toHaveProperty('value');
    expect(fields.subscription).not.toHaveProperty('value');
  });

  it('a failed save never reaches the caller', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn().mockRejectedValue(new Error('table missing'));
    await expect(recordWebAnswers({ execute }, lot)).resolves.toBeUndefined();
    expect(execute).toHaveBeenCalledOnce();
  });
});

describe('a refused price band is BSE\'s answer (requirement 4.3)', () => {
  const band = { printed: '120.00-100.00', reason: 'BAND_MAX_BELOW_MIN: band max 100 is below min 120' };
  const record = { sourceKeys: [{ source: 'BSE', attrs: { priceBandRefused: band } }] };

  it('writes nothing while the switch is off, and never asks for the database', async () => {
    const sourceKeyDb = vi.fn();
    await recordScrapedRefusal({ sourceKeyDb }, 'ipo-1', record);
    const execute = vi.fn();
    await recordRefusedBand({ execute }, 'ipo-1', 'BSE', band);
    expect(sourceKeyDb).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('with the switch on, saves once for a refused record and not at all for a good one', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    await recordScrapedRefusal({ sourceKeyDb: () => ({ execute }) }, 'ipo-1', { sourceKeys: [{ source: 'BSE', attrs: {} }] });
    expect(execute).not.toHaveBeenCalled();
    await recordScrapedRefusal({ sourceKeyDb: () => ({ execute }) }, 'ipo-1', record);
    expect(execute).toHaveBeenCalledOnce();
  });

  it('a failed save never reaches the IPO save', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn().mockRejectedValue(new Error('table missing'));
    await expect(recordScrapedRefusal({ sourceKeyDb: () => ({ execute }) }, 'ipo-1', record)).resolves.toBeUndefined();
    expect(execute).toHaveBeenCalledOnce();
  });
});
