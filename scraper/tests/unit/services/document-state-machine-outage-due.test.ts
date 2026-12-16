/**
 * E1688 (OD-56): an all_sources_failed visit is an outage, not a concluded read. It must leave
 * `attempted_at_stage` unstamped for the first OUTAGE_MAX_ATTEMPTS - 1 data-job slots, so a LISTED
 * row stays due (listedRowDue) instead of being locked out for good.
 */
import { describe, it, expect } from 'vitest';
import { outageStaysDue, listedRowDue, OUTAGE_MAX_ATTEMPTS } from '../../../src/services/document-state-machine.js';

// IST 00:00, 08:00, 14:00 slots. 2026-12-15T18:30Z = 2026-12-16 00:00 IST.
const SLOT0 = new Date('2026-12-15T18:30:00Z'); // 00:00 IST
const SLOT1 = new Date('2026-12-16T02:30:00Z'); // 08:00 IST
const SLOT2 = new Date('2026-12-16T08:30:00Z'); // 14:00 IST

describe('outageStaysDue (E1688)', () => {
  it('is three visits in total: only the first two stay due', () => {
    expect(OUTAGE_MAX_ATTEMPTS).toBe(3);
  });

  it('first visit (outage clock starts now) stays due', () => {
    expect(outageStaysDue('all_sources_failed', null, SLOT0)).toBe(true);
    expect(outageStaysDue('all_sources_failed', SLOT0, SLOT0)).toBe(true);
  });

  it('second visit, one slot start later, stays due', () => {
    expect(outageStaysDue('all_sources_failed', SLOT0, SLOT1)).toBe(true);
  });

  it('one minute before the second slot start still counts as the first slot', () => {
    expect(outageStaysDue('all_sources_failed', SLOT0, new Date('2026-12-16T02:29:00Z'))).toBe(true);
  });

  it('third visit, two slot starts later, stamps the stage (no longer stays due)', () => {
    expect(outageStaysDue('all_sources_failed', SLOT0, SLOT2)).toBe(false);
    expect(outageStaysDue('all_sources_failed', SLOT0, new Date('2026-12-20T00:00:00Z'))).toBe(false);
  });

  it('every other outcome stamps as before', () => {
    for (const o of ['found', 'no_link', 'chain_incomplete'] as const) {
      expect(outageStaysDue(o, SLOT0, SLOT0)).toBe(false);
    }
  });

  it('an unstamped LISTED row is due; once stamped it is not', () => {
    expect(listedRowDue({ attemptedAtStage: null, lastAttemptAt: SLOT0 }, null)).toBe(true);
    expect(listedRowDue({ attemptedAtStage: 'LISTED', lastAttemptAt: SLOT0 }, null)).toBe(false);
  });
});
