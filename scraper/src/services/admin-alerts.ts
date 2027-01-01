/**
 * Admin alerts (spec §9.2 items 16 and 25, OD-112, OD-114, OD-136; same shape as OD-93's missed-slot alert).
 *
 * TWO LEVELS (OD-112):
 *  - INSTANT, only for an UPCOMING or OPEN IPO: the exchange replaced an admin date (OD-106), a new real
 *    disagreement, a newer document disagreeing with an admin value. One alert per IPO, event type and
 *    IST day (item 25), dedupeKey `admin-<type>:<env>:<ipoId>:<istDay>`.
 *  - Everything else goes to ONE daily digest at 09:00 IST, grouped by IPO, live first (OD-136: UPCOMING,
 *    OPEN, CLOSED-not-listed), with counts and a link into each IPO's editor.
 *
 * CHANNEL. The Notifier gateway (owner-notify.ts `sendOwnerAlert`, fail-open, 2 s timeout) delivers to
 * the one IPODhan Telegram chat; the gateway has no per-person recipient (OD-114), so no admin name,
 * email, phone or Telegram id is ever put in a payload.
 *
 * CLAIMS. A claim is written only AFTER the Notifier accepted the alert (OD-93): a failed or
 * unconfigured send is logged at warn with its reason and is retried by the next call or wake.
 *
 * NO NEW CRON. The digest is a step at the end of the data wake (index.ts `adminDigest`), which already
 * runs every 30 minutes; the first data wake at or after 09:00 IST whose claim `admin-digest:<env>:<day>`
 * is absent sends it.
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { ADMIN_ONLY_CONFLICT_REASONS, WRITER_BOOKKEEPING_FIELDS } from '@ipodhan/shared/utils/conflict-reasons';
import { logger } from '../utils/logger.js';
import { CLOSE_DATE_NOTICE_ACTION, SYMBOL_JOIN_REFUSED_ACTION } from '@ipodhan/shared/repositories/ipo-repository';
import { RELAUNCH_CLEARED_AUDIT_ACTION, type RelaunchClearSummary } from '@ipodhan/shared/services/relaunch-admin-clear';
import { sendOwnerAlert, type OwnerAlertResult } from './owner-notify.js';
import { redisClaims } from './live-slot-miss-monitor.js';
import { fitOverwritePart } from './locked-write-report.js';

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
/** 09:00 IST, minutes after IST midnight (OD-112). */
export const ADMIN_DIGEST_TIME_IST_MINUTES = 9 * 60;
const DAY_MS = 86_400_000;

export type AdminInstantType = 'od106-exchange-replaced' | 'new-disagreement' | 'newer-document-disagrees';
/** Digest-only event types (never instant): a relaunch clearing admin values (OD-120, §9.2 item 27). */
export type AdminEventType = AdminInstantType | 'relaunch-cleared' | 'listing-price-unconfirmed' | 'symbol-join-refused' | 'close-date-other-name' | 'sme-category-blank' | 'sme-category-not-proven' | 'sme-nii-market-maker' | 'job-failed' | 'admin-value-overwritten';

export const ADMIN_EVENT_LABELS: Record<AdminEventType, string> = {
  'od106-exchange-replaced': 'Exchange replaced an admin date',
  'new-disagreement': 'New disagreement',
  'newer-document-disagrees': 'Newer document disagrees with an admin value',
  'relaunch-cleared': 'Relaunch cleared admin values',
  'listing-price-unconfirmed': 'Listing price not confirmed after 2 trading days',
  'symbol-join-refused': 'A record with this symbol was not joined, check for a second page',
  'close-date-other-name': 'A record under another name carried another closing date, check the date',
  'sme-category-blank': 'Category subscription blank with no reason',
  'sme-category-not-proven': 'Category blank on purpose, not proven',
  'sme-nii-market-maker': "NII still counts the market maker's shares",
  // A failed-job line that did not fit, kept for the next message; `record` holds the whole line.
  'job-failed': 'Job failed',
  // Requirement 8.2: a locked_write_attempts record, listed in its own part of the digest.
  'admin-value-overwritten': 'Written over an admin value',
};

/**
 * audit_logs.action_type values the digest reads as admin-relevant events. 'Exchange Override' is the
 * OD-106 builder's EXCHANGE_OVERRIDE_AUDIT_ACTION (branch feat/od106-exchange-replaces-admin-date, not on
 * main when this was written). The relaunch clear (OD-120, relaunch-admin-clear.ts) writes
 * 'Relaunch Cleared' rows; the digest counts them beside the one alert that lists each value.
 */
export const DIGEST_AUDIT_ACTIONS: Readonly<Record<string, AdminEventType>> = {
  'Exchange Override': 'od106-exchange-replaced',
  [RELAUNCH_CLEARED_AUDIT_ACTION]: 'relaunch-cleared',
  [SYMBOL_JOIN_REFUSED_ACTION]: 'symbol-join-refused',
  [CLOSE_DATE_NOTICE_ACTION]: 'close-date-other-name',
};

/** UPCOMING or OPEN: the only statuses that get an instant alert (OD-112). */
export function isInstantStatus(status: string): boolean {
  return status === 'UPCOMING' || status === 'OPEN';
}

/** OD-136 "live first": UPCOMING, OPEN, and CLOSED not yet listed. */
export function isLiveForDigest(status: string): boolean {
  return status === 'UPCOMING' || status === 'OPEN' || status === 'CLOSED';
}

/**
 * The public site per slot, so every link in an alert is absolute (a bare `/ipos/...` is not clickable
 * in Telegram). The scraper knows its slot from DEPLOY_SLOT, which scripts/deploy-linux.sh sets on every
 * pm2 start (`DEPLOY_SLOT="$SLOT"`, slot = staging | prod). Neither slot's scraper.env carries a site URL
 * (verified on the box 2026-09-29), so the domains live here: prod = the site's canonical base
 * (web/lib/seo/metadata.ts), staging = the host deploy-linux.yml probes for the served version.
 * `ADMIN_ALERT_BASE_URL` overrides both (release runbook note, PR #1284).
 */
export const PUBLIC_BASE_URL_BY_SLOT: Readonly<Record<string, string>> = {
  prod: 'https://ipodhan.com',
  staging: 'https://staging.ipodhan.com',
};

export function publicBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.ADMIN_ALERT_BASE_URL?.trim();
  if (override) return override.replace(/\/$/, '');
  return PUBLIC_BASE_URL_BY_SLOT[env.DEPLOY_SLOT?.trim() ?? ''] ?? '';
}

/** The IPO page editor link (queue-order.ts editorHref convention), absolute for a known slot. */
export function editorLink(slug: string, field?: string, baseUrl = publicBaseUrl()): string {
  const path = `/ipos/${encodeURIComponent(slug)}?edit=${field ? encodeURIComponent(field) : ''}`;
  return `${baseUrl.replace(/\/$/, '')}${path}`;
}

/** Minutes after IST midnight for `now`. */
export function istMinuteOfDay(now: Date): number {
  const istMs = now.getTime() + IST_OFFSET_MS;
  return Math.floor((istMs - Math.floor(istMs / DAY_MS) * DAY_MS) / 60_000);
}

export interface AdminInstantEvent {
  type: AdminInstantType;
  ipoId: string;
  slug: string;
  status: string;
  /** The field, as `table.field` or a camelCase ipos field. */
  field: string;
  /** Plain facts (the values involved). MUST NOT carry an admin's name or any personal data. */
  detail: string;
  companyName?: string;
}

export interface RecordedAdminEvent {
  at: string;
  type: AdminEventType;
  ipoId: string;
  slug: string;
  status: string;
  field: string;
  detail: string;
  companyName?: string;
  /** A refused symbol join: the record that was not joined (the event's IPO is the page holding the symbol). */
  record?: string;
  /** audit_logs.id (or 'lock-<id>' for a guard record); the digest dedupes the overlap by it. Absent on store events. */
  auditId?: string;
  /** A guard record: the value before the write and the value it asked for, and the row of a row table. */
  change?: { from: string; to: string };
  rowKey?: string;
}

