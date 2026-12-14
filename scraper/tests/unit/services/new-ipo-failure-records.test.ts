import { describe, it, expect, vi } from 'vitest';
import { recordDeferredFailures } from '../../../src/services/new-ipo-failure-records.js';

const REC = {
  tableName: 'ipos', fieldName: 'faceValue', rowKey: '', documentId: 'doc-1', documentSha256: 'a'.repeat(64),
  ruleId: 'face_value_equity_enum', rankAttempted: 'NSE' as const, extractedValue: '3', cause: 'face value 3 is not in {1,2,5,10}',
};

describe('recordDeferredFailures (E-A36b)', () => {
  it('records each held refusal once with the created id and every field of the record', async () => {
    const recordFailure = vi.fn().mockResolvedValue({});
    expect(await recordDeferredFailures({ recordFailure }, 'ipo-1', [REC, { ...REC, fieldName: 'lotSize' }])).toBe(2);
    expect(recordFailure).toHaveBeenNthCalledWith(1, { ipoId: 'ipo-1', ...REC });
    expect(recordFailure).toHaveBeenCalledTimes(2);
  });
  it('does nothing for an empty or missing list', async () => {
    const recordFailure = vi.fn();
    expect(await recordDeferredFailures({ recordFailure }, 'ipo-1', [])).toBe(0);
    expect(await recordDeferredFailures({ recordFailure }, 'ipo-1', undefined)).toBe(0);
    expect(recordFailure).not.toHaveBeenCalled();
  });
  it('never throws: a failing insert is logged and the rest still record', async () => {
    const recordFailure = vi.fn().mockRejectedValueOnce(new Error('fk violation')).mockResolvedValue({});
    expect(await recordDeferredFailures({ recordFailure }, 'ipo-1', [REC, { ...REC, fieldName: 'lotSize' }])).toBe(1);
  });
  it('with no repository wired it records nothing and does not throw', async () => {
    expect(await recordDeferredFailures(undefined, 'ipo-1', [REC])).toBe(0);
  });
});
