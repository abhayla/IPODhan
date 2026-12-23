// The due-step form of the listed-exchange sync: one attempt per IST day whatever its result (each attempt reads the
// NSE and BSE lists), with the identity rules an admin edited.
import type Redis from 'ioredis';
import { loadIdentityRules, type IdentityDb } from '../services/identity-db.js';
import { runListedExchangeSync, type ExchangeLists } from '../services/listed-exchange-sync.js';
import { reserveDailyAttempt } from './daily-attempt-cap.js';
import { logger } from '../utils/logger.js';

const STEP = 'listed-exchange-sync';

export interface ListedExchangeStepDeps {
  db: IdentityDb;
  redis: Redis;
  today: string;
  /** The cycle's step runner: collects failures and says whether the step succeeded. */
  runStep: (label: string, fn: () => Promise<{ success?: boolean; errors?: string[] } | void>) => Promise<boolean>;
  fetchLists: () => Promise<ExchangeLists>;
  notify: (title: string) => void;
  loadRules?: typeof loadIdentityRules;
  sync?: typeof runListedExchangeSync;
}

/** True only when the sync ran and succeeded. */
export async function runDailyListedExchangeSync(deps: ListedExchangeStepDeps): Promise<boolean> {
  const attempt = await reserveDailyAttempt(deps.redis, STEP, deps.today, 1);
  if (!attempt.allowed) {
    logger.info({ step: STEP }, 'Listed exchange sync already tried today, next try tomorrow');
    return false;
  }
  return deps.runStep(STEP, async () => {
    const rules = await (deps.loadRules ?? loadIdentityRules)(deps.db);
    const result = await (deps.sync ?? runListedExchangeSync)(deps.db, deps.redis, await deps.fetchLists(), { rules });
    logger.info({ result }, 'Listed exchange sync complete');
    if (result.aborted) {
      const title = `Listed exchange sync wrote nothing: ${result.aborted} rows would change, check the NSE and BSE lists`;
      deps.notify(title);
      return { success: false, errors: [title] };
    }
    return { success: result.failed.length === 0, errors: result.failed };
  });
}