type Send = (
  severity: 'P1' | 'P2',
  title: string,
  opts: { body?: string; type?: string; dedupeKey?: string }
) => Promise<OwnerAlertResult>;

export interface AdminAlertDeps {
  now?: Date;
  /** DEPLOY_SLOT ('staging' | 'prod'); named in every title and key. */
  env?: string;
  isClaimed(key: string): Promise<boolean>;
  /** Written only after the alert it records was accepted. */
  claim(key: string): Promise<void>;
  send: Send;
  /** The digest store for events that are not instant, and for instant events over the wake cap. */
  record(event: RecordedAdminEvent): Promise<void>;
  /** Instant sends attempted this wake; defaults to the module's wake budget (beginAdminAlertWake). */
  budget?: { sent: number };
  /** Defaults to ADMIN_INSTANT_CAP_PER_WAKE. */
  cap?: number;
}

/**
 * At most this many instant sends per data wake (every emitter together: the disagreement scan and the
 * OD-106 override). A burst (a source reshaping 50 live IPOs at once) must not flood the one owner
 * chat; the rest go to the digest store and reach the owner in the 09:00 IST digest, never dropped.
 */
export const ADMIN_INSTANT_CAP_PER_WAKE = 10;

const wakeBudget = { sent: 0 };

/** Called once at the start of every scraper wake (index.ts main) to reset the instant cap. */
export function beginAdminAlertWake(): void {
  wakeBudget.sent = 0;
}

export type AdminInstantOutcome =
  | { outcome: 'sent'; key: string }
  | { outcome: 'already-sent'; key: string }
  | { outcome: 'unsent'; key: string; reason: string }
  | { outcome: 'capped'; key: string }
  | { outcome: 'digest' };

export function instantKey(type: AdminInstantType, env: string, ipoId: string, day: string): string {
  return `admin-${type}:${env}:${ipoId}:${day}`;
}

interface RedisLike {
  exists(key: string): Promise<number>;
  set(...args: unknown[]): Promise<unknown>;
  lpush(key: string, value: string): Promise<unknown>;
  ltrim(key: string, start: number, stop: number): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
}

export function digestStoreKey(env: string): string {
  return `admin-digest-events:${env}`;
}

/** The Redis-backed digest store: one capped list per environment, three days of life. */
export function redisDigestStore(redis: RedisLike, env: string) {
  const key = digestStoreKey(env);
  return {
    record: async (e: RecordedAdminEvent): Promise<void> => {
      await redis.lpush(key, JSON.stringify(e));
      await redis.ltrim(key, 0, 1999);
      await redis.expire(key, 3 * 86_400);
    },
    readSince: async (since: Date): Promise<RecordedAdminEvent[]> => {
      const raw = await redis.lrange(key, 0, -1);
      const out: RecordedAdminEvent[] = [];
      for (const s of raw) {
        try {
          const e = JSON.parse(s) as RecordedAdminEvent;
          if (Date.parse(e.at) >= since.getTime()) out.push(e);
        } catch {
          // a malformed entry is skipped, never fatal
        }
      }
      return out;
    },
  };
}

async function defaultDeps(): Promise<AdminAlertDeps> {
  const { getRedisClient } = await import('@ipodhan/shared');
  const redis = getRedisClient() as unknown as RedisLike;
  const env = process.env.DEPLOY_SLOT ?? 'unknown-env';
  const claims = redisClaims(redis);
  return { env, isClaimed: claims.isClaimed, claim: claims.claim, send: sendOwnerAlert, record: redisDigestStore(redis, env).record };
}

/**
 * The stable entry point for every admin-alert event (OD-106 builder, disagreement and document paths).
 * UPCOMING/OPEN -> one instant alert per IPO, type and IST day; any other status -> the digest store.
 * Never throws: a failure is logged with its cause and returned as `unsent`.
 */
export async function sendAdminInstant(
  event: AdminInstantEvent,
  deps?: AdminAlertDeps,
  opts: { digestIfAlreadySent?: boolean } = {}
): Promise<AdminInstantOutcome> {
  let d: AdminAlertDeps;
  try {
    d = deps ?? (await defaultDeps());
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn({ type: event.type, slug: event.slug, reason }, 'Admin alert: dependencies unavailable - not sent');
    return { outcome: 'unsent', key: '', reason };
  }
  const now = d.now ?? new Date();
  const env = d.env ?? process.env.DEPLOY_SLOT ?? 'unknown-env';
  try {
    if (!isInstantStatus(event.status)) {
      await d.record({ ...event, at: now.toISOString() });
      return { outcome: 'digest' };
    }
    const key = instantKey(event.type, env, event.ipoId, istDayIso(now));
    if (await d.isClaimed(key)) {
      // The day's instant for this IPO and type is used. A caller whose event is a DIFFERENT fact (a
      // changed disagreement) asks for it to reach the owner through the digest instead of vanishing.
      if (opts.digestIfAlreadySent) await d.record({ ...event, at: now.toISOString() });
      return { outcome: 'already-sent', key };
    }
    const budget = d.budget ?? wakeBudget;
    const cap = d.cap ?? ADMIN_INSTANT_CAP_PER_WAKE;
    if (budget.sent >= cap) {
      await d.record({ ...event, at: now.toISOString() });
      logger.warn({ key, cap }, 'Admin alert over the per-wake cap - recorded for the digest instead');
      return { outcome: 'capped', key };
    }
    budget.sent++;
    const name = event.companyName ?? event.slug;
    const out = await d.send('P2', `[${env}] ${ADMIN_EVENT_LABELS[event.type]}: ${name} (${event.status})`, {
      body: `${name} (${event.slug}), field ${event.field}: ${event.detail}\nEdit: ${editorLink(event.slug, event.field)}`,
      type: `admin-${event.type}`,
      dedupeKey: key,
    });
    if (!out.sent) {
      const reason = out.reason ?? 'unknown';
      logger.warn({ key, reason }, 'Admin alert NOT sent - will retry on the next event or wake');
      return { outcome: 'unsent', key, reason };
    }
    // The Notifier accepted it: a claim write that fails now must not turn a delivered alert into
    // 'unsent' (the caller would think the owner never heard). The Notifier's dedupeKey is the
    // backstop against a repeat on the next event or wake.
    try {
      await d.claim(key);
    } catch (err) {
      logger.warn({ key, reason: err instanceof Error ? err.message : String(err) }, 'Admin alert sent, but its claim write FAILED - the Notifier dedupeKey guards a repeat');
    }
    logger.info({ key }, 'Admin alert sent (OD-112)');
    return { outcome: 'sent', key };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn({ type: event.type, slug: event.slug, reason }, 'Admin alert failed (non-fatal)');
    return { outcome: 'unsent', key: '', reason };
  }
}

/** Rows named in a wrong-close alert; the job's log line holds the full list. */
export const WRONG_CLOSE_ALERT_MAX_ROWS = 10;

/**
 * Requirement 1.16: the closed-IPO job found fields marked as filled that should not be. One alert with
 * the count per environment and job night, claimed only once accepted (OD-93). Never throws.
 */
export async function sendAdminWrongCloses(
  report: { wrong: number; rows: ReadonlyArray<{ slug: string; field: string; reason: string }> },
  night: string,
  deps?: Pick<AdminAlertDeps, 'env' | 'isClaimed' | 'claim' | 'send'>
): Promise<void> {
  if (report.wrong <= 0) return;
  try {
    const d = deps ?? (await defaultDeps());
    const env = d.env ?? process.env.DEPLOY_SLOT ?? 'unknown-env';
    const key = `admin-wrong-close:${env}:${night}`;
    if (await d.isClaimed(key)) return;
    const lines = report.rows.slice(0, WRONG_CLOSE_ALERT_MAX_ROWS).map((r) => `${r.slug} ${r.field} ${r.reason} ${editorLink(r.slug)}`);
    const rest = report.wrong - lines.length;
    const out = await d.send('P2', `[${env}] Closed IPO fields wrongly marked as filled: ${report.wrong}`, {
      body: [...lines, ...(rest > 0 ? [`and ${rest} more (closed-IPO job log)`] : [])].join('\n'),
      type: 'admin-wrong-close',
      dedupeKey: key,
    });
    if (!out.sent) {
      logger.warn({ key, reason: out.reason ?? 'unknown' }, 'Admin wrong-close alert NOT sent - will retry on the next job run');
      return;
    }
    await d.claim(key);
  } catch (err) {
    logger.warn({ reason: err instanceof Error ? err.message : String(err) }, 'Admin wrong-close alert failed (non-fatal)');
  }
}

