/**
 * W1-09 (requirement 1.9): a postponed or withdrawn that an exchange STATES in its own notice about this IPO beats a
 * list status. The other exchange's OPEN / UPCOMING / CLOSED only says the IPO stands in its list, so the general
 * source order (NSE above BSE) does not apply to this one case. Admin, the IPO lock and LISTED still win.
 */
import type { OwnerAlertResult } from './owner-notify.js';
import { logger } from '../utils/logger.js';

const EXCHANGES = new Set(['NSE', 'BSE']);
const PULLED = new Set(['WITHDRAWN', 'POSTPONED']);
const LIST_STATUSES = new Set(['OPEN', 'UPCOMING', 'CLOSED']);

export function statedNoticeBeatsList(p: {
  statedPullNotice?: boolean;
  tableName: string;
  fieldName: string;
  existingSource?: string;
  existingValue: unknown;
  incomingSource: string;
  incomingValue: unknown;
}): boolean {
  return (
    p.statedPullNotice === true &&
    p.tableName === 'ipos' &&
    p.fieldName === 'status' &&
    EXCHANGES.has(p.incomingSource) &&
    PULLED.has(String(p.incomingValue)) &&
    p.existingSource !== 'ADMIN' &&
    LIST_STATUSES.has(String(p.existingValue))
  );
}

export interface UnwrittenNotice {
  ipoId: string;
  companyName: string;
  source: string;
  status: string;
  outcome: string;
}

export interface UnwrittenNoticeAlertDeps {
  send: (severity: 'P2', title: string, opts: { body?: string; type?: string; dedupeKey?: string }) => Promise<OwnerAlertResult>;
  isClaimed: (key: string) => Promise<boolean>;
  claim: (key: string) => Promise<void>;
}

/** One admin alert per IPO and status; claimed only once the Notifier accepted it. Never throws. */
export async function alertUnwrittenNotice(n: UnwrittenNotice, deps: UnwrittenNoticeAlertDeps): Promise<void> {
  const key = `pull-notice-unwritten:${process.env.DEPLOY_ENV ?? process.env.NODE_ENV ?? 'dev'}:${n.ipoId}:${n.status}`;
  // Redis is best effort: unreadable means send (the Notifier suppresses the same dedupeKey in its cooldown).
  if (await deps.isClaimed(key).catch(() => false)) return;
  const result = await deps.send('P2', `${n.companyName}: exchange states ${n.status}, not saved`, {
    body: `${n.source} states the issue is ${n.status}, but the stored status was not changed (write outcome: ${n.outcome}). Check the status in admin.`,
    type: 'pull-notice-unwritten',
    dedupeKey: key,
  });
  if (!result.sent) {
    logger.warn({ companyName: n.companyName, status: n.status, reason: result.reason }, 'pull notice alert not sent');
    return;
  }
  await deps.claim(key).catch(() => undefined);
}
