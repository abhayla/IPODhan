import { describe, expect, it } from 'vitest';
import { formatCompanyAddress } from '@/lib/ipo-detail/company-address';

const parts = (companyAddress: string | null, companyCity: string | null, companyState: string | null, companyPincode: string | null) =>
  ({ companyAddress, companyCity, companyState, companyPincode });

describe('formatCompanyAddress', () => {
  it('adds nothing to an address that carries its own PIN, spaced or not', () => {
    for (const address of [
      'G-8, Janpath, Shyam Nagar, Jaipur - 302 019, Rajasthan, India',
      'Plot No 2491/5766, Chakarkend, Bargarh-768033, Orissa, India',
    ]) {
      const [city, state, pin] = address.includes('Jaipur') ? ['Jaipur', 'Rajasthan', '302019'] : ['Bargarh', 'Odisha', '768033'];
      expect(formatCompanyAddress(parts(address, city, state, pin))).toBe(address);
    }
  });

  it('adds only the parts an address really lacks', () => {
    expect(formatCompanyAddress(parts('12 MIDC Road, Pune,', 'Pune', 'Maharashtra', '411057'))).toBe(
      '12 MIDC Road, Pune, Maharashtra, 411057'
    );
    expect(formatCompanyAddress(parts('Station Road, Orissa', null, 'Odisha', null))).toBe('Station Road, Orissa');
  });

  it('reads a city inside a longer word as missing', () => {
    expect(formatCompanyAddress(parts('Goalpara Lane', 'Goa', null, null))).toBe('Goalpara Lane, Goa');
  });

  it('works without a street address, and says nothing without any part', () => {
    expect(formatCompanyAddress(parts(null, 'Pune', 'Maharashtra', null))).toBe('Pune, Maharashtra');
    expect(formatCompanyAddress(parts(null, null, null, null))).toBeNull();
  });
});
