import { describe, it, expect } from 'vitest';
import { sameCinCompany } from './cin';

const STORED = 'U29221RJ2005PLC021373';

describe('sameCinCompany (requirement 3.1: state, year and registration number name the company)', () => {
  it.each(['U33200RJ2005PLC021373', 'L29221RJ2005PLC021373', 'U29221RJ2005PTC021373', ' u29221rj2005plc021373 '])(
    'same company: %s',
    (other) => expect(sameCinCompany(STORED, other)).toBe(true)
  );
  it.each(['U29221GJ2005PLC021373', 'U29221RJ2006PLC021373', 'U29221RJ2005PLC021374', 'U29221', '', null, undefined])(
    'not proven the same: %s',
    (other) => expect(sameCinCompany(STORED, other)).toBe(false)
  );
  it('two unknown CINs are not the same company', () => expect(sameCinCompany(null, null)).toBe(false));
});
