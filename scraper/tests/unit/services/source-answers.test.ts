import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags';
import { answerCell, recordWebAnswers } from '../../../src/services/source-answers';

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

  it('keeps a value that fails its check, marked FAILED with a reason', () => {
    expect(answerCell('lot_size', -5)).toMatchObject({ status: 'FAILED', value: -5, errorCode: 'WRITE_CHECK' });
    expect(answerCell('lot_size', 130)).toEqual({ status: 'STATED', value: 130 });
  });

  it('does not save an answer that is matched to no IPO, or that holds no value', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn();
    await recordWebAnswers({ execute }, { ...lot, ipoId: null });
    await recordWebAnswers({ execute }, { ...lot, values: { lot_size: null, lead_managers: [] } });
    expect(execute).not.toHaveBeenCalled();
  });

  it('a failed save never reaches the caller', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const execute = vi.fn().mockRejectedValue(new Error('table missing'));
    await expect(recordWebAnswers({ execute }, lot)).resolves.toBeUndefined();
    expect(execute).toHaveBeenCalledOnce();
  });
});
