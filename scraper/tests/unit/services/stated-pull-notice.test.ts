import { describe, it, expect, vi } from 'vitest';
import { statedNoticeBeatsList, alertUnwrittenNotice } from '../../../src/services/stated-pull-notice.js';

vi.mock('../../../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const base = {
  statedPullNotice: true, tableName: 'ipos', fieldName: 'status',
  existingSource: 'NSE', existingValue: 'OPEN', incomingSource: 'BSE', incomingValue: 'POSTPONED',
};

describe('statedNoticeBeatsList (requirement 1.9)', () => {
  it.each([
    [{}], [{ incomingValue: 'WITHDRAWN' }], [{ existingValue: 'UPCOMING' }], [{ existingValue: 'CLOSED' }],
    [{ existingSource: 'BSE', incomingSource: 'NSE' }],
  ])('a stated notice beats a list status: %o', (over) => {
    expect(statedNoticeBeatsList({ ...base, ...over })).toBe(true);
  });

  it.each([
    [{ statedPullNotice: false }], [{ existingSource: 'ADMIN' }], [{ existingValue: 'LISTED' }],
    [{ existingValue: 'WITHDRAWN' }], [{ incomingValue: 'CLOSED' }], [{ incomingSource: 'CHITTORGARH' }],
    [{ fieldName: 'openDate' }], [{ tableName: 'ipo_details' }],
  ])('not otherwise: %o', (over) => {
    expect(statedNoticeBeatsList({ ...base, ...over })).toBe(false);
  });
});

describe('alertUnwrittenNotice', () => {
  const n = { ipoId: 'ipo-1', companyName: 'X Limited', source: 'BSE', status: 'POSTPONED', outcome: 'skipped' };
  const claims = () => {
    const seen = new Set<string>();
    return { isClaimed: async (k: string) => seen.has(k), claim: async (k: string) => void seen.add(k) };
  };

  it('sends one alert for one IPO and status', async () => {
    const send = vi.fn().mockResolvedValue({ sent: true });
    const store = claims();
    await alertUnwrittenNotice(n, { send, ...store });
    await alertUnwrittenNotice(n, { send, ...store });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toContain('X Limited');
  });

  it('asks again while the Notifier has not accepted it, and never throws', async () => {
    const send = vi.fn().mockResolvedValue({ sent: false, reason: 'HTTP 500' });
    const store = claims();
    await alertUnwrittenNotice(n, { send, ...store });
    await alertUnwrittenNotice(n, { send, ...store });
    expect(send).toHaveBeenCalledTimes(2);
    const down = async () => { throw new Error('redis down'); };
    await expect(alertUnwrittenNotice(n, { send, isClaimed: down, claim: down })).resolves.toBeUndefined();
  });
});
