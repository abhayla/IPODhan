/**
 * Requirement 1.9 safety net: an exchange text that names a withdrawal, postponement or cancellation of the issue, and
 * that the fixed wording rules did not understand, tells the admin once. It never changes a status (D211: fixed rules
 * only). Silent on the ordinary wording about bids and on conditional sentences.
 */
import { createHash } from 'node:crypto';
import { logger } from '../utils/logger.js';
import { sendOwnerAlert } from './owner-notify.js';
import { hasUnclearPullStatement } from '../scrapers/bse-api-scraper.js';

const PULL = /\b(?:postpon\w*|defer(?:s|red|ral|ment)?|reschedul\w*|withdr[ae]w\w*|cancel\w*|call(?:ed|ing)\s+off|abandon\w*)\b/i;
const SUBJECT = /\b(?:issues?|ipo|offer(?:ing)?)\b/i;
const CONDITIONAL =
  /\b(?:if|in\s+case|in\s+the\s+event|unless|cannot|can|could|would|might|should|whether|right|may(?=\s+(?:be|not|also|withdraw|postpone|defer|cancel|decide|choose|at)\b))\b/i;
/** A sentence that opens by stating the pull and only then sets a condition: not understood, so the admin looks. */
const STATED_THEN_CONDITION =
  /^(?:the\s+)?(?:public\s+)?(?:issue|ipo|offer)\s+(?:has\s+been|is|stands)\s+(?:withdrawn|postponed|deferred|cancelled)\b/i;
/** Removed before looking: what an investor does with a bid, and money or tax words that share the verbs. */
const NOT_THE_ISSUE: RegExp[] = [
  /\b(?:withdr[ae]w\w*|cancel\w*)(?:\s+(?:or|and)\s+\w+)?(?:\s+(?:of|their|the|his|her|your|an?|any|such|size))*\s+(?:bids?|applications?|mandates?|money|amount|funds|cheques?|requests?)\b/gi,
  /\b(?:bids?|applications?|mandates?)(?:\s+\w+){0,3}?\s+(?:withdr[ae]w\w*|cancel\w*)/gi,
  /\b(?:withdrawn|cancelled)\s+(?:bids?|applications?|mandates?|cheques?)\b/gi,
  /\bdeferred\s+(?:tax|payment|revenue|consideration)\b/gi,
];

/** 30 days, not the 2 of the daily alerts: an upcoming IPO can carry the same notice for weeks. */
const CLAIM_SECONDS = 30 * 24 * 3600;

async function defaultDeps(): Promise<UnreadNoticeDeps> {
  const { getRedisClient } = await import('@ipodhan/shared');
  const redis = getRedisClient() as unknown as { exists(key: string): Promise<number>; set(...args: unknown[]): Promise<unknown> };
  return {
    env: process.env.DEPLOY_SLOT ?? 'unknown-env',
    send: sendOwnerAlert,
    isClaimed: async (key) => (await redis.exists(key)) > 0,
    claim: async (key) => void (await redis.set(key, '1', 'EX', CLAIM_SECONDS)),
  };
}

export function unreadPullSentences(texts: readonly (string | null | undefined)[]): string[] {
  const found: string[] = [];
  for (const text of texts) {
    if (!text) continue;
    const sentences = text.replace(/\s+/g, ' ').replace(/\b(Ltd|Pvt|Co|No|Rs|Re)\./gi, '$1').split(/[.;|](?=\s|$)/);
    for (const raw of sentences) {
      const sentence = raw.trim();
      if (!sentence) continue;
      // A statement of the pull that the rules cannot take always reaches the admin, whatever words follow it.
      if (hasUnclearPullStatement(sentence)) {
        found.push(sentence);
        continue;
      }
      // Boilerplate with a condition is silent.
      if (CONDITIONAL.test(sentence) && !STATED_THEN_CONDITION.test(sentence)) continue;
      const rest = NOT_THE_ISSUE.reduce((s, re) => s.replace(re, ' '), sentence);
      if (PULL.test(rest) && SUBJECT.test(sentence)) found.push(sentence);
    }
  }
  return found;
}

export interface UnreadNoticeDeps {
  env: string;
  isClaimed: (key: string) => Promise<boolean>;
  claim: (key: string) => Promise<void>;
  send: typeof sendOwnerAlert;
}

export interface UnreadNoticeInput {
  companyName: string;
  source: 'BSE' | 'NSE';
  texts: readonly (string | null | undefined)[];
}

/** True when an alert left. Never throws: the job that read the notice goes on. */
export async function reportUnreadNotice(input: UnreadNoticeInput, deps?: UnreadNoticeDeps): Promise<boolean> {
  const sentences = unreadPullSentences(input.texts);
  if (sentences.length === 0) return false;
  const text = [...new Set(sentences)].join(' | ').slice(0, 600);
  try {
    const d = deps ?? (await defaultDeps());
    // One alert per company and wording: a changed notice is a new one.
    const key = `unread-pull-notice:${d.env}:${createHash('sha1').update(`${input.companyName}|${text}`.toLowerCase()).digest('hex')}`;
    if (await d.isClaimed(key)) return false;
    const out = await d.send('P1', `[${d.env}] ${input.source} notice may pull an issue: ${input.companyName}`, {
      body: `${input.source} says, for ${input.companyName}: "${text}"\nThe wording was not understood, so the status on the page has not changed. Check the notice and set the status if the issue is withdrawn or postponed.`,
      type: 'pull-notice-not-understood',
      dedupeKey: key,
    });
    if (!out.sent) {
      logger.warn({ companyName: input.companyName, reason: out.reason, text }, 'Unread pull notice alert not sent; retried on the next wake');
      return false;
    }
    await d.claim(key);
    return true;
  } catch (error) {
    logger.warn({ companyName: input.companyName, text, error: error instanceof Error ? error.message : String(error) }, 'Unread pull notice alert failed (non-fatal)');
    return false;
  }
}

/** The data job's read of a BSE record: only an upcoming or open issue (a pulled or closed one needs no alert). */
export async function reportUnreadBseNotice(
  ipo: { companyName: string; status: string },
  detail: { Notes?: string; Remarks?: string; Public_Notices?: string },
  deps?: UnreadNoticeDeps,
): Promise<void> {
  if (ipo.status !== 'UPCOMING' && ipo.status !== 'OPEN') return;
  await reportUnreadNotice({ companyName: ipo.companyName, source: 'BSE', texts: [detail.Notes, detail.Remarks, detail.Public_Notices] }, deps);
}
