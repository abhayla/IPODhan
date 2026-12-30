/**
 * Requirement 1.9 safety net: an exchange note that names a withdrawal, postponement or cancellation of the issue, and
 * that is not one of the listed sentences, tells the admin once. It never changes a status (D211: fixed rules only).
 * The alert has no exceptions: any note that is not a listed sentence and holds one of the stems below alerts, a
 * condition, bid or money wording, or another company's name included. Every exception list is a place where a real
 * notice can hide; a false alert costs one glance.
 */
import { createHash } from 'node:crypto';
import { foldCompanyIdentity } from '@ipodhan/shared/utils/company-identity-fold';
import { logger } from '../utils/logger.js';
import { sendOwnerAlert } from './owner-notify.js';
import { classifyWithdrawalText, normalizeNoticeText } from '../scrapers/bse-api-scraper.js';

const POSTPONES = /\b(?:postpon|defer|reschedul|suspend)\w*/i;
const WITHDRAWS = /\b(?:withdr[ae]w\w*|cancel\w*|call(?:s|ed|ing)?[\s-]*off|abandon\w*|scrap\w*)/i;
/** "issue of <Name> Limited": used only for a hint in the alert, never to drop it. */
const ISSUE_OF_COMPANY = /\b(?:issue|ipo|offer|offering)\s+of\s+([^.;|,]{1,120}?\s(?:ltd\b|limited\b))/i;

async function defaultDeps(): Promise<UnreadNoticeDeps> {
  const { getRedisClient } = await import('@ipodhan/shared');
  const redis = getRedisClient() as unknown as { exists(key: string): Promise<number>; set(...args: unknown[]): Promise<unknown> };
  return {
    env: process.env.DEPLOY_SLOT ?? 'unknown-env',
    send: sendOwnerAlert,
    isClaimed: async (key) => (await redis.exists(key)) > 0,
    // No expiry: the same note is never sent twice, so standing boilerplate does not repeat.
    claim: async (key) => void (await redis.set(key, '1')),
  };
}

function seemsAnotherCompany(note: string, recordNames: readonly (string | null | undefined)[]): boolean {
  const named = ISSUE_OF_COMPANY.exec(note)?.[1];
  if (!named) return false;
  const phrase = foldCompanyIdentity(named);
  return !recordNames.some((n) => !!foldCompanyIdentity(n) && phrase.includes(foldCompanyIdentity(n)));
}

/** The notes that name a pull and are not a listed sentence, one per distinct wording. */
export function unreadPullNotes(
  texts: readonly (string | null | undefined)[],
  recordNames: readonly (string | null | undefined)[],
): string[] {
  const found = new Map<string, string>();
  for (const text of texts) {
    if (!text || classifyWithdrawalText(text, recordNames) || !(POSTPONES.test(text) || WITHDRAWS.test(text))) continue;
    found.set(normalizeNoticeText(text), text.replace(/\s+/g, ' ').trim());
  }
  return [...found.values()];
}

function mayMean(note: string): string {
  const meant = [WITHDRAWS.test(note) ? 'WITHDRAWN' : null, POSTPONES.test(note) ? 'POSTPONED' : null];
  return meant.filter(Boolean).join(' or ');
}

export interface UnreadNoticeDeps {
  env: string;
  isClaimed: (key: string) => Promise<boolean>;
  claim: (key: string) => Promise<void>;
  send: typeof sendOwnerAlert;
}

export interface UnreadNoticeInput {
  companyName: string;
  /** Other spellings the record itself carries (BSE's `ScripName`). */
  recordNames?: readonly (string | null | undefined)[];
  source: 'BSE' | 'NSE';
  texts: readonly (string | null | undefined)[];
}

/** True when an alert left. Never throws: the job that read the notice goes on. */
export async function reportUnreadNotice(input: UnreadNoticeInput, deps?: UnreadNoticeDeps): Promise<boolean> {
  let sent = false;
  const recordNames = [input.companyName, ...(input.recordNames ?? [])];
  for (const note of unreadPullNotes(input.texts, recordNames)) {
    try {
      const d = deps ?? (await defaultDeps());
      // One alert per company and distinct wording: a changed note is a new one.
      const key = `unread-pull-notice:${d.env}:${createHash('sha1').update(`${foldCompanyIdentity(input.companyName)}|${normalizeNoticeText(note)}`).digest('hex')}`;
      if (await d.isClaimed(key)) continue;
      const out = await d.send('P1', `[${d.env}] ${input.source} notice may pull an issue: ${input.companyName}`, {
        body: `${input.source} says, for ${input.companyName}: "${note.slice(0, 600)}"\nIt may mean ${mayMean(note)}. The wording is not a listed sentence, so the status on the page has not changed. Check the notice and set the status if it is right.${seemsAnotherCompany(note, recordNames) ? ' Hint: it seems to name another company.' : ''}`,
        type: 'pull-notice-not-understood',
        dedupeKey: key,
      });
      if (!out.sent) {
        logger.warn({ companyName: input.companyName, reason: out.reason, note }, 'Unread pull notice alert not sent; retried on the next wake');
        continue;
      }
      await d.claim(key);
      sent = true;
    } catch (error) {
      logger.warn({ companyName: input.companyName, note, error: error instanceof Error ? error.message : String(error) }, 'Unread pull notice alert failed (non-fatal)');
    }
  }
  return sent;
}

/** The data job's read of a BSE record: only an upcoming or open issue (a pulled or closed one needs no alert). */
export async function reportUnreadBseNotice(
  ipo: { companyName: string; status?: string },
  detail: { ScripName?: string; Notes?: string; Remarks?: string; Public_Notices?: string },
  deps?: UnreadNoticeDeps,
): Promise<void> {
  // No status (a BSE record without dates) says nothing about the issue being over: still report.
  if (ipo.status && ipo.status !== 'UPCOMING' && ipo.status !== 'OPEN') return;
  const texts = [detail.Notes, detail.Remarks, detail.Public_Notices];
  await reportUnreadNotice({ companyName: ipo.companyName, recordNames: [detail.ScripName], source: 'BSE', texts }, deps);
}
