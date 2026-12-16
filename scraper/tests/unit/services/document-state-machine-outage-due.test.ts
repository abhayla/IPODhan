/**
 * E1688 (OD-56): an all_sources_failed visit is an outage, not a concluded read. The first
 * OUTAGE_MAX_ATTEMPTS - 1 visits at a stage leave `attempted_at_stage` unstamped so a LISTED row stays
 * due (listedRowDue); the third visit stamps. Visits are counted per stage from the row's last attempt.
 */
import { describe, it, expect } from 'vitest';
import {
  outageStaysDue,
  outageVisitMarker,
  priorOutageVisits,
  listedRowDue,
  OUTAGE_MAX_ATTEMPTS,
} from '../../../src/services/document-state-machine.js';

const chain = (outcome: string) => ({ source: 'CHAIN', outcome });

describe('outageStaysDue (E1688)', () => {
  it('is three visits in total: only the first two stay due', () => {
    expect(OUTAGE_MAX_ATTEMPTS).toBe(3);
    expect(outageStaysDue('all_sources_failed', 0)).toBe(true); // visit 1
    expect(outageStaysDue('all_sources_failed', 1)).toBe(true); // visit 2
    expect(outageStaysDue('all_sources_failed', 2)).toBe(false); // visit 3 stamps
    expect(outageStaysDue('all_sources_failed', 9)).toBe(false);
  });

  it('every other outcome stamps as before', () => {
    for (const o of ['found', 'no_link', 'chain_incomplete'] as const) {
      expect(outageStaysDue(o, 0)).toBe(false);
    }
  });

  it('an unstamped LISTED row is due; once stamped it is not', () => {
    expect(listedRowDue({ attemptedAtStage: null, lastAttemptAt: new Date() }, null)).toBe(true);
    expect(listedRowDue({ attemptedAtStage: 'LISTED', lastAttemptAt: new Date() }, null)).toBe(false);
  });
});

describe('priorOutageVisits (E1688): visits are counted per stage, from the row own attempt log', () => {
  const log = [chain('rungs[DRHP]: EXCHANGES:no_link -> SEBI:failed'), chain(outageVisitMarker('LISTED', 2))];

  it('reads the marker for this stage on a row still BLOCKED_ALL', () => {
    expect(priorOutageVisits(log, 'LISTED', 'BLOCKED_ALL')).toBe(2);
  });

  it('a row blocked at an earlier stage starts the LISTED outage at 0 (old blocked_since_at is irrelevant)', () => {
    expect(priorOutageVisits([chain(outageVisitMarker('OPEN', 2))], 'LISTED', 'BLOCKED_ALL')).toBe(0);
  });

  it('a row that is no longer BLOCKED_ALL, or has no log, reads 0', () => {
    expect(priorOutageVisits(log, 'LISTED', 'WANTED')).toBe(0);
    expect(priorOutageVisits(log, 'LISTED', 'NOT_FOUND')).toBe(0);
    expect(priorOutageVisits(null, 'LISTED', 'BLOCKED_ALL')).toBe(0);
    expect(priorOutageVisits([chain('outage_visit[LISTED]: x')], 'LISTED', 'BLOCKED_ALL')).toBe(0);
  });
});
