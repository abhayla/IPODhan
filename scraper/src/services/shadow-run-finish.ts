import { awaitPendingWinnerCompares, countRankRulesUnavailable, flushShadowCounters } from '@ipodhan/shared/write-path';
import { logger } from '../utils/logger.js';
import { notifyOwner } from './owner-notify.js';

/**
 * End-of-run shadow summary (W6, signal-ownership R3/R6): waits for the compares still in flight, tells the owner
 * if any were skipped because the rank table was unavailable, then logs the counters. Never throws.
 */
export async function finishShadowRun(timeoutMs = 3000): Promise<void> {
  try {
    const { waited, timedOut } = await awaitPendingWinnerCompares(timeoutMs);
    if (timedOut) logger.warn({ waited, timeoutMs }, '[write-gate winner shadow] compares still pending at exit; counts may be short');
    const unavailable = countRankRulesUnavailable();
    if (unavailable > 0) {
      logger.error({ code: 'RANK_RULES_UNAVAILABLE', unavailable }, '[write-gate winner shadow] rank table unavailable in this run; shadow counts are incomplete');
      notifyOwner('P2', `Shadow compare: rank table unavailable (${unavailable} skipped)`, {
        body: `${unavailable} winner compares were skipped with RANK_RULES_UNAVAILABLE in one scraper run. The shadow counts are incomplete, so they must not be used for the W12 go/no-go until this is fixed.`,
        type: 'rank-rules-unavailable',
        dedupeKey: 'rank-rules-unavailable',
      });
    }
  } catch {
    // never affects a run
  }
  flushShadowCounters();
}
