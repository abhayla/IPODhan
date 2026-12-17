import { describe, expect, it } from 'vitest';
import { scraperSourceForDocType, winnerSourceForDocType } from '../../../src/services/filing-persister';

describe('winnerSourceForDocType (W6c)', () => {
  it('reports the real document type, where the scraper source is DRHP for all', () => {
    expect(winnerSourceForDocType('RHP')).toBe('RHP');
    expect(winnerSourceForDocType('DRHP')).toBe('DRHP');
    expect(winnerSourceForDocType('PROSPECTUS')).toBe('PROSPECTUS');
    expect(winnerSourceForDocType('PRICE_BAND_AD')).toBe('ADVERT');
    expect(scraperSourceForDocType('RHP')).toBe('DRHP');
  });
});
