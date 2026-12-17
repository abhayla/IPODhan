import { describe, it, expect } from 'vitest';
import { repairOutcomeOk } from '../../scripts/repair-fresh-ofs-unverified';

describe('repairOutcomeOk (OD-237 W5)', () => {
  it('a held pair that stays refused is a correct run', () => {
    expect(repairOutcomeOk({ failed: 0, held: 1, stillRefused: 1 })).toBe(true);
  });
  it('a refused pair beyond the held ones fails the run', () => {
    expect(repairOutcomeOk({ failed: 0, held: 1, stillRefused: 2 })).toBe(false);
  });
  it('any failure fails the run', () => {
    expect(repairOutcomeOk({ failed: 1, held: 0, stillRefused: 0 })).toBe(false);
  });
  it('all blanked is ok', () => {
    expect(repairOutcomeOk({ failed: 0, held: 0, stillRefused: 0 })).toBe(true);
  });
});
