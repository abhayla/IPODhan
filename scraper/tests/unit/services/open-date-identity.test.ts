import { describe, it, expect } from 'vitest';
import { openDateIdentity } from '../../../src/services/open-date-identity.js';

describe('openDateIdentity (B10)', () => {
  it('matches equal dates', () => expect(openDateIdentity('2026-09-18', '2026-09-18')).toBe('match'));
  it('flags different dates as a different issue', () => expect(openDateIdentity('2026-09-18', '2023-04-11')).toBe('mismatch'));
  it('treats a blank on either side as unknown, never a pass', () => {
    expect(openDateIdentity(null, '2026-09-18')).toBe('unknown');
    expect(openDateIdentity('2026-09-18', undefined)).toBe('unknown');
    expect(openDateIdentity('', '')).toBe('unknown');
  });
});