// ---------------------------------------------------------------- digest

/** One IPO's open admin-queue counts. */
export interface QueueCountRow {
  ipoId: string;
  slug: string;
  companyName: string;
  status: string;
  /** The date the IPO is nearest to (OD-136 order within live), ISO day or null. */
  nearest: string | null;
  disagreements: number;
  missing: number;
}

export interface AdminDigestDeps {
  now?: Date;
  env?: string;
  isClaimed(key: string): Promise<boolean>;
  claim(key: string): Promise<void>;
  send: Send;
  loadQueueCounts(): Promise<QueueCountRow[]>;
  /**
   * Digest-store events (and, when loadAuditEvents is absent, audit rows) since the EXACT `since`.
   * Store events carry no audit id, so they are never read with an overlap (#1312: a widened store read
   * repeated them the next day).
   */
  loadEvents(since: Date): Promise<RecordedAdminEvent[]>;
  /**
   * Audit rows since `since` (#1312 item 1). runAdminDigest calls it with `since` minus
   * DIGEST_AUDIT_OVERLAP_MS: audit_logs.timestamp is on the DB clock and a row can commit after the
   * previous digest read, so an exact app-clock boundary can miss a save made near 09:00 IST. Rows the
   * previous digest already listed are dropped by audit id (sentAuditIds).
   */
  loadAuditEvents?(since: Date): Promise<RecordedAdminEvent[]>;
  /** Audit ids the last accepted digest listed. A failed read dedupes nothing: a repeat, never a miss. */
  sentAuditIds?(): Promise<Set<string>>;
  /** Records the audit ids this digest listed, after the Notifier accepted it. */
  markSentAuditIds?(ids: string[]): Promise<void>;
  /**
   * Events an earlier message had no room for. They are listed first in the next one; whatever still does
   * not fit is saved again. Without these two a cut event is only left unmarked, and its window moves on.
   */
  loadCarried?(): Promise<RecordedAdminEvent[]>;
  saveCarried?(events: RecordedAdminEvent[]): Promise<void>;
  /** Requirement 1.14: job failures since `since` that raised no alert. Listed first, so never cut off. */
  loadJobFailureLines?(
    since: Date,
    until: Date
  ): Promise<string[] | { lines: string[]; incomplete: boolean; accepted(): Promise<void> }>;
  /** Requirement 2A.5: holdings not compared because their page is refused. Standing state, read fresh. */
  loadHoldingLines?(now: Date): Promise<string[]>;
  /** Requirement 1.30: its own part of the message, outside the DIGEST_MAX_IPOS limit. */
  loadSmePart?(now: Date): Promise<DigestSmePart | null>;
  /** When the last digest was accepted by the Notifier (null: never). The window starts there. */
  lastSentAt?(): Promise<Date | null>;
  markSent?(at: Date): Promise<void>;
}

export interface AdminDigestResult {
  due: boolean;
  day: string;
  key: string;
  sent: boolean;
  alreadySent: boolean;
  ipos: number;
  reason?: string;
}

/** Max IPO blocks in one message (a Telegram message is capped at 4096 characters). */
export const DIGEST_MAX_IPOS = 25;

/** A message is one Telegram message; the job lines and the SME part are kept inside it. */
export const DIGEST_MAX_CHARS = 4096;
/** The Notifier cuts a body at 4,000 characters without a word, so ours stays below that. */
export const DIGEST_MAX_BODY_CHARS = 3800;
/** Room for the IPO list's first line, its closing "more IPO(s)" line and the refusals' first line. */
const DIGEST_FIXED_CHARS = 600;
/** Room for one section's closing "... and N more" line. */
const DIGEST_REST_LINE_CHARS = 80;
/** The most the failed-job lines take, so the rest of the digest always has room. */
const DIGEST_MAX_JOB_CHARS = 1500;

/** The failed-job lines that fit; the ones left out are counted and returned, to be kept for the next message. */
function fitJobPart(jobLines: string[]): { lines: string[]; left: string[] } {
  if (jobLines.length === 0) return { lines: [], left: [] };
  const lines = ['Jobs that failed:'];
  let used = lines[0].length;
  for (const line of jobLines) {
    if (used + line.length + 1 > DIGEST_MAX_JOB_CHARS) break;
    used += line.length + 1;
    lines.push(line);
  }
  const left = jobLines.slice(lines.length - 1);
  if (left.length > 0) lines.push(`... and ${left.length} more failed job line(s), in the next message`);
  return { lines, left };
}

const jobEvent = (line: string, at: Date): RecordedAdminEvent => ({
  at: at.toISOString(), type: 'job-failed', ipoId: 'job', slug: 'job', status: '', field: '', detail: '', record: line,
});

export interface DigestSmeEntry {
  line: string;
  /** Saves the findings on this line as reported. Called only after an accepted message held the line. */
  accepted(): Promise<void>;
}

export interface DigestSmePart {
  /** Set when the check did not finish. */
  failure: string | null;
  entries: DigestSmeEntry[];
}

/** The SME lines that fit in `room` characters; an entry left out is not saved, so it comes again. */
function fitSmePart(part: DigestSmePart | null, room: number): { lines: string[]; listed: DigestSmeEntry[] } {
  if (!part || (!part.failure && part.entries.length === 0)) return { lines: [], listed: [] };
  const lines = ['SME category figures:', ...(part.failure ? [part.failure] : [])];
  const listed: DigestSmeEntry[] = [];
  let used = lines.join('\n').length + DIGEST_REST_LINE_CHARS;
  for (const entry of part.entries) {
    if (used + entry.line.length + 1 > room) break;
    used += entry.line.length + 1;
    lines.push(entry.line);
    listed.push(entry);
  }
  const rest = part.entries.length - listed.length;
  if (rest > 0) lines.push(`... and ${rest} more SME IPO(s), in the next message`);
  return { lines, listed };
}

interface IpoBlock {
  slug: string;
  companyName: string;
  status: string;
  nearest: string | null;
  disagreements: number;
  missing: number;
  events: Map<string, number>;
  /** Every event behind those counts, the duplicates too: what is left out if the block is not shown. */
  raw: RecordedAdminEvent[];
}

/**
 * IST day of an event time: an ISO instant from the digest store, or naive UTC text from audit_logs
 * (`2026-09-29 03:30:00`), which is read AS UTC (ist-timezone rule), never as local time.
 */
