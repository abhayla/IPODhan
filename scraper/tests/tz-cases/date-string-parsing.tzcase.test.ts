/**
 * T-327F fix round 5 — TZ-EXPLICIT child case.
 *
 * This file deliberately lives OUTSIDE the `tests/unit/**` include glob in
 * vitest.config.ts, so the normal suite never picks it up. It is executed only
 * by tests/unit/utils/date-string-parsing-tz.test.ts, which spawns a fresh
 * vitest process per timezone with `TZ` set in the CHILD's env.
 *
 * WHY a child process: round 4 asserted the drifted value after setting
 * `process.env.TZ = 'Asia/Kolkata'` in-process. Vitest runs test files in
 * worker threads, and a `process.env.TZ` assignment on a worker thread does
 * NOT reset V8's date cache — so the mutation is a silent no-op. The test only
 * ever passed because the dev box's AMBIENT timezone is already Asia/Kolkata;
 * on GitHub's UTC runners it went red (run 32934980618). Setting TZ at spawn
 * time is the only way to make the process timezone actually take effect.
 *
 * OD-172: this case used to drive the retired Chittorgarh GMP-history backfill.
 * It now drives the shared date-only parsers that backfill called
 * (`src/utils/date-string-parsing.ts`), which the NSE and BSE paths still use.
 */
import { describe, it, expect } from 'vitest';
import { parseDdMmmYyyy, parseDdMmmYy } from '../../src/utils/date-string-parsing.js';

/** The UTC-midnight instant a date-only cell must become, in every zone. */
function dateCellToUtcMidnight(raw: string): string | null {
  const iso = parseDdMmmYyyy(raw) ?? parseDdMmmYy(raw);
  return iso ? `${iso}T00:00:00.000Z` : null;
}

describe(`date-only source parsing under TZ=${process.env.TZ ?? '(unset)'}`, () => {
  it('reports the timezone it was actually spawned with', () => {
    // The parent asserts on this file's own env expectation: if TZ did not
    // reach the child, the whole case is meaningless and must fail loudly
    // rather than pass vacuously.
    const expected = process.env.TZCASE_EXPECT_TZ;
    expect(expected, 'TZCASE_EXPECT_TZ must be set by the parent').toBeTruthy();
    // Assert the OFFSET, not the zone NAME: Windows ICU resolves
    // 'Asia/Kolkata' to its 'Asia/Calcutta' alias, so a name comparison is
    // platform-dependent while the offset is exactly the property under test.
    const expectedOffsetMinutes = expected === 'UTC' ? 0 : -330; // IST = UTC+05:30
    expect(new Date('2025-10-06T00:00:00Z').getTimezoneOffset()).toBe(expectedOffsetMinutes);
  });

  it('is the regression witness: a bare new Date(dateOnly) drifts iff the zone is behind/ahead of UTC', () => {
    const bare = new Date('06-Oct-2025').toISOString();
    if (process.env.TZCASE_EXPECT_TZ === 'UTC') {
      expect(bare).toBe('2025-10-06T00:00:00.000Z');
    } else {
      // Asia/Kolkata (+05:30): local midnight is the PREVIOUS day at 18:30Z.
      // This proves the buggy shape really would shift here, so the assertion
      // below is not vacuous.
      expect(bare).toBe('2025-10-05T18:30:00.000Z');
    }
  });

  it('parses DD-MMM-YYYY / DD MMM YY cells to the same calendar day regardless of process TZ', () => {
    expect(parseDdMmmYyyy('06-Oct-2025')).toBe('2025-10-06');
    expect(parseDdMmmYyyy('31 Dec 2025')).toBe('2025-12-31');
    expect(parseDdMmmYy('17 Oct 25')).toBe('2025-10-17');
    expect(dateCellToUtcMidnight('06-Oct-2025')).toBe('2025-10-06T00:00:00.000Z');
    expect(dateCellToUtcMidnight('31-Dec-2025')).toBe('2025-12-31T00:00:00.000Z');
  });

  it('returns null for an unparseable cell instead of guessing', () => {
    expect(dateCellToUtcMidnight('not a date')).toBeNull();
    expect(parseDdMmmYyyy('31-Feb-2025')).toBeNull();
  });
});
