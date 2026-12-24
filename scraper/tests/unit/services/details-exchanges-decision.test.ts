import { describe, it, expect } from 'vitest';
import { decideDetailsExchanges } from '../../../src/services/details-exchanges-decision';

const base = { segment: 'SME', listing: ['BSE'], details: ['NSE', 'BSE'], detailsSource: null };

describe('ipo_details.exchanges holding the old column default (E-ipo-details-exchanges-both)', () => {
  it('takes the listing exchange when the row shows both boards without proof', () => {
    expect(decideDetailsExchanges(base)).toEqual({ action: 'SET', value: ['BSE'] });
    expect(decideDetailsExchanges({ ...base, segment: 'MAINBOARD' })).toEqual({ action: 'SET', value: ['BSE'] });
  });

  it('blanks when no listing exchange is known', () => {
    expect(decideDetailsExchanges({ ...base, listing: null })).toEqual({ action: 'SET', value: null });
    expect(decideDetailsExchanges({ ...base, listing: [] })).toEqual({ action: 'SET', value: null });
  });

  it('corrects an SME row a document claimed two boards for', () => {
    expect(decideDetailsExchanges({ ...base, detailsSource: 'DRHP' })).toEqual({ action: 'SET', value: ['BSE'] });
  });

  it('keeps an admin value, a mainboard value with a source, a matching pair and a single board', () => {
    expect(decideDetailsExchanges({ ...base, detailsSource: 'ADMIN' }).action).toBe('KEEP');
    expect(decideDetailsExchanges({ ...base, segment: 'MAINBOARD', detailsSource: 'DRHP' }).action).toBe('KEEP');
    expect(decideDetailsExchanges({ ...base, listing: ['BSE', 'NSE'] }).action).toBe('KEEP');
    expect(decideDetailsExchanges({ ...base, details: ['NSE'] }).action).toBe('KEEP');
  });
});
