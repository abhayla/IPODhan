// #663: two invariants nothing checks today.
//
// Before PR #660, pm2's `--cron-restart` both bounded AND woke the scraper —
// a scraper that stopped restarting was visible in `pm2 status`. After #660
// the wake lives in the deploying user's crontab, outside pm2 entirely; pm2
// keeps `--no-autorestart` and merely holds the process, so `pm2 status` can
// no longer tell whether the wake is alive — a scraper that is never woken
// shows an app that exited cleanly, which is exactly what `--no-autorestart`
// is SUPPOSED to look like.
//
// `scripts/ops/wake-delta.mjs` reads the SAME log this file's freshness
// check reads, but it is a session/ssh TICK tool a human or Fable runs by
// hand — it has never run unattended, and it only diffs FAILURE lines
// (wake-failed / ceiling-tripped) against the previous run's state. It
// cannot see the crontab line at all, and a cron line that stops firing
// entirely produces NO new failure line ever — `wake-delta.mjs` would read
// that as "no wake failures" forever, which is precisely the silent-success
// shape this issue is about. These two checks are the nightly-floor
// equivalent: they run for real on the box via cron (same convention as
// `checkH`'s pm2 checks in `audit-detection-floor.mjs`), and they check the
// crontab and the log FILE directly rather than diffing a state file.
//
// Both predicates are PURE — crontab text / a parsed timestamp in, a
// violation string or null out — so they are unit-testable against fixture
// crontab text and log lines without ssh, a box, or a live cron.

/** IST crontab cadence per slot, verbatim from scripts/deploy-linux.sh's SCRAPER_CRON defaults. */
export const SCRAPER_WAKE_CADENCE_BY_SLOT = { prod: '*/30 * * * *', staging: '15,45 * * * *' };

/** The data wake fires every 30 minutes on both slots (offset, never simultaneous — W-178). */
export const SCRAPER_WAKE_CADENCE_MINUTES = 30;

/**
 * A wake that fires exactly on cadence should never be older than the
 * cadence itself; the slack absorbs a slow cycle, a delayed cron tick, or a
 * `wake-skipped` line landing a few seconds late — not a genuinely missed
 * wake.
 */
export const SCRAPER_WAKE_FRESHNESS_SLACK_MINUTES = 15;

/**
 * #707: a stale lock (2h05m TTL), a hung run, or any other cause holding the
 * lock all produce the SAME visible shape at the tail of the wake log — a run
 * of consecutive `wake-skipped` lines. One skip is the lock working as
 * designed (two cycles legitimately overlapped); a RUN of them across
 * multiple wakes means the lock has not cleared for longer than one wake
 * interval. The wake fires every SCRAPER_WAKE_CADENCE_MINUTES (30) minutes,
 * so N=3 spans ~90 minutes — comfortably more than one interval, so a single
 * overlap never trips it, but a stuck lock does within two more wakes.
 */
export const SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD = 3;

/** scraper-wake.sh's log() line shape (see newestWakeTimestamp's own comment
 * in scripts/ops/wake-delta.mjs) — reused rather than re-implemented here
 * (duplicated-check-implementations.md). */
import { LINE_RE as WAKE_LOG_LINE_RE } from '../ops/wake-delta.mjs';
import { closeSync, openSync, readSync } from 'node:fs';
import { PRICE_JOB_RUN_COMPLETE_MSG_PREFIX } from './post-listing-price-checks.mjs';

/** Every string a floor check looks for inside a pino JSON line of the wake log. */
const WAKE_LOG_EVENT_MARKERS = ['provenance-marker-write-failed', 'issuer_page_vs_document_mismatch', PRICE_JOB_RUN_COMPLETE_MSG_PREFIX];

/**
 * The lines of a wake log that some floor check reads, as one string. The log is never rotated and outgrew the
 * longest string Node can hold (0x1fffffe8 chars), which blinded every check that read it whole (23 Dec 2026).
 * Reads in chunks, keeps only scraper-wake.sh's own lines and the marked pino lines, and skips any line longer
 * than `maxLineBytes` (the NUL hole a truncate leaves). Throws when the file cannot be read.
 */
export function readWakeLogSignalLines(path, { chunkBytes = 1 << 20, maxLineBytes = 1 << 20 } = {}) {
  const kept = [];
  const keep = (bytes) => {
    if (bytes.length > maxLineBytes) return;
    const line = bytes.toString('utf8').trim();
    if (WAKE_LOG_LINE_RE.test(line) || (line[0] === '{' && WAKE_LOG_EVENT_MARKERS.some((m) => line.includes(m)))) kept.push(line);
  };
  const chunk = Buffer.alloc(chunkBytes);
  const fd = openSync(path, 'r');
  try {
    let pending = [];
    let pendingBytes = 0;
    let oversized = false;
    for (let n = readSync(fd, chunk, 0, chunkBytes, null); n > 0; n = readSync(fd, chunk, 0, chunkBytes, null)) {
      let from = 0;
      for (let nl = chunk.indexOf(10); nl !== -1 && nl < n; nl = chunk.indexOf(10, from)) {
        if (!oversized) keep(Buffer.concat([...pending, chunk.subarray(from, nl)]));
        pending = [];
        pendingBytes = 0;
        oversized = false;
        from = nl + 1;
      }
      if (oversized || from === n) continue;
      pendingBytes += n - from;
      if (pendingBytes > maxLineBytes) {
        pending = [];
        oversized = true;
      } else pending.push(Buffer.from(chunk.subarray(from, n)));
    }
    if (!oversized && pending.length) keep(Buffer.concat(pending));
  } finally {
    closeSync(fd);
  }
  return kept.join('\n');
}