export function eventDay(at: string): string {
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(at) ? at : `${at.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 'unknown-day' : istDayIso(new Date(ms));
}

/**
 * One IPO + type + field (+ IST day) is one event even when both the digest store and the audit trail hold
 * it; the two name a field as `table.field` or bare, so only the field part is compared. Two records refused
 * on one page are two events.
 */
function eventKey(e: RecordedAdminEvent): string {
  // A refusal is a standing condition that comes back every day: one record and page is one line.
  if (isRefusal(e)) return `${e.ipoId}|${e.type}|${e.record ?? e.detail}`;
  // Each guard record is its own fact: two are never merged into one carried entry.
  if (e.type === 'admin-value-overwritten' && e.auditId) return e.auditId;
  return `${e.ipoId}|${e.type}|${e.field.split('.').pop()}|${eventDay(e.at)}|${e.record ?? ''}`;
}

const isRefusal = (e: RecordedAdminEvent): boolean => e.type === 'symbol-join-refused';

const eventLabel = (e: RecordedAdminEvent): string => `${ADMIN_EVENT_LABELS[e.type]} (${e.record ?? e.field})`;

/** The events an earlier message cut, as many as fit in `room` characters; the rest wait for the next one. */
function fitCarried(carried: RecordedAdminEvent[], room: number): { lines: string[]; listed: RecordedAdminEvent[]; left: RecordedAdminEvent[] } {
  const groups = new Map<string, RecordedAdminEvent[]>();
  for (const e of carried) groups.set(eventKey(e), [...(groups.get(eventKey(e)) ?? []), e]);
  if (groups.size === 0) return { lines: [], listed: [], left: [] };
  const lines = ['Left out of an earlier message:'];
  const listed: RecordedAdminEvent[] = [];
  const left: RecordedAdminEvent[] = [];
  let used = lines[0].length;
  let missing = 0;
  for (const group of groups.values()) {
    const e = group[0];
    const line =
      e.type === 'job-failed' && e.record
        ? e.record
        : `- ${e.companyName ?? e.slug} (${e.status}): ${eventLabel(e)} on ${eventDay(e.at)} - ${editorLink(e.slug)}`;
    if (missing === 0 && used + line.length + 1 <= room) {
      used += line.length + 1;
      lines.push(line);
      listed.push(...group);
    } else {
      missing++;
      left.push(...group);
    }
  }
  if (missing > 0) lines.push(`... and ${missing} more left-out line(s), in the next message`);
  return { lines, listed, left };
}

/** Events kept for a later message. Beyond this the oldest go, refusals first: audit_logs still holds them. */
export const DIGEST_MAX_CARRIED = 100;

/** Guard records have their own, higher cap: the audit log does not hold them, so a dropped one is never listed. */
export const DIGEST_MAX_CARRIED_OVERWRITES = 2000;

/** One saved event per line, the latest, and never more than the cap. */
function carryForward(cut: RecordedAdminEvent[]): RecordedAdminEvent[] {
  const lines = new Map<string, RecordedAdminEvent>();
  for (const e of cut) {
    const held = lines.get(eventKey(e));
    if (!held || held.at <= e.at) lines.set(eventKey(e), e);
  }
  const guard = [...lines.values()].filter((e) => e.type === 'admin-value-overwritten');
  if (guard.length > DIGEST_MAX_CARRIED_OVERWRITES) {
    logger.warn(
      { dropped: guard.length - DIGEST_MAX_CARRIED_OVERWRITES },
      'Admin digest: too many writes over admin values to list - the oldest are only in locked_write_attempts'
    );
  }
  const keptGuard = guard.sort((a, b) => a.at.localeCompare(b.at)).slice(-DIGEST_MAX_CARRIED_OVERWRITES);
  const kept = [...lines.values()].filter((e) => e.type !== 'admin-value-overwritten');
  const over = kept.length - DIGEST_MAX_CARRIED;
  if (over <= 0) return [...kept, ...keptGuard];
  const dropped = new Set(
    [...kept].sort((a, b) => Number(isRefusal(b)) - Number(isRefusal(a)) || a.at.localeCompare(b.at)).slice(0, over)
  );
  logger.warn({ dropped: over, cap: DIGEST_MAX_CARRIED }, 'Admin digest: more left-out events than are kept - the oldest are only in the audit log');
  return [...kept.filter((e) => !dropped.has(e)), ...keptGuard];
}

/**
 * Refused symbol joins come last and take only the room the IPO lines leave; the first line, with the count and
 * the page that lists them all, is always there.
 */
function refusalPart(refusals: RecordedAdminEvent[][], room: number): { lines: string[]; omitted: RecordedAdminEvent[] } {
  if (refusals.length === 0) return { lines: [], omitted: [] };
  const lines = [`Not joined by symbol, check for a second page (${refusals.length}): ${publicBaseUrl()}/admin/audit`];
  const omitted: RecordedAdminEvent[] = [];
  let used = lines[0].length + DIGEST_REST_LINE_CHARS;
  for (const group of refusals) {
    const e = group[group.length - 1];
    const line = `- ${e.record ?? e.detail} not joined to ${e.companyName ?? e.slug} (${e.status}), ${eventDay(e.at)} - ${editorLink(e.slug)}`;
    if (omitted.length === 0 && used + line.length + 1 <= room) {
      used += line.length + 1;
      lines.push(line);
    } else {
      omitted.push(...group);
    }
  }
  const unshown = refusals.length - (lines.length - 1);
  if (unshown > 0) lines.push(`... and ${unshown} more not shown here, in the next message`);
  return { lines, omitted };
}

/** Pure: the digest's title and body, grouped by IPO, live first. */
export function buildAdminDigest(
  counts: QueueCountRow[],
  events: RecordedAdminEvent[],
  opts: { env: string; day: string; windowLabel?: string; maxListChars?: number; maxBodyChars?: number }
): { title: string; body: string; ipos: number; omitted: RecordedAdminEvent[] } {
  const blocks = new Map<string, IpoBlock>();
  const blockFor = (slug: string, companyName: string, status: string, nearest: string | null): IpoBlock => {
    let b = blocks.get(slug);
    if (!b) {
      b = { slug, companyName, status, nearest, disagreements: 0, missing: 0, events: new Map(), raw: [] };
      blocks.set(slug, b);
    }
    return b;
  };
  for (const c of counts) {
    if (c.disagreements + c.missing === 0) continue;
    const b = blockFor(c.slug, c.companyName, c.status, c.nearest);
    b.disagreements += c.disagreements;
    b.missing += c.missing;
  }
  const seen = new Set<string>();
  const refusals = new Map<string, RecordedAdminEvent[]>();
  for (const e of events) {
    if (isRefusal(e)) {
      refusals.set(eventKey(e), [...(refusals.get(eventKey(e)) ?? []), e]);
      continue;
    }
    const b = blockFor(e.slug, e.companyName ?? e.slug, e.status, null);
    b.raw.push(e);
    const k = eventKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    const label = eventLabel(e);
    b.events.set(label, (b.events.get(label) ?? 0) + 1);
  }
  const ordered = [...blocks.values()].sort((a, b) => {
    const la = isLiveForDigest(a.status) ? 0 : 1;
    const lb = isLiveForDigest(b.status) ? 0 : 1;
    if (la !== lb) return la - lb;
    if (la === 0 && a.nearest !== b.nearest) {
      if (a.nearest === null) return 1;
      if (b.nearest === null) return -1;
      return a.nearest < b.nearest ? -1 : 1;
    }
    if (la === 1 && a.nearest !== b.nearest) {
      // Listed and other IPOs: newest first (OD-136).
      if (a.nearest === null) return 1;
      if (b.nearest === null) return -1;
      return a.nearest > b.nearest ? -1 : 1;
    }
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
  });
  const totalDis = ordered.reduce((s, b) => s + b.disagreements, 0);
  const totalMiss = ordered.reduce((s, b) => s + b.missing, 0);
  const totalEvents = ordered.reduce((s, b) => s + [...b.events.values()].reduce((x, y) => x + y, 0), 0);
  const liveCount = ordered.filter((b) => isLiveForDigest(b.status)).length;
  const lines: string[] = [
    `${ordered.length} IPO(s) need attention (${liveCount} live): ${totalDis} disagreement(s), ${totalMiss} missing value(s), ${totalEvents} event(s) ${opts.windowLabel ?? 'in the last 24 h'}.`,
  ];
  let listChars = 0;
  let shown = 0;
  for (const b of ordered.slice(0, DIGEST_MAX_IPOS)) {
    const parts: string[] = [];
    if (b.disagreements) parts.push(`${b.disagreements} disagreement(s)`);
    if (b.missing) parts.push(`${b.missing} missing`);
    for (const [label, n] of b.events) parts.push(`${label} x${n}`);
    const line = `- ${b.companyName} (${b.status}): ${parts.join('; ')} - ${editorLink(b.slug)}`;
    listChars += line.length + 1;
    if (opts.maxListChars !== undefined && listChars > opts.maxListChars) break;
    lines.push(line);
    shown++;
  }
  const rest = ordered.slice(shown);
  if (rest.length > 0) {
    const events = rest.reduce((s, b) => s + [...b.events.values()].reduce((x, y) => x + y, 0), 0);
    const next = events > 0 ? ` not shown, ${events} event line(s) of theirs come in the next message` : '';
    lines.push(`... and ${rest.length} more IPO(s)${next}; full list: ${publicBaseUrl()}/admin/conflicts`);
  }
  const refused = refusalPart([...refusals.values()], (opts.maxBodyChars ?? Infinity) - lines.join('\n').length - 1);
  lines.push(...refused.lines);
  return {
    title: `[${opts.env}] Admin digest ${opts.day}: ${ordered.length} IPO(s), ${liveCount} live`,
    body: lines.join('\n'),
    ipos: ordered.length,
    omitted: [...rest.flatMap((b) => b.raw), ...refused.omitted],
  };
}

/**
 * Called at the end of every data wake. Sends the day's digest once, at the first wake at or after
 * 09:00 IST; the claim is written only after the Notifier accepted it. An empty digest (nothing open,
 * no event) is still sent: a silent day and a broken digest must not look the same.
 */
export async function runAdminDigest(deps: AdminDigestDeps): Promise<AdminDigestResult> {
  const now = deps.now ?? new Date();
  const env = deps.env ?? process.env.DEPLOY_SLOT ?? 'unknown-env';
  const day = istDayIso(now);
  const key = `admin-digest:${env}:${day}`;
  const base = { day, key, sent: false, alreadySent: false, ipos: 0 };
  if (istMinuteOfDay(now) < ADMIN_DIGEST_TIME_IST_MINUTES) return { ...base, due: false };
  if (await deps.isClaimed(key)) return { ...base, due: true, alreadySent: true };
  // The window starts at the last digest the Notifier accepted, so a late send (a Notifier outage, a
  // missed wake) never drops the events between the two; the first digest ever looks back 24 h.
  let last: Date | null = null;
  try {
    last = deps.lastSentAt ? await deps.lastSentAt() : null;
  } catch (err) {
    logger.warn({ reason: err instanceof Error ? err.message : String(err) }, 'Admin digest: last-sent read failed - using 24 h');
  }
  const since = last && last.getTime() < now.getTime() ? last : new Date(now.getTime() - DAY_MS);
  const auditSince = new Date(since.getTime() - DIGEST_AUDIT_OVERLAP_MS);
  const [counts, storeEvents, auditEvents, alreadyListed] = await Promise.all([
    deps.loadQueueCounts(),
    deps.loadEvents(since),
    deps.loadAuditEvents ? deps.loadAuditEvents(auditSince) : Promise.resolve([] as RecordedAdminEvent[]),
    readSentAuditIds(deps),
  ]);
  const seen = new Set<string>();
  const freshAudit = auditEvents.filter((e) => {
    if (!e.auditId) return true;
    if (alreadyListed.has(e.auditId) || seen.has(e.auditId)) return false;
    seen.add(e.auditId);
    return true;
  });
  const carried = deps.loadCarried ? await deps.loadCarried() : [];
  const carriedIds = new Set(carried.flatMap((e) => (e.auditId ? [e.auditId] : [])));
  // Saved refusals go first among the refusals: the longest waiting are listed before today's repeats.
  const events = [...carried.filter(isRefusal), ...storeEvents, ...freshAudit.filter((e) => !e.auditId || !carriedIds.has(e.auditId))];
  const jobRead = deps.loadJobFailureLines ? await deps.loadJobFailureLines(since, now) : [];
  const jobs = Array.isArray(jobRead) ? { lines: jobRead, incomplete: false, accepted: async () => {} } : jobRead;
  const jobLines = jobs.lines;
  const jobPart = fitJobPart(jobLines);
  const holdingLines = deps.loadHoldingLines ? await deps.loadHoldingLines(now) : [];
  // Requirement 8.2: writes over admin values have their own part, so the IPO list's limits never hide them.
  const isOverwrite = (e: RecordedAdminEvent): boolean => e.type === 'admin-value-overwritten';
  const overwrites = [...carried.filter(isOverwrite), ...events.filter(isOverwrite)];
  const overwritePart = fitOverwritePart(overwrites, (slug) => editorLink(slug));
  const room = DIGEST_MAX_BODY_CHARS - DIGEST_FIXED_CHARS - [...jobPart.lines, ...holdingLines, ...overwritePart.lines].join('\n').length;
  const smePart = deps.loadSmePart ? await deps.loadSmePart(now) : null;
  // The SME heading, its failure line and its closing line are printed whatever room is left.
  const smeFixed = smePart ? fitSmePart(smePart, 0).lines.join('\n').length + DIGEST_REST_LINE_CHARS : 0;
  const earlier = fitCarried(carried.filter((e) => !isRefusal(e) && !isOverwrite(e)), room - smeFixed - DIGEST_REST_LINE_CHARS);
  const sme = fitSmePart(smePart, room - earlier.lines.join('\n').length);
  const top = [...jobPart.lines, ...holdingLines, ...overwritePart.lines, ...earlier.lines, ...sme.lines];
  const before = top.join('\n');
  const digest = buildAdminDigest(counts, events.filter((e) => !isOverwrite(e)), {
    env,
    day,
    windowLabel: last ? `since the last digest (${since.toISOString()})` : undefined,
    // A line past the channel's limit is cut or refused there, after it was counted as sent.
    maxListChars: DIGEST_MAX_BODY_CHARS - DIGEST_FIXED_CHARS - before.length,
    maxBodyChars: DIGEST_MAX_BODY_CHARS - before.length - 1,
  });
  // Ahead of the IPO list: if the channel cuts a long message, it cuts the end.
  const body = [...top, digest.body].join('\n');
  const failed = jobs.incomplete ? ', job check incomplete' : jobLines.length === 0 ? '' : `, ${jobLines.length} job(s) failed`;
  const overwritten = overwrites.length === 0 ? '' : `, ${overwrites.length} write(s) over admin values`;
  const title = `${digest.title}${failed}${overwritten}`;
  // P1 and no `type`: the Notifier queues P2 into its own digest, which prints titles only, and it keeps the
  // channels a type was first seen with. It answers before Telegram does, so a later refusal is not seen here.
  const out = await deps.send('P1', title, { body, dedupeKey: key });
  if (!out.sent) {
    logger.warn({ key, reason: out.reason }, 'Admin digest NOT sent - will retry on the next data wake');
    return { ...base, due: true, ipos: digest.ipos, reason: out.reason ?? 'unknown' };
  }
  try {
    await deps.claim(key);
    // Saved before the window moves: if this write fails the next digest reads the same window again.
    // Job lines first: they are listed first in the next message.
    const cut = [...jobPart.left.map((line) => jobEvent(line, now)), ...overwritePart.left, ...earlier.left, ...digest.omitted];
    if (deps.saveCarried) await deps.saveCarried(carryForward(cut));
    // Before the window moves: if this write fails the next digest reads the same window again.
    await jobs.accepted();
    if (deps.markSent) await deps.markSent(now);
    const cutIds = new Set(cut.map((e) => e.auditId));
    if (deps.markSentAuditIds) await deps.markSentAuditIds([...seen].filter((id) => !cutIds.has(id)));
  } catch (err) {
    logger.warn({ key, reason: err instanceof Error ? err.message : String(err) }, 'Admin digest sent, but its claim / last-sent write FAILED - the Notifier dedupeKey guards a repeat');
  }
  for (const entry of sme.listed) {
    try {
      await entry.accepted();
    } catch (err) {
      logger.warn({ key, reason: err instanceof Error ? err.message : String(err) }, 'SME category finding sent, but not saved as reported - it will be sent again');
    }
  }
  logger.info({ key, ipos: digest.ipos }, 'Admin digest sent (OD-112)');
  return { ...base, due: true, sent: true, ipos: digest.ipos };
}

/**
 * #1312 item 1: how far before the window start the audit read reaches. Covers the app-clock vs DB-clock
 * gap (about 0.3 s measured) and a transaction that commits after its timestamp; rows the previous
 * digest listed are dropped by audit id, so the overlap never repeats a line.
 */
export const DIGEST_AUDIT_OVERLAP_MS = 5 * 60_000;

async function readSentAuditIds(deps: AdminDigestDeps): Promise<Set<string>> {
  if (!deps.sentAuditIds) return new Set();
  try {
    return await deps.sentAuditIds();
  } catch (err) {
    logger.warn({ reason: err instanceof Error ? err.message : String(err) }, 'Admin digest: sent-audit-id read failed - the overlap may repeat a line (never drops one)');
    return new Set();
  }
}

export const digestSentAuditIdsKey = (env: string): string => `admin-digest-sent-audit-ids:${env}`;

/** Redis-backed list of the audit ids the last accepted digest listed (replaced on every send). */
export function redisSentAuditIds(
  redis: { get(key: string): Promise<string | null>; set(...args: unknown[]): Promise<unknown> },
  env: string,
  ttlSeconds = 7 * 86_400
) {
  const key = digestSentAuditIdsKey(env);
  return {
    get: async (): Promise<Set<string>> => {
      const v = await redis.get(key);
      if (!v) return new Set();
      const parsed: unknown = JSON.parse(v);
      if (!Array.isArray(parsed)) throw new Error(`${key} is not a JSON array`);
      return new Set(parsed.map(String));
    },
    set: async (ids: string[]): Promise<void> => {
      await redis.set(key, JSON.stringify(ids), 'EX', ttlSeconds);
    },
  };
}

export const digestCarriedKey = (env: string): string => `admin-digest-carried:${env}`;

/** Redis-backed list of the events cut from the last accepted digest (replaced on every send). */
export function redisCarriedEvents(
  redis: { get(key: string): Promise<string | null>; set(...args: unknown[]): Promise<unknown> },
  env: string,
  ttlSeconds = 30 * 86_400
) {
  const key = digestCarriedKey(env);
  return {
    get: async (): Promise<RecordedAdminEvent[]> => {
      const v = await redis.get(key);
      if (!v) return [];
      try {
        return JSON.parse(v) as RecordedAdminEvent[];
      } catch (err) {
        // Unreadable for good: throwing here would stop every later digest.
        logger.error({ key, reason: err instanceof Error ? err.message : String(err) }, 'Admin digest: the left-out events are unreadable and are lost');
        return [];
      }
    },
    set: async (events: RecordedAdminEvent[]): Promise<void> => {
      await redis.set(key, JSON.stringify(events), 'EX', ttlSeconds);
    },
  };
}

type Db = { execute(q: ReturnType<typeof sql>): Promise<unknown> };

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  return (result as { rows?: Array<Record<string, unknown>> }).rows ?? [];
}

/**
 * Per-IPO open counts: unresolved disagreements (OD-75 admin-only reasons and F-181 bookkeeping fields
 * excluded, as the queue does) and plan rows in NOT_AVAILABLE_YET / CHECK_FAILED / EXHAUSTED.
 *
 * TODO(admin-queue SSOT): the exact queue is web/lib/repositories/admin-queue-page-repository.ts
 * (queueCte), which also drops admin-held fields, classifies conflicts by the JS rule check
 * (ruleFilterFor) and adds values the shared field check refuses. The scraper cannot import web/, so
 * these counts can be a little higher than /admin/conflicts; move queueCte into @ipodhan/shared to make
 * them identical.
 */
export function dbQueueCountsLoader(db: Db) {
  return async (): Promise<QueueCountRow[]> => {
    const od75 = `{${ADMIN_ONLY_CONFLICT_REASONS.map((x) => `"${x}"`).join(',')}}`;
    const bookkeeping = `{${WRITER_BOOKKEEPING_FIELDS.map((x) => `"${x}"`).join(',')}}`;
    const result = await db.execute(sql`
      WITH d AS (
        SELECT c.ipo_id, count(*)::int AS n FROM data_conflicts c
         WHERE c.resolved_at IS NULL AND c.source1::text <> c.source2::text
           AND (c.resolution_reason IS NULL OR NOT (c.resolution_reason = ANY(${od75}::text[])))
           AND NOT (c.field_name = ANY(${bookkeeping}::text[]))
         GROUP BY c.ipo_id),
      m AS (
        SELECT p.ipo_id, count(*)::int AS n FROM ipo_field_plan p
         WHERE p.state IN ('NOT_AVAILABLE_YET', 'CHECK_FAILED', 'EXHAUSTED')
         GROUP BY p.ipo_id)
      SELECT i.id::text AS ipo_id, i.slug, i.company_name, i.status::text AS status,
             (CASE i.status WHEN 'UPCOMING' THEN coalesce(i.open_date, i.close_date)
                            WHEN 'OPEN' THEN coalesce(i.close_date, i.open_date)
                            WHEN 'CLOSED' THEN coalesce(i.listing_date, i.close_date)
                            ELSE coalesce(i.listing_date, i.close_date) END)::text AS nearest,
             coalesce(d.n, 0) AS disagreements, coalesce(m.n, 0) AS missing
        FROM ipos i LEFT JOIN d ON d.ipo_id = i.id LEFT JOIN m ON m.ipo_id = i.id
       WHERE d.n IS NOT NULL OR m.n IS NOT NULL
    `);
    return rowsOf(result).map((r) => ({
      ipoId: String(r.ipo_id),
      slug: String(r.slug),
      companyName: (r.company_name as string | null) ?? String(r.slug),
      status: String(r.status),
      nearest: (r.nearest as string | null) ?? null,
      disagreements: Number(r.disagreements ?? 0),
      missing: Number(r.missing ?? 0),
    }));
  };
}

/** What the digest line names for an audit row: the incoming record, with the two dates where a date is in question. */
function auditRecordLabel(r: Record<string, unknown>): string | undefined {
  const name = (r.record_name as string | null) ?? undefined;
  if (r.action_type === SYMBOL_JOIN_REFUSED_ACTION) return name;
  if (r.action_type === CLOSE_DATE_NOTICE_ACTION) return `${name}: ${String(r.new_value)}, the page had ${String(r.old_value)}`;
  return undefined;
}

/** admin-relevant audit rows since `since` (bound as an ISO string: audit_logs.timestamp is naive UTC). */
export function dbAuditEventsLoader(db: Db) {
  return async (since: Date): Promise<RecordedAdminEvent[]> => {
    const actions = Object.keys(DIGEST_AUDIT_ACTIONS);
    if (actions.length === 0) return [];
    const list = `{${actions.map((x) => `"${x}"`).join(',')}}`;
    const result = await db.execute(sql`
      SELECT a.id::text AS audit_id, a.timestamp::text AS at, a.action_type, a.ipo_id::text AS ipo_id, a.table_name, a.field_name,
             a.old_value, a.new_value, a.details->'incoming'->>'companyName' AS record_name, i.slug, i.company_name, i.status::text AS status
        FROM audit_logs a JOIN ipos i ON i.id = a.ipo_id
       WHERE a.action_type = ANY(${list}::text[]) AND a.timestamp >= ${since.toISOString()}::timestamp
    `);
    return rowsOf(result).map((r) => ({
      at: String(r.at),
      type: DIGEST_AUDIT_ACTIONS[String(r.action_type)],
      ipoId: String(r.ipo_id),
      slug: String(r.slug),
      status: String(r.status),
      field: r.table_name ? `${String(r.table_name)}.${String(r.field_name ?? '')}` : String(r.field_name ?? ''),
      detail: `${String(r.old_value ?? '')} -> ${String(r.new_value ?? '')}`,
      companyName: (r.company_name as string | null) ?? undefined,
      auditId: String(r.audit_id),
      record: auditRecordLabel(r),
    }));
  };
}

// ------------------------------------------------ instant emitter: new disagreements

/** One data_conflicts row created since the last scan, joined to its IPO. */
export interface NewConflictRow {
  conflictId: string;
  ipoId: string;
  slug: string;
  companyName: string | null;
  status: string;
  tableName: string;
  fieldName: string;
  source1: string;
  value1: string | null;
  source2: string;
  value2: string | null;
  /** Set on an OD-90 corrigendum suggestion: the newer document the value was read from. */
  documentId: string | null;
  /** detected_at as naive UTC text (reset by every upsertConflict refresh); informational. */
  detectedAt?: string;
}

/** No mark and no digest send on record: look back this far (two data wakes). */
export const NEW_CONFLICT_FIRST_LOOKBACK_MS = 60 * 60_000;

/**
 * The scan rereads this far BEFORE its mark. A writer stamps detected_at from its own clock when its
 * statement runs, and commits later; a row stamped just before a mark but committed after that scan
 * would otherwise never be read. The per-conflict pair hash absorbs every repeat the overlap causes.
 */
export const NEW_CONFLICT_OVERLAP_MS = 15 * 60_000;

/**
 * The identity of a disagreement: the two sources and their two values (plus the document for an OD-90
 * suggestion). A row refreshed in place with the same pair is the same disagreement; any change is new.
 * null and '' hash differently (an empty value and a missing one are different facts).
 */
export function conflictPairHash(r: Pick<NewConflictRow, 'source1' | 'value1' | 'source2' | 'value2' | 'documentId'>): string {
  // Order-independent: consolidation writes the INCOMING source as source2, so three sources taking turns
  // refreshing one row would flip the order every wake and record a new event each time (#1288).
  const sides = [
    [r.source1, r.value1],
    [r.source2, r.value2],
  ].sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
  return createHash('sha256')
    .update(JSON.stringify([sides, r.documentId]))
    .digest('hex')
    .slice(0, 16);
}

export interface NewDisagreementScanDeps {
  now?: Date;
  /** Open real-disagreement rows whose detected_at is at or after `since`. */
  loadNewConflicts(since: Date): Promise<NewConflictRow[]>;
  /** The scan's high-water mark (never expires). */
  getMark(): Promise<Date | null>;
  setMark(at: Date): Promise<void>;
  /** The value-pair hash last alerted for a conflict row (null: never alerted). */
  getPairHash(conflictId: string): Promise<string | null>;
  setPairHash(conflictId: string, hash: string): Promise<void>;
  /** Fallback start when the mark is missing: the last digest the Notifier accepted. */
  getLastDigestAt?(): Promise<Date | null>;
  /** Passed through to sendAdminInstant (tests); production uses its default deps. */
  alert?: AdminAlertDeps;
}

export interface NewDisagreementScanResult {
  scanned: number;
  /** Rows re-read (refresh or overlap) whose value pair was already alerted: nothing sent. */
  unchanged: number;
  outcomes: Record<AdminInstantOutcome['outcome'], number>;
  markAdvanced: boolean;
}

/**
 * The instant emitter for §9.2 item 16's "a new real disagreement" and "a newer document disagrees
 * with an admin value".
 *
 * A NEW DISAGREEMENT IS A NEW VALUE PAIR, NOT A NEW ROW. Most disagreements arrive through
 * DataConflictsRepository.upsertConflict, which updates the open row for the field IN PLACE (new
 * sources and values, detected_at reset) and never moves created_at; logConflict inserts with
 * detected_at, and the OD-90 corrigendum insert takes detected_at's default. So the scan reads rows by
 * detected_at (from the mark minus NEW_CONFLICT_OVERLAP_MS), and each row is compared with the pair
 * hash last alerted for that conflict id: a changed or first-seen pair is one event, an unchanged
 * refresh is nothing.
 *
 * An event goes through sendAdminInstant: UPCOMING/OPEN within the wake cap -> one instant alert (one
 * per IPO, type and IST day, item 25); over the cap, not live, or the day's instant already used -> one
 * digest entry. The pair hash is stored only after the event reached the owner or the digest store, so
 * a Notifier outage leaves it unstored and the mark unadvanced, and the next wake retries.
 *
 * It reads rows every writer path has already committed, so it runs outside every write transaction
 * and a rolled-back write can never alert. A corrigendum suggestion (document_id set) whose stored
 * value is ADMIN is `newer-document-disagrees`; every other row is `new-disagreement`.
 */
export async function scanNewDisagreements(deps: NewDisagreementScanDeps): Promise<NewDisagreementScanResult> {
  const now = deps.now ?? new Date();
  const mark = await deps.getMark();
  let since: Date;
  if (mark) {
    since = new Date(mark.getTime() - NEW_CONFLICT_OVERLAP_MS);
  } else {
    let last: Date | null = null;
    try {
      last = deps.getLastDigestAt ? await deps.getLastDigestAt() : null;
    } catch (err) {
      logger.warn({ reason: err instanceof Error ? err.message : String(err) }, 'Admin instant scan: last-digest read failed - using 60 min');
    }
    since = last && last.getTime() < now.getTime() ? last : new Date(now.getTime() - NEW_CONFLICT_FIRST_LOOKBACK_MS);
  }
  const rows = await deps.loadNewConflicts(since);
  const outcomes: Record<AdminInstantOutcome['outcome'], number> = { sent: 0, 'already-sent': 0, unsent: 0, capped: 0, digest: 0 };
  let unchanged = 0;
  for (const r of rows) {
    const hash = conflictPairHash(r);
    if ((await deps.getPairHash(r.conflictId)) === hash) {
      unchanged++;
      // Restart the stored hash's TTL: an unchanged long-standing pair must not re-alert when it lapses (#1288).
      try {
        await deps.setPairHash(r.conflictId, hash);
      } catch (err) {
        logger.warn({ conflictId: r.conflictId, reason: err instanceof Error ? err.message : String(err) }, 'Admin instant scan: pair-hash TTL refresh FAILED');
      }
      continue;
    }
    const newerDocument = r.documentId !== null && r.source1 === 'ADMIN';
    const event: AdminInstantEvent = {
      type: newerDocument ? 'newer-document-disagrees' : 'new-disagreement',
      ipoId: r.ipoId,
      slug: r.slug,
      status: r.status,
      field: `${r.tableName}.${r.fieldName}`,
      detail: newerDocument
        ? `admin value ${r.value1 ?? '(empty)'}; a newer document says ${r.value2 ?? '(no value, see its quote)'}`
        : `${r.source1} ${r.value1 ?? '(empty)'} vs ${r.source2} ${r.value2 ?? '(empty)'}`,
      companyName: r.companyName ?? undefined,
    };
    const out = await sendAdminInstant(event, deps.alert, { digestIfAlreadySent: true });
    outcomes[out.outcome]++;
    if (out.outcome === 'unsent') continue;
    try {
      await deps.setPairHash(r.conflictId, hash);
    } catch (err) {
      // The event reached the owner or the digest; a lost hash only risks one repeat next wake.
      logger.warn({ conflictId: r.conflictId, reason: err instanceof Error ? err.message : String(err) }, 'Admin instant scan: pair-hash write FAILED');
    }
  }
  const markAdvanced = outcomes.unsent === 0;
  if (markAdvanced) await deps.setMark(now);
  return { scanned: rows.length, unchanged, outcomes, markAdvanced };
}

/** A conflict's last alerted pair lives this long (data_conflicts rows are pruned well before). */
export const CONFLICT_PAIR_TTL_SECONDS = 90 * 86_400;

export const conflictPairKey = (env: string, conflictId: string): string => `admin-conflict-pair:${env}:${conflictId}`;

/** Redis-backed per-conflict pair hashes. */
export function redisConflictPairs(redis: { get(key: string): Promise<string | null>; set(...args: unknown[]): Promise<unknown> }, env: string) {
  return {
    get: async (conflictId: string): Promise<string | null> => redis.get(conflictPairKey(env, conflictId)),
    set: async (conflictId: string, hash: string): Promise<void> => {
      await redis.set(conflictPairKey(env, conflictId), hash, 'EX', CONFLICT_PAIR_TTL_SECONDS);
    },
  };
}

/**
 * Redis-backed timestamps (the scan mark, the last digest send), one key each. `ttlSeconds` null writes
 * no expiry: the scan mark must never lapse (a lapsed mark silently narrows the next scan).
 */
export function redisTimestamp(
  redis: { get(key: string): Promise<string | null>; set(...args: unknown[]): Promise<unknown> },
  key: string,
  ttlSeconds: number | null = 7 * 86_400
) {
  return {
    get: async (): Promise<Date | null> => {
      const v = await redis.get(key);
      const ms = v ? Date.parse(v) : NaN;
      return Number.isNaN(ms) ? null : new Date(ms);
    },
    set: async (at: Date): Promise<void> => {
      if (ttlSeconds === null) await redis.set(key, at.toISOString());
      else await redis.set(key, at.toISOString(), 'EX', ttlSeconds);
    },
  };
}

export const newConflictMarkKey = (env: string): string => `admin-new-conflict-mark:${env}`;
export const digestLastSentKey = (env: string): string => `admin-digest-last-sent:${env}`;

/**
 * data_conflicts rows DETECTED since `since` that are real disagreements the admin must see: open,
 * two different sources (or an OD-90 corrigendum suggestion, which may carry the same label twice),
 * not an OD-75 admin-only record, not a writer bookkeeping field (F-181). detected_at, not created_at:
 * upsertConflict refreshes an open row in place and resets only detected_at. detected_at is a naive
 * `timestamp` holding UTC (drizzle writes new Date() as an ISO string; the pool runs timezone=UTC), and
 * this raw sql template binds `since` as an ISO string (ist-timezone rule: raw parameters take strings).
 */
export function dbNewConflictsLoader(db: Db) {
  return async (since: Date): Promise<NewConflictRow[]> => {
    const od75 = `{${ADMIN_ONLY_CONFLICT_REASONS.map((x) => `"${x}"`).join(',')}}`;
    const bookkeeping = `{${WRITER_BOOKKEEPING_FIELDS.map((x) => `"${x}"`).join(',')}}`;
    const result = await db.execute(sql`
      SELECT c.id::text AS conflict_id, c.ipo_id::text AS ipo_id, i.slug, i.company_name, i.status::text AS status,
             c.table_name, c.field_name, c.source1::text AS source1, c.value1, c.source2::text AS source2, c.value2,
             c.document_id::text AS document_id, c.detected_at::text AS detected_at
        FROM data_conflicts c JOIN ipos i ON i.id = c.ipo_id
       WHERE c.resolved_at IS NULL
         AND c.detected_at >= ${since.toISOString()}::timestamp
         AND (c.source1::text <> c.source2::text OR c.document_id IS NOT NULL)
         AND (c.resolution_reason IS NULL OR NOT (c.resolution_reason = ANY(${od75}::text[])))
         AND NOT (c.field_name = ANY(${bookkeeping}::text[]))
       ORDER BY c.detected_at, c.id
    `);
    return rowsOf(result).map((r) => ({
      conflictId: String(r.conflict_id),
      ipoId: String(r.ipo_id),
      slug: String(r.slug),
      companyName: (r.company_name as string | null) ?? null,
      status: String(r.status),
      tableName: String(r.table_name),
      fieldName: String(r.field_name),
      source1: String(r.source1),
      value1: (r.value1 as string | null) ?? null,
      source2: String(r.source2),
      value2: (r.value2 as string | null) ?? null,
      documentId: (r.document_id as string | null) ?? null,
      detectedAt: String(r.detected_at),
    }));
  };
}

// ---------------------------------------------------------------- relaunch clear (OD-120, §9.2 item 27)

/** The re-apply link for one cleared value: an admin-only page that re-applies it after one confirm. */
export function relaunchReapplyLink(auditId: string, baseUrl = publicBaseUrl()): string {
  return `${baseUrl.replace(/\/$/, '')}/api/admin/relaunch-reapply?audit=${encodeURIComponent(auditId)}`;
}

export function relaunchClearedKey(env: string, ipoId: string, documentId: string): string {
  return `admin-relaunch-cleared:${env}:${ipoId}:${documentId}`;
}

/** Pure: the ONE alert for a relaunch clear, listing each cleared value with its re-apply link (item 28(c) wording). */
export function buildRelaunchClearedAlert(summary: RelaunchClearSummary, opts: { env: string; baseUrl?: string }): { title: string; body: string } {
  const base = opts.baseUrl ?? publicBaseUrl();
  const lines = summary.cleared.map((c) => {
    if (c.list) {
      const rows = (() => {
        try {
          return (JSON.parse(c.oldValue ?? '[]') as unknown[]).length;
        } catch {
          return 0;
        }
      })();
      return `- your list ${c.list} (${rows} row(s)) is no longer held; the new filing's list will replace it
  Edit the list: ${editorLink(summary.slug, undefined, base)}`;
    }
    const field = `${c.tableName}.${c.fieldName}`;
    const says = c.newFilingValue ?? 'nothing for it (not stated)';
    const what = c.adminEmpty ? `you had blanked ${field}; the new filing says ${says}` : `${field}: you had ${c.oldValue ?? '(empty)'}; the new filing says ${says}`;
    return `- ${what}\n  Re-apply: ${relaunchReapplyLink(c.auditId, base)}`;
  });
  return {
    title: `[${opts.env}] ${ADMIN_EVENT_LABELS['relaunch-cleared']}: ${summary.companyName} (${summary.cleared.length})`,
    body:
      `${summary.companyName} (${summary.slug}) was POSTPONED and its relaunch filing (${summary.documentType}) arrived, so ` +
      `${summary.cleared.length} admin value(s) on document fields were cleared (OD-120). Re-apply any that are still true:\n` +
      `${lines.join('\n')}\nEdit: ${editorLink(summary.slug, undefined, base)}`,
  };
}

export type RelaunchAlertDeps = Pick<AdminAlertDeps, 'env' | 'isClaimed' | 'claim' | 'send' | 'record'> & { baseUrl?: string; now?: Date };

/**
 * Sends the relaunch-clear alert once per IPO and relaunch document (claim after the Notifier accepts,
 * OD-93). Never throws. A failed send is recorded for the 09:00 IST digest so it is never lost; the
 * audit rows also reach the digest through DIGEST_AUDIT_ACTIONS.
 */
export async function sendRelaunchClearedAlert(summary: RelaunchClearSummary, deps?: RelaunchAlertDeps): Promise<AdminInstantOutcome> {
  if (summary.cleared.length === 0) return { outcome: 'digest' };
  let d: RelaunchAlertDeps;
  try {
    d = deps ?? (await defaultDeps());
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn({ slug: summary.slug, reason }, 'Relaunch-clear alert: dependencies unavailable - not sent (audit rows reach the digest)');
    return { outcome: 'unsent', key: '', reason };
  }
  const env = d.env ?? process.env.DEPLOY_SLOT ?? 'unknown-env';
  const key = relaunchClearedKey(env, summary.ipoId, summary.documentId);
  try {
    if (await d.isClaimed(key)) return { outcome: 'already-sent', key };
    const { title, body } = buildRelaunchClearedAlert(summary, { env, baseUrl: d.baseUrl });
    const out = await d.send('P2', title, { body, type: 'admin-relaunch-cleared', dedupeKey: key });
    if (!out.sent) {
      const reason = out.reason ?? 'unknown';
      await d.record({
        at: (d.now ?? new Date()).toISOString(),
        type: 'relaunch-cleared',
        ipoId: summary.ipoId,
        slug: summary.slug,
        status: summary.status,
        field: summary.cleared.map((c) => `${c.tableName}.${c.fieldName}`).join(', '),
        detail: body,
        companyName: summary.companyName,
      });
      logger.warn({ key, reason }, 'Relaunch-clear alert NOT sent - recorded for the digest');
      return { outcome: 'unsent', key, reason };
    }
    try {
      await d.claim(key);
    } catch (err) {
      logger.warn({ key, reason: err instanceof Error ? err.message : String(err) }, 'Relaunch-clear alert sent, but its claim write FAILED - the Notifier dedupeKey guards a repeat');
    }
    logger.info({ key, cleared: summary.cleared.length }, 'Relaunch-clear alert sent (OD-120)');
    return { outcome: 'sent', key };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn({ key, reason }, 'Relaunch-clear alert failed (non-fatal)');
    return { outcome: 'unsent', key, reason };
  }
}
