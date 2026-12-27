import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags';
import { answerCell, recordWebAnswers, recordingFetchers } from '../../../src/services/source-answers';

const flags = FEATURE_FLAGS as unknown as { ENABLE_SOURCE_ROWS: boolean };
const IPO = '11111111-1111-4111-8111-111111111111';
afterEach(() => { flags.ENABLE_SOURCE_ROWS = false; });

describe('source answers', () => {
  it('keeps a value that fails its check, marked FAILED with a reason', () => {
    expect(answerCell('lot_size', -5)).toMatchObject({ status: 'FAILED', value: -5, errorCode: 'WRITE_CHECK' });
    expect(answerCell('lot_size', 130)).toEqual({ status: 'STATED', value: 130 });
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