/**
 * FAIL — the newest SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD lines in the log are
 * ALL `wake-skipped`, whatever the underlying cause (a stale lock, a hung
 * cycle, anything else holding it). Names the slot and the first/last skipped
 * timestamps in the violation string rather than a bare count
 * (signal-ownership.md R1). Returns null (never a false FAIL) when the log
 * has fewer than the threshold's worth of parseable lines — freshness
 * already covers "no wake at all". #707.
 */
export function checkScraperWakeSkippedRun(slot, raw) {
  const lines = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const m = WAKE_LOG_LINE_RE.exec(line.trim());
    if (!m) continue;
    lines.push({ timestamp: m[1], kind: m[2] });
  }
  if (lines.length < SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD) return null;

  const tail = lines.slice(-SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD);
  if (!tail.every((l) => l.kind === 'wake-skipped')) return null;

  return `slot ${slot}: the newest ${SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD} consecutive wake lines are all wake-skipped, from ${tail[0].timestamp} to ${tail[tail.length - 1].timestamp} — spans more than one ${SCRAPER_WAKE_CADENCE_MINUTES}min wake interval, consistent with a stale lock, a hung cycle, or any cause holding the lock (#707)`;
}

function markerFor(slot) {
  return `# ipodhan-scraper-wake:${slot}`;
}

/** The `current` symlink each slot's crontab line must invoke (scripts/deploy-linux.sh CURRENT_LINK). */
export function expectedWakeScriptFragment(slot) {
  return slot === 'prod' ? '/current/scripts/scraper-wake.sh' : `/current-${slot}/scripts/scraper-wake.sh`;
}

/**
 * FAIL — the deploying user's crontab does not carry exactly one line for
 * this slot's data wake, naming the `current` symlink and this slot's
 * cadence. #663 check 1.
 */
export function checkScraperWakeCrontabLine(slot, crontabText) {
  const cadence = SCRAPER_WAKE_CADENCE_BY_SLOT[slot];
  if (!cadence) return `unknown slot "${slot}" — expected one of ${Object.keys(SCRAPER_WAKE_CADENCE_BY_SLOT).join(', ')}`;

  const marker = markerFor(slot);
  const matching = String(crontabText ?? '')
    .split(/\r?\n/)
    .filter((line) => line.includes(marker));

  if (matching.length === 0) {
    return `no crontab line carries the marker "${marker}" — the scraper has no wake on slot ${slot} (pm2 no longer restarts it since #660)`;
  }
  if (matching.length > 1) {
    return `${matching.length} crontab lines carry the marker "${marker}" for slot ${slot} — exactly one is expected: ${matching.join(' | ')}`;
  }

  const line = matching[0];
  if (!line.trim().startsWith(cadence)) {
    return `crontab line for slot ${slot} does not start with the expected cadence "${cadence}": "${line.trim()}"`;
  }
  const expectedFragment = expectedWakeScriptFragment(slot);
  if (!line.includes(expectedFragment)) {
    return `crontab line for slot ${slot} does not invoke the deploy's "current" symlink (expected to contain "${expectedFragment}"): "${line.trim()}"`;
  }
  return null;
}

/**
 * FAIL — the newest line in the wake log is older than one cadence interval
 * plus slack, or the log has no parseable wake line at all. The line
 * existing (check 1) is necessary and not sufficient: cron can fire a
 * command that fails instantly (the exit-78 refusals in scraper-wake.sh),
 * which leaves the crontab line present while the scraper stays asleep.
 * #663 check 2.
 */
export function checkScraperWakeFreshness(slot, newestWakeAt, now) {
  const ceilingMinutes = SCRAPER_WAKE_CADENCE_MINUTES + SCRAPER_WAKE_FRESHNESS_SLACK_MINUTES;
  if (!newestWakeAt) {
    return `no wake line found in the log for slot ${slot} — the log is empty, missing, or the crontab line has never fired`;
  }
  const nowMs = new Date(now).getTime();
  const thenMs = new Date(newestWakeAt).getTime();
  if (!Number.isFinite(nowMs) || !Number.isFinite(thenMs)) {
    return `slot ${slot}: could not compute an age from newest wake timestamp "${newestWakeAt}" and now "${now}"`;
  }
  const ageMinutes = (nowMs - thenMs) / 60_000;
  if (ageMinutes <= ceilingMinutes) return null;
  return `slot ${slot}: newest wake log line is ${ageMinutes.toFixed(1)} min old, exceeds the ${ceilingMinutes} min ceiling (${SCRAPER_WAKE_CADENCE_MINUTES}min cadence + ${SCRAPER_WAKE_FRESHNESS_SLACK_MINUTES}min slack) — a wake has not actually happened recently even if the crontab line is present`;
}

