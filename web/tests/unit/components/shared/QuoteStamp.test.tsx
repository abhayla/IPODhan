import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { QuoteStamp } from '@/components/shared/QuoteStamp';

const text = (props: Parameters<typeof QuoteStamp>[0]) => render(<QuoteStamp {...props} />).container.textContent;

describe('QuoteStamp (requirement 10.7)', () => {
  const asOf = '2026-12-18T08:00:00.000Z';
  it('calls an exchange quote delayed, with its IST time', () => {
    expect(text({ asOf })).toBe('Delayed 15 minas of 18 Dec 13:30 IST');
  });
  it('gives a last price its date only', () => {
    expect(text({ asOf, isLast: true })).toBe('Last priceon 18 Dec 2026');
  });
  it('never calls a held price delayed', () => {
    expect(text({ asOf, isHeld: true })).toBe('as of 18 Dec 13:30 IST');
    expect(text({ asOf: null, isHeld: true })).toBe('');
    expect(text({ asOf: null, isHeld: true, isLast: true })).toBe('Last pricedate not recorded');
  });
});
