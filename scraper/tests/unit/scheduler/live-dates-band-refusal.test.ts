import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/utils/logger.js', () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { default: log, logger: log };
});
const detail = vi.hoisted(() => ({ value: {} as Record<string, string> }));
vi.mock('../../../src/scrapers/bse-api-scraper.js', async (original) => ({
  ...(await original<typeof import('../../../src/scrapers/bse-api-scraper.js')>()),
  fetchBSEDetail: vi.fn(async () => detail.value),
}));

const record = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../../src/services/source-answers.js', () => ({ recordRefusedBand: record }));

import { bseListFacts } from '../../../src/scheduler/live-dates-wiring.js';
import { logger } from '../../../src/utils/logger.js';

const payload = {
  companyName: 'Susan Electricals India Limited',
  listingExchange: 'BSE',
  sourceKeys: [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '7770' }],
} as never;

describe('live dates name proof: a refused BSE band is recorded (requirement 4.3)', () => {
  it.each([['BSE SME', '1000'], ['BSE mainboard', '14']])('%s: logs the refusal and states no price', async (_board, lot) => {
    detail.value = { IPO_NO: '7770', ScripName: 'Susan Electricals India Limited', Price_Band: '120.00-100.00', Market_Lot: lot };
    const facts = await bseListFacts(payload, 'ipo-1');
    expect(facts).toEqual({ priceRangeMin: undefined, priceRangeMax: undefined, lotSize: Number(lot) });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ job: 'live-dates', ipoNo: '7770', reason: expect.stringContaining('BAND_MAX_BELOW_MIN') }),
      'BSE price band refused, not saved',
    );
    expect(record).toHaveBeenLastCalledWith(expect.anything(), 'ipo-1', 'BSE', { printed: '120.00-100.00', reason: expect.stringContaining('BAND_MAX_BELOW_MIN') });
  });
});
