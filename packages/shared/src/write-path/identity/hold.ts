// OD-256: the life of a held claim. Pure; the scraper job stores and re-checks, the admin screen decides.
import type { IdentityRules } from './rules';

export type HoldState = 'OPEN' | 'RESOLVED' | 'DECIDED' | 'EXPIRED';

export interface HoldFacts {
  firstSeenAt: Date;
  lastSeenAt: Date;
  /** A person decided it (admin screen or the create override). */
  decided: boolean;
  /** A row now carries the held record (it resolved itself). */
  resolved: boolean;
  /** Status of the candidate IPO row, when known. */
  candidateStatus: string | null;
  escalatedAt: Date | null;
}

const DAY_MS = 86_400_000;
export const holdAgeDays = (firstSeenAt: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - firstSeenAt.getTime()) / DAY_MS));

export function evaluateHold(h: HoldFacts, now: Date, r: IdentityRules): { state: HoldState; escalate: boolean } {
  if (h.decided) return { state: 'DECIDED', escalate: false };
  if (h.resolved) return { state: 'RESOLVED', escalate: false };
  if (now.getTime() - h.lastSeenAt.getTime() >= r['hold.expire_days'] * DAY_MS) return { state: 'EXPIRED', escalate: false };
  const live = h.candidateStatus === null || h.candidateStatus === 'UPCOMING' || h.candidateStatus === 'OPEN';
  const due = live || holdAgeDays(h.firstSeenAt, now) >= r['hold.listed_escalate_days'];
  return { state: 'OPEN', escalate: due && h.escalatedAt === null };
}