/** #648: the 24h window a `provenance-marker-write-failed` event must be reported inside. */
export const PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS = 24;

/**
 * FAIL — the last `PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS` hours of this
 * slot's wake log (the same file the m_scraper_wake_* checks above read: cron
 * redirects the scraper's own stdout into it via `>> $SCRAPER_WAKE_LOG 2>&1`,
 * scripts/deploy-linux.sh install_scraper_cron) contain one or more pino JSON
 * lines with `event: "provenance-marker-write-failed"` — the structured log
 * `child-row-unresolved-noter.ts`'s `markChildRowsUnresolved` emits when it
 * could not file the `unresolved:<reason>` provenance marker (no fieldSources
 * repository injected, or the `trackFieldUpdate` insert threw). Per
 * signal-ownership.md R1 the violation names each event's identities (slot,
 * ipoId, tableName, cause) — never a bare count. Returns null (never a false
 * FAIL) on a clean log or a log with no parseable JSON lines at all; the
 * caller (audit-detection-floor.mjs) returns UNVERIFIABLE when the log file
 * itself cannot be read, matching the sibling m_scraper_wake_* checks.
 */
export function checkProvenanceMarkerWriteFailed(slot, raw, now) {
  const nowMs = new Date(now).getTime();
  const windowMs = PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS * 60 * 60 * 1000;
  const offenders = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== '{') continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!obj || obj.event !== 'provenance-marker-write-failed') continue;
    if (Number.isFinite(nowMs)) {
      const lineMs = new Date(obj.time).getTime();
      if (Number.isFinite(lineMs) && nowMs - lineMs > windowMs) continue;
    }
    const cause = obj.cause ?? obj.causeMessage ?? 'unknown cause';
    const causeCode = obj.causeCode ? ` code=${obj.causeCode}` : '';
    offenders.push(`ipoId=${obj.ipoId ?? '?'} table=${obj.tableName ?? '?'} rowKey=${obj.rowKey ?? '?'} cause="${cause}"${causeCode}`);
  }
  if (offenders.length === 0) return null;
  return `slot ${slot}: ${offenders.length} provenance-marker-write-failed event(s) in the last ${PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS}h — ${offenders.join(' | ')}`;
}

/**
 * F-252 / E-A53-followups: the filing persister logs `issuer_page_vs_document_mismatch` (pino msg, level warn) when an
 * offer document replaces an issuer address/contact value the IPO's Chittorgarh page had filled and the two disagree.
 * Each event is named by ipoId, column and both values (signal-ownership R1). Same null-on-clean contract as above.
 */
export function checkIssuerPageVsDocumentMismatch(slot, raw, now) {
  const nowMs = new Date(now).getTime();
  const windowMs = PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS * 60 * 60 * 1000;
  const offenders = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== '{') continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (!obj || typeof obj.msg !== 'string' || !obj.msg.startsWith('issuer_page_vs_document_mismatch')) continue;
    if (Number.isFinite(nowMs)) {
      const lineMs = new Date(obj.time).getTime();
      if (Number.isFinite(lineMs) && nowMs - lineMs > windowMs) continue;
    }
    offenders.push(`ipoId=${obj.ipoId ?? '?'} column=${obj.column ?? '?'} page="${obj.pageValue ?? '?'}" document="${obj.documentValue ?? '?'}"`);
  }
  if (offenders.length === 0) return null;
  return `slot ${slot}: ${offenders.length} issuer_page_vs_document_mismatch event(s) in the last ${PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS}h: ${offenders.join(' | ')}`;
}

/**
 * #707/#648: aggregates one log-backed check's independent per-slot results
 * into a single overall status. Each result is { violation: string|null,
 * unverifiable: boolean } — `violation` set means the predicate ran on real
 * log text and found an offense; `unverifiable` set (with violation null)
 * means the slot's log could not be read at all (missing file, permission
 * error) so the predicate never ran.
 *
 * A missing log is NOT the same as a clean read: checkScraperWakeSkippedRun
 * and checkProvenanceMarkerWriteFailed both return null (no violation) when
 * handed an empty/unreadable string, by design (their own contract: "an
 * unreadable/empty log returns null, never a false FAIL — freshness already
 * covers 'no wake at all'"). Folding a missing FILE into that same null
 * silently reports PASS on a check that never ran. This aggregator keeps the
 * distinction: any real violation dominates (an unreadable OTHER slot cannot
 * excuse a broken one), but with zero violations, any unverifiable slot makes
 * the whole check UNVERIFIABLE, never a false PASS.
 */
export function aggregateWakeLogSlotResults(results) {
  const offenders = results.filter((r) => r.violation).map((r) => r.violation);
  const unverifiableCount = results.filter((r) => !r.violation && r.unverifiable).length;
  const status = offenders.length > 0 ? 'FAIL' : unverifiableCount > 0 ? 'UNVERIFIABLE' : 'PASS';
  return { status, offenders, unverifiableCount };
}
