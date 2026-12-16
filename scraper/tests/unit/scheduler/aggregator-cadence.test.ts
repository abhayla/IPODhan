import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isChittorgarhListDue, parseChittorgarhListStamp } from '../../../src/scheduler/aggregator-cadence.js';

// Data-job slots (OD-19): 00:00, 08:00, 14:00 IST. 2026-12-16 08:00 IST = 02:30Z.
const at = (iso: string) => new Date(iso);

describe('E-aggregator-cadence: the Chittorgarh list scrape follows the data-job slots', () => {
  it('never run: due', () => {
    expect(isChittorgarhListDue(at('2026-12-16T09:00:00Z'), null)).toBe(true);
  });

  it('run at the 08:00 slot boundary: not due again inside that slot, due at the 14:00 slot', () => {
    const last = at('2026-12-16T02:30:00Z'); // 08:00 IST
    expect(isChittorgarhListDue(at('2026-12-16T05:00:00Z'), last)).toBe(false); // 10:30 IST
    expect(isChittorgarhListDue(at('2026-12-16T08:30:00Z'), last)).toBe(true); // 14:00 IST slot opened
  });

  it('a stamp from yesterday 14:00 IST is due at 00:00 IST (across midnight), not before', () => {
    const last = at('2026-12-15T08:30:00Z'); // 14:00 IST
    expect(isChittorgarhListDue(at('2026-12-15T18:00:00Z'), last)).toBe(false); // 23:30 IST
    expect(isChittorgarhListDue(at('2026-12-15T18:31:00Z'), last)).toBe(true); // 00:01 IST
  });

  it('an unreadable stamp counts as never run', () => {
    expect(parseChittorgarhListStamp('not a date')).toBeNull();
    expect(parseChittorgarhListStamp(null)).toBeNull();
    expect(parseChittorgarhListStamp('2026-12-16T02:30:00.000Z')?.toISOString()).toBe('2026-12-16T02:30:00.000Z');
  });

  it('wiring: index.ts uses the slot rule and has no zero-IPO skip or 24 h gate on the list scrape', () => {
    const src = readFileSync(path.resolve(__dirname, '../../../src/index.ts'), 'utf8');
    expect(src).toContain('isChittorgarhListDue(now, chittorgarhListLastRun)');
    expect(src).not.toContain('zero UPCOMING/OPEN IPOs — skipped (zero network calls)');
    expect(src).not.toMatch(/isCatchUpCadenceDue\(redis, AGGREGATOR_CADENCE_KEY/);
  });
});
