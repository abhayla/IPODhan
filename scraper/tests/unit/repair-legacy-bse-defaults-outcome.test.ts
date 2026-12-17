import { describe, it, expect } from 'vitest';
import { repairOutcomeOk } from '../../scripts/repair-legacy-bse-defaults';

describe('repairOutcomeOk (legacy BSE defaults)', () => {
  it('held IPOs that remain listed are a correct run', () => expect(repairOutcomeOk({ failed: 0, held: 1, stillListed: 1 })).toBe(true));
  it('more remaining than held fails the run', () => expect(repairOutcomeOk({ failed: 0, held: 1, stillListed: 2 })).toBe(false));
  it('any failure fails the run', () => expect(repairOutcomeOk({ failed: 1, held: 0, stillListed: 0 })).toBe(false));
});
