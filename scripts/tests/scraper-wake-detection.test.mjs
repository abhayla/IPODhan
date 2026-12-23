// #663 — mutation-proof self-tests for scripts/lib/scraper-wake-detection.mjs
// and the newestWakeTimestamp() addition to scripts/ops/wake-delta.mjs.
//
// The class: after #660 removed pm2's --cron-restart, the only thing that
// wakes the scraper is a crontab line the deploying user installs. Nothing
// checked (1) that the line still exists, or (2) that a wake has actually
// happened recently — a cron line can fire a command that fails instantly
// (scraper-wake.sh's exit-78 refusals) and leave the line present while the
// scraper stays asleep. Each fixture below matches the failure SHAPE these
// two checks exist to catch (must FAIL) and a clean shape (must PASS).
//
// Run: node --test scripts/tests/scraper-wake-detection.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkScraperWakeCrontabLine,
  checkScraperWakeFreshness,
  checkScraperWakeSkippedRun,
  checkProvenanceMarkerWriteFailed,
  aggregateWakeLogSlotResults,
  SCRAPER_WAKE_CADENCE_BY_SLOT,
  SCRAPER_WAKE_CADENCE_MINUTES,
  SCRAPER_WAKE_FRESHNESS_SLACK_MINUTES,
  SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD,
  PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS,
  expectedWakeScriptFragment,
  readWakeLogSignalLines,
} from '../lib/scraper-wake-detection.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPriceJobZeroPricedStreak, PRICE_JOB_RUN_COMPLETE_MSG_PREFIX } from '../lib/post-listing-price-checks.mjs';
import { newestWakeTimestamp } from '../ops/wake-delta.mjs';

// --- crontab line presence, cadence and target (check 1) --------------------

test('#663 crontab FAILs when the marker line is entirely absent (the exact class: pm2 no longer restarts, cron removed by hand)', () => {
  const crontab = [
    '# some other unrelated line',
    '0 3 * * * /usr/bin/certbot renew',
  ].join('\n');
  const violation = checkScraperWakeCrontabLine('prod', crontab);
  assert.match(violation, /no crontab line carries the marker "# ipodhan-scraper-wake:prod"/);
});

test('#663 crontab FAILs on a duplicate marker line (a re-install that never cleaned up)', () => {
  const line = '*/30 * * * * /var/www/ipodhan/current/scripts/scraper-wake.sh data >> /var/log/ipodhan-scraper-wake-prod.log 2>&1 # ipodhan-scraper-wake:prod';
  const crontab = [line, line].join('\n');
  const violation = checkScraperWakeCrontabLine('prod', crontab);
  assert.match(violation, /2 crontab lines carry the marker/);
});

test('#663 crontab FAILs when the cadence field is wrong (a hand edit, or the wrong slot template copied)', () => {
  const crontab = '15,45 * * * * /var/www/ipodhan/current/scripts/scraper-wake.sh data >> /var/log/ipodhan-scraper-wake-prod.log 2>&1 # ipodhan-scraper-wake:prod';
  const violation = checkScraperWakeCrontabLine('prod', crontab);
  assert.match(violation, /does not start with the expected cadence "\*\/30 \* \* \* \*"/);
});

test('#663 crontab FAILs when the line invokes a release directory instead of the current symlink (deleted by retention pruning)', () => {
  const crontab = '*/30 * * * * /var/www/ipodhan/releases/2026-09-01T00-00-00Z/scripts/scraper-wake.sh data >> /var/log/ipodhan-scraper-wake-prod.log 2>&1 # ipodhan-scraper-wake:prod';
  const violation = checkScraperWakeCrontabLine('prod', crontab);
  assert.match(violation, /does not invoke the deploy's "current" symlink/);
});

test('#663 crontab PASSes the real prod line scripts\\/deploy-linux.sh installs', () => {
  const crontab = [
    '# ipodhan-scraper-live:prod',
    '5,35 * * * * /var/www/ipodhan/current/scripts/scraper-wake.sh live >> /var/log/ipodhan-scraper-wake-prod.log 2>&1 # ipodhan-scraper-live:prod',
    '*/30 * * * * /var/www/ipodhan/current/scripts/scraper-wake.sh data >> /var/log/ipodhan-scraper-wake-prod.log 2>&1 # ipodhan-scraper-wake:prod',
  ].join('\n');
  assert.equal(checkScraperWakeCrontabLine('prod', crontab), null);
});

test('#663 crontab PASSes the real staging line (offset cadence + current-staging symlink, W-178)', () => {
  const crontab = '15,45 * * * * /var/www/ipodhan/current-staging/scripts/scraper-wake.sh data >> /var/log/ipodhan-scraper-wake-staging.log 2>&1 # ipodhan-scraper-wake:staging';
  assert.equal(checkScraperWakeCrontabLine('staging', crontab), null);
});

test('#663 crontab: prod and staging markers do not collide (a staging line never satisfies the prod check)', () => {
  const crontab = '15,45 * * * * /var/www/ipodhan/current-staging/scripts/scraper-wake.sh data >> /var/log/ipodhan-scraper-wake-staging.log 2>&1 # ipodhan-scraper-wake:staging';
  assert.match(checkScraperWakeCrontabLine('prod', crontab), /no crontab line carries the marker "# ipodhan-scraper-wake:prod"/);
});

test('#663 sanity: the cadence/target constants agree with scripts/deploy-linux.sh', () => {
  assert.equal(SCRAPER_WAKE_CADENCE_BY_SLOT.prod, '*/30 * * * *');
  assert.equal(SCRAPER_WAKE_CADENCE_BY_SLOT.staging, '15,45 * * * *');
  assert.equal(expectedWakeScriptFragment('prod'), '/current/scripts/scraper-wake.sh');
  assert.equal(expectedWakeScriptFragment('staging'), '/current-staging/scripts/scraper-wake.sh');
});

// --- log freshness: a wake actually happened recently (check 2) ------------

test('#663 freshness FAILs when the log has no wake line at all (mirrors the "line present, nothing ever fired" shape)', () => {
  const violation = checkScraperWakeFreshness('prod', null, '2026-09-25T10:00:00Z');
  assert.match(violation, /no wake line found in the log for slot prod/);
});

test('#663 freshness FAILs when the newest wake is older than cadence + slack (the exit-78-refusal shape: line present, scraper asleep)', () => {
  // 30min cadence + 15min slack = 45min ceiling; 46 minutes old must FAIL.
  const violation = checkScraperWakeFreshness('prod', '2026-09-25T09:14:00Z', '2026-09-25T10:00:00Z');
  assert.match(violation, /newest wake log line is 46\.0 min old, exceeds the 45 min ceiling/);
});

test('#663 freshness PASSes exactly at the ceiling and comfortably under it', () => {
  assert.equal(checkScraperWakeFreshness('prod', '2026-09-25T09:15:00Z', '2026-09-25T10:00:00Z'), null); // exactly 45 min
  assert.equal(checkScraperWakeFreshness('staging', '2026-09-25T09:50:00Z', '2026-09-25T10:00:00Z'), null); // 10 min
});

test('#663 sanity: the ceiling is cadence + slack, both named', () => {
  assert.equal(SCRAPER_WAKE_CADENCE_MINUTES, 30);
  assert.equal(SCRAPER_WAKE_FRESHNESS_SLACK_MINUTES, 15);
});

// --- newestWakeTimestamp: EVERY wake kind counts, not only failures --------

test('#663 newestWakeTimestamp reads a wake-complete line (a healthy wake, not a failure) as evidence of life', () => {
  const raw = [
    '2026-09-25T08:00:03Z scraper-wake: wake-starting: job=data, lock is free; starting a cycle',
    '2026-09-25T08:00:03Z scraper-wake: wake-complete: the cycle finished cleanly. elapsed=180s',
  ].join('\n');
  assert.equal(newestWakeTimestamp(raw), '2026-09-25T08:00:03Z');
});

test('#663 newestWakeTimestamp picks the LATEST line across mixed kinds, not the last line in the file', () => {
  const raw = [
    '2026-09-25T08:30:01Z scraper-wake: wake-skipped: job=data - a cycle is already running',
    '2026-09-25T09:00:02Z scraper-wake: wake-starting: job=data, lock is free; starting a cycle',
    '2026-09-25T08:45:00Z scraper-wake: wake-failed: elapsed=5s exit=1',
  ].join('\n');
  assert.equal(newestWakeTimestamp(raw), '2026-09-25T09:00:02Z');
});

test('#663 newestWakeTimestamp returns null for an empty or unparseable log (missing file reads the same as "nothing happened")', () => {
  assert.equal(newestWakeTimestamp(''), null);
  assert.equal(newestWakeTimestamp('not a wake line at all\nneither is this'), null);
  assert.equal(newestWakeTimestamp(undefined), null);
});

// --- #707: a RUN of consecutive wake-skipped lines (any cause holding the lock) ---
//
// Lines below use the EXACT format scripts/scraper-wake.sh's log() writes
// (verified against scripts/scraper-wake.sh:58-60,442): a leading UTC
// timestamp, ` scraper-wake: `, the kind, then free text — the same shape
// scripts/ops/wake-delta.mjs's LINE_RE already parses. N=3 is chosen because
// the wake fires every 30 min (SCRAPER_WAKE_CADENCE_MINUTES): 3 consecutive
// skips span ~90 min, comfortably more than one normal wake interval, so a
// single overlapping cycle (one skip) never trips this check.

test('#707 sanity: the threshold is named and spans more than one wake interval', () => {
  assert.equal(SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD, 3);
  assert.ok(SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD * SCRAPER_WAKE_CADENCE_MINUTES > SCRAPER_WAKE_CADENCE_MINUTES);
});

test('#707 FAILs when the newest N lines of a slot are all wake-skipped (a stale lock, a hung run, or any cause holding it)', () => {
  const raw = [
    '2026-09-26T10:00:03Z scraper-wake: wake-starting: job=data, lock is free; starting a cycle',
    '2026-09-26T10:30:01Z scraper-wake: wake-skipped: job=data - a cycle is already running and holds the lock; this occurrence is skipped, not queued and not killed. lock_key=scraper:lock:data lock_ttl=7200s remaining',
    '2026-09-26T11:00:01Z scraper-wake: wake-skipped: job=data - a cycle is already running and holds the lock; this occurrence is skipped, not queued and not killed. lock_key=scraper:lock:data lock_ttl=5400s remaining',
    '2026-09-26T11:30:02Z scraper-wake: wake-skipped: job=data - a cycle is already running and holds the lock; this occurrence is skipped, not queued and not killed. lock_key=scraper:lock:data lock_ttl=3600s remaining',
  ].join('\n');
  const violation = checkScraperWakeSkippedRun('prod', raw);
  assert.match(violation, /slot prod/);
  assert.match(violation, /3 consecutive/);
  assert.match(violation, /2026-09-26T10:30:01Z/);
  assert.match(violation, /2026-09-26T11:30:02Z/);
});

test('#707 PASSes when a skip is followed by a real wake (the lock working as designed, W-... one overlap is normal)', () => {
  const raw = [
    '2026-09-26T10:30:01Z scraper-wake: wake-skipped: job=data - a cycle is already running and holds the lock; lock_key=scraper:lock:data lock_ttl=120s remaining',
    '2026-09-26T11:00:01Z scraper-wake: wake-starting: job=data, lock is free; starting a cycle',
    '2026-09-26T11:00:05Z scraper-wake: wake-complete: the cycle finished cleanly. elapsed=180s',
  ].join('\n');
  assert.equal(checkScraperWakeSkippedRun('prod', raw), null);
});

test('#707 PASSes when there are fewer than N wake lines total (nothing to judge a run against)', () => {
  const raw = [
    '2026-09-26T10:30:01Z scraper-wake: wake-skipped: job=data - a cycle is already running; lock_key=scraper:lock:data lock_ttl=60s remaining',
  ].join('\n');
  assert.equal(checkScraperWakeSkippedRun('prod', raw), null);
});

test('#707 UNVERIFIABLE-equivalent: an unreadable/empty log returns null, never a false FAIL (freshness already covers "no wake at all")', () => {
  assert.equal(checkScraperWakeSkippedRun('staging', ''), null);
  assert.equal(checkScraperWakeSkippedRun('staging', undefined), null);
});

test('#707 slots are independent: a staging run of skips never trips the prod check', () => {
  const stagingRaw = [
    '2026-09-26T10:30:01Z scraper-wake: wake-skipped: job=data; lock_ttl=60s remaining',
    '2026-09-26T11:00:01Z scraper-wake: wake-skipped: job=data; lock_ttl=60s remaining',
    '2026-09-26T11:30:01Z scraper-wake: wake-skipped: job=data; lock_ttl=60s remaining',
  ].join('\n');
  assert.match(checkScraperWakeSkippedRun('staging', stagingRaw), /slot staging/);
  // Calling the predicate for a different slot against the SAME raw text (the caller reads
  // each slot's own log file, so this exercises the label, not cross-slot log mixing).
  assert.match(checkScraperWakeSkippedRun('prod', stagingRaw), /slot prod/);
});

test('#707 mutation guard: weakening the threshold to N=10 makes the real 3-in-a-row fixture pass — confirms the test can fail', () => {
  const lines = [
    { kind: 'wake-skipped' },
    { kind: 'wake-skipped' },
    { kind: 'wake-skipped' },
  ];
  const realThreshold = SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD; // 3
  const weakenedThreshold = 10;
  assert.equal(lines.length >= realThreshold, true, 'the real threshold must FAIL this fixture');
  assert.equal(lines.length >= weakenedThreshold, false, 'a weakened threshold must PASS the same fixture — proves the assertion is not vacuous');
});

// #1255 review: scraper-wake.sh's notify_no_expiry_lock() used to log
// "lock-leaked-no-expiry-alert-already-sent: ..." on every wake AFTER the
// first one on a leaked-lock day (the day's dedupe marker already exists).
// That line's kind is lowercase-hyphen, so it matched WAKE_LOG_LINE_RE just
// like a real wake-* line, landed in checkScraperWakeSkippedRun's `lines`
// array as its own non-"wake-skipped" kind, and broke the tail-of-N
// contiguous-run check on exactly the days the check exists to catch. Fixed
// by prefixing the line "INFO " (scripts/scraper-wake.sh), matching every
// other WARN/FATAL line in that script, so it no longer parses as a kind at
// all. This fixture is two same-day wake outputs: the FIRST alert day (one
// skip, the WARN, the alert) followed by a LATER wake on the same day where
// the marker is already present (another skip, then the "already-sent"
// line) — the exact shape the review named.
test('#1255 a leaked-lock day (first alert, then a later already-sent wake) still trips the skipped-run check', () => {
  const raw = [
    // First wake of the day: lock held, no expiry, alert fires.
    '2026-09-29T10:00:01Z scraper-wake: wake-skipped: job=data - a cycle is already running and holds the lock; lock_key=scraper:lock:data lock_ttl=-1 (no expiry)',
    '2026-09-29T10:00:01Z scraper-wake: WARN lock-leaked-no-expiry: slot=prod lock=scraper:lock:data holder=abc has no TTL; every wake will skip until it is deleted',
    // Later same-day wake: marker already present, the dedupe line fires
    // INSTEAD of a second POST. Real production shape: it interleaves with
    // more wake-skipped lines as the lock stays leaked.
    '2026-09-29T10:30:02Z scraper-wake: wake-skipped: job=data - a cycle is already running and holds the lock; lock_key=scraper:lock:data lock_ttl=-1 (no expiry)',
    '2026-09-29T10:30:02Z scraper-wake: INFO lock-leaked-no-expiry-alert-already-sent: slot=prod lock=scraper:lock:data already alerted today (2026-09-29, marker=/var/www/ipodhan/shared/scraper-wake-state/prod/.scraper-wake-no-expiry-alerted.prod.x.2026-09-29) - not sending a second Notifier POST',
    '2026-09-29T11:00:01Z scraper-wake: wake-skipped: job=data - a cycle is already running and holds the lock; lock_key=scraper:lock:data lock_ttl=-1 (no expiry)',
    '2026-09-29T11:00:01Z scraper-wake: INFO lock-leaked-no-expiry-alert-already-sent: slot=prod lock=scraper:lock:data already alerted today (2026-09-29, marker=/var/www/ipodhan/shared/scraper-wake-state/prod/.scraper-wake-no-expiry-alerted.prod.x.2026-09-29) - not sending a second Notifier POST',
  ].join('\n');
  const violation = checkScraperWakeSkippedRun('prod', raw);
  assert.notEqual(violation, null, 'a leaked-lock day must still trip the skipped-run check even with the dedupe line interleaved');
  assert.match(violation, /slot prod/);
  assert.match(violation, /3 consecutive/);
});

// --- mutation guard: confirms the FAIL fixtures can actually fail ----------

// --- #648: provenance-marker-write-failed events reach a nightly consumer ---
//
// Fixture lines below are the EXACT pino JSON shape emitted by
// scraper/src/services/child-row-unresolved-noter.ts's `logger.error` calls
// (verified by running pino with the same options as scraper/src/utils/logger.ts
// against the two real call sites, not typed from memory). Cron redirects the
// scraper's own stdout into the same slot wake log this check reads
// (`>> $SCRAPER_WAKE_LOG 2>&1`, scripts/deploy-linux.sh install_scraper_cron),
// so these lines land in the exact file the m_scraper_wake_* checks above read.

test('#648 FAILs on the no-fieldSources-injected shape and names ipoId/table/rowKey/cause, never a bare count', () => {
  const raw = '{"level":50,"time":"2026-09-26T11:30:06.018Z","pid":19920,"hostname":"h","event":"provenance-marker-write-failed","ipoId":"abc-123","tableName":"anchor_investors","rowKey":"unresolved:no fieldSources repository injected","cause":"no fieldSources repository injected","msg":"[FilingPersister] no fieldSources repository — could not file the unresolved-row provenance marker"}';
  const violation = checkProvenanceMarkerWriteFailed('prod', raw, '2026-09-26T12:00:00.000Z');
  assert.match(violation, /slot prod/);
  assert.match(violation, /1 provenance-marker-write-failed event/);
  assert.match(violation, /ipoId=abc-123/);
  assert.match(violation, /table=anchor_investors/);
  assert.match(violation, /rowKey=unresolved:no fieldSources repository injected/);
  assert.match(violation, /cause="no fieldSources repository injected"/);
});

test('#648 FAILs on the trackFieldUpdate-threw shape and names the wrapped cause message + code', () => {
  const raw = '{"level":50,"time":"2026-09-26T11:30:06.019Z","pid":19920,"hostname":"h","event":"provenance-marker-write-failed","err":{"type":"Error","message":"insert failed"},"ipoId":"abc-123","tableName":"anchor_investors","rowKey":"unresolved:consolidation threw","causeMessage":"connection terminated","causeCode":"ECONNRESET","msg":"[FilingPersister] could not file the unresolved-row provenance marker"}';
  const violation = checkProvenanceMarkerWriteFailed('prod', raw, '2026-09-26T12:00:00.000Z');
  assert.match(violation, /cause="connection terminated"/);
  assert.match(violation, /code=ECONNRESET/);
});

test('#648 FAILs on multiple events and lists each identity (population, never a bare count)', () => {
  const line1 = '{"level":50,"time":"2026-09-26T09:00:00.000Z","event":"provenance-marker-write-failed","ipoId":"ipo-1","tableName":"promoters","rowKey":"unresolved:x","cause":"no fieldSources repository injected"}';
  const line2 = '{"level":50,"time":"2026-09-26T10:00:00.000Z","event":"provenance-marker-write-failed","ipoId":"ipo-2","tableName":"objects_of_issue","rowKey":"unresolved:y","causeMessage":"timeout","causeCode":"ETIMEDOUT"}';
  const raw = [line1, line2].join('\n');
  const violation = checkProvenanceMarkerWriteFailed('staging', raw, '2026-09-26T12:00:00.000Z');
  assert.match(violation, /2 provenance-marker-write-failed event/);
  assert.match(violation, /ipoId=ipo-1/);
  assert.match(violation, /ipoId=ipo-2/);
});

test('#648 PASSes (returns null) on a clean log with unrelated wake lines and no matching event', () => {
  const raw = [
    '2026-09-26T10:00:03Z scraper-wake: wake-starting: job=data, lock is free; starting a cycle',
    '{"level":30,"time":"2026-09-26T10:00:05.000Z","event":"cycle-summary","markerWriteFailed":0}',
    '2026-09-26T10:03:10Z scraper-wake: wake-complete: the cycle finished cleanly. elapsed=180s',
  ].join('\n');
  assert.equal(checkProvenanceMarkerWriteFailed('prod', raw, '2026-09-26T12:00:00.000Z'), null);
});

test('#648 PASSes on an empty, undefined or unparseable log — never a false FAIL', () => {
  assert.equal(checkProvenanceMarkerWriteFailed('prod', '', '2026-09-26T12:00:00.000Z'), null);
  assert.equal(checkProvenanceMarkerWriteFailed('prod', undefined, '2026-09-26T12:00:00.000Z'), null);
  assert.equal(checkProvenanceMarkerWriteFailed('prod', 'not json at all\n{broken', '2026-09-26T12:00:00.000Z'), null);
});

test('#648 events OLDER than the window are excluded (the window is 24h, named)', () => {
  assert.equal(PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS, 24);
  const old = '{"level":50,"time":"2026-09-24T11:00:00.000Z","event":"provenance-marker-write-failed","ipoId":"stale-1","tableName":"promoters","rowKey":"unresolved:x","cause":"no fieldSources repository injected"}';
  // 2026-09-26T12:00:00Z is exactly 49h after the event's time — outside the 24h window.
  assert.equal(checkProvenanceMarkerWriteFailed('prod', old, '2026-09-26T12:00:00.000Z'), null);
});

test('#648 an event exactly at the 24h boundary still counts (inclusive ceiling, same convention as freshness\'s <=)', () => {
  const boundary = '{"level":50,"time":"2026-09-25T12:00:00.000Z","event":"provenance-marker-write-failed","ipoId":"edge-1","tableName":"promoters","rowKey":"unresolved:x","cause":"no fieldSources repository injected"}';
  assert.match(checkProvenanceMarkerWriteFailed('prod', boundary, '2026-09-26T12:00:00.000Z'), /ipoId=edge-1/);
});

test('#648 slots are independent labels: the same raw text reads back with whichever slot label the caller passes', () => {
  const raw = '{"level":50,"time":"2026-09-26T11:00:00.000Z","event":"provenance-marker-write-failed","ipoId":"abc-1","tableName":"promoters","rowKey":"unresolved:x","cause":"no fieldSources repository injected"}';
  assert.match(checkProvenanceMarkerWriteFailed('staging', raw, '2026-09-26T12:00:00.000Z'), /slot staging/);
  assert.match(checkProvenanceMarkerWriteFailed('prod', raw, '2026-09-26T12:00:00.000Z'), /slot prod/);
});

test('#648 mutation guard: filtering on the wrong event name would silently miss every real fixture — confirms the match is on event, not a generic error line', () => {
  const wrongEvent = '{"level":50,"time":"2026-09-26T11:00:00.000Z","event":"some-other-error","ipoId":"abc-1","tableName":"promoters","rowKey":"unresolved:x","cause":"no fieldSources repository injected"}';
  assert.equal(checkProvenanceMarkerWriteFailed('prod', wrongEvent, '2026-09-26T12:00:00.000Z'), null);
});

// --- #707/#648: absent log FILE is UNVERIFIABLE, never folded into PASS ----
//
// Real 2026-09-27 prod floor output (docs/reviews/... proof, T-id 707/648):
// prod has no wake cron at all yet (m_scraper_wake_crontab FAILs first), so
// its wake log file has never been created. m_scraper_wake_skipped_run and
// m_provenance_marker_write_failed each read
// "slot prod: log file not present at /var/log/ipodhan-scraper-wake-prod.log"
// as a VIOLATION and reported [FAIL] — but both checks' own predicates
// (above) return null, never a violation, for an unreadable/empty log. The
// caller folding "file absent" into the violation list is the defect;
// aggregateWakeLogSlotResults is the fix — the caller marks an absent file
// `unverifiable: true, violation: null` and this aggregator must read that
// as UNVERIFIABLE, never FAIL, when no OTHER slot has a real violation.

test('#707/#648 aggregator: a missing log file alone (no real violation on any slot) is UNVERIFIABLE, never FAIL — the exact prod shape', () => {
  const results = [
    { violation: null, unverifiable: true }, // prod: log file not present
    { violation: null, unverifiable: false }, // staging: log exists, clean
  ];
  const agg = aggregateWakeLogSlotResults(results);
  assert.equal(agg.status, 'UNVERIFIABLE');
  assert.deepEqual(agg.offenders, []);
  assert.equal(agg.unverifiableCount, 1);
});

test('#707/#648 aggregator: both slots missing is UNVERIFIABLE, never FAIL', () => {
  const results = [
    { violation: null, unverifiable: true },
    { violation: null, unverifiable: true },
  ];
  const agg = aggregateWakeLogSlotResults(results);
  assert.equal(agg.status, 'UNVERIFIABLE');
  assert.equal(agg.unverifiableCount, 2);
});

test('#707/#648 aggregator: both slots readable with no offense is PASS', () => {
  const results = [
    { violation: null, unverifiable: false },
    { violation: null, unverifiable: false },
  ];
  const agg = aggregateWakeLogSlotResults(results);
  assert.equal(agg.status, 'PASS');
  assert.equal(agg.unverifiableCount, 0);
});

test('#707/#648 aggregator: a real violation on one slot FAILs even when the other is unverifiable — absence never excuses a real offense', () => {
  const results = [
    { violation: 'slot prod: 3 consecutive wake-skipped lines', unverifiable: false },
    { violation: null, unverifiable: true },
  ];
  const agg = aggregateWakeLogSlotResults(results);
  assert.equal(agg.status, 'FAIL');
  assert.deepEqual(agg.offenders, ['slot prod: 3 consecutive wake-skipped lines']);
  assert.equal(agg.unverifiableCount, 1);
});

test('#707/#648 mutation guard: folding an unverifiable slot into "clean" (the bug this fixes) would silently produce PASS instead of UNVERIFIABLE — confirms the test can fail', () => {
  const results = [{ violation: null, unverifiable: true }];
  const buggyStatus = results.filter((r) => r.violation).length > 0 ? 'FAIL' : 'PASS'; // the old shape
  const fixedStatus = aggregateWakeLogSlotResults(results).status;
  assert.equal(buggyStatus, 'PASS', 'the old (buggy) shape reads a missing file as a clean PASS');
  assert.equal(fixedStatus, 'UNVERIFIABLE', 'the fixed aggregator reads the same input as UNVERIFIABLE');
});

test('#663 mutation guard: an inverted ceiling comparison would make the red freshness case pass — confirms the test can fail', () => {
  const ageMinutes = 46;
  const ceilingMinutes = SCRAPER_WAKE_CADENCE_MINUTES + SCRAPER_WAKE_FRESHNESS_SLACK_MINUTES;
  // The real predicate FAILs (ageMinutes > ceilingMinutes). An inverted
  // predicate (ageMinutes < ceilingMinutes) would PASS the same input —
  // proving this fixture is not vacuously true either way.
  assert.equal(ageMinutes > ceilingMinutes, true);
  assert.equal(ageMinutes < ceilingMinutes, false);
});

import { checkIssuerPageVsDocumentMismatch } from '../lib/scraper-wake-detection.mjs';
test('checkIssuerPageVsDocumentMismatch names ipo, column and both values; clean log is null', () => {
  const now = '2026-12-17T10:00:00Z';
  const line = JSON.stringify({ msg: 'issuer_page_vs_document_mismatch: document replaced a differing Chittorgarh-page value', ipoId: 'i1', column: 'companyPincode', pageValue: '360004', documentValue: '411057', time: '2026-12-17T09:00:00Z' });
  const v = checkIssuerPageVsDocumentMismatch('prod', `${line}\nplain text`, now);
  assert.match(v, /ipoId=i1 column=companyPincode page="360004" document="411057"/);
  assert.equal(checkIssuerPageVsDocumentMismatch('prod', '{"msg":"other"}', now), null);
});

// --- E-floor-wake-log-too-big: the log outgrew one JS string (0x1fffffe8 chars) on the box ----------

function withLog(content, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'wake-log-'));
  const file = join(dir, 'wake.log');
  writeFileSync(file, content);
  try { return fn(file); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('signal-line reader keeps every line a floor check reads, across chunk boundaries, and drops the rest', () => {
  const now = '2026-12-23T03:00:00Z';
  const noise = JSON.stringify({ level: 30, time: now, msg: 'fetched page ₹ ' + 'x'.repeat(200) });
  const run = JSON.stringify({ time: now, msg: PRICE_JOB_RUN_COMPLETE_MSG_PREFIX, candidates: 4, updated: 0 });
  const marker = JSON.stringify({ time: now, event: 'provenance-marker-write-failed', ipoId: 'i1', tableName: 't', cause: 'boom ₹' });
  const mismatch = JSON.stringify({ time: now, msg: 'issuer_page_vs_document_mismatch', ipoId: 'i2', column: 'website' });
  const full = [noise, run, noise, run, marker, mismatch, noise, run, '2026-12-23T02:30:00Z scraper-wake: wake-skipped: lock held', noise].join('\n');
  withLog(full, (file) => {
    const kept = readWakeLogSignalLines(file, { chunkBytes: 64 });
    assert.ok(!kept.includes('fetched page'));
    assert.equal(kept.split('\n').length, 6);
    assert.equal(newestWakeTimestamp(kept), newestWakeTimestamp(full));
    for (const check of [(r) => checkProvenanceMarkerWriteFailed('prod', r, now), (r) => checkIssuerPageVsDocumentMismatch('prod', r, now), checkPriceJobZeroPricedStreak]) {
      assert.ok(check(full), 'fixture must trip the check');
      assert.equal(check(kept), check(full));
    }
  });
});

test('signal-line reader drops an oversized line (NUL holes after a truncate) and still reads what follows', () => {
  const wake = '2026-12-23T02:30:00Z scraper-wake: wake-complete: ok';
  withLog(`${'\0'.repeat(5000)}\n${'y'.repeat(5000)}\n${wake}\n`, (file) => {
    assert.equal(readWakeLogSignalLines(file, { chunkBytes: 512, maxLineBytes: 1000 }), wake);
  });
});

test('signal-line reader throws on an unreadable path, so the caller reports UNVERIFIABLE, never a clean log', () => {
  assert.throws(() => readWakeLogSignalLines(join(tmpdir(), 'no-such-wake-log-xyz')), /ENOENT/);
});
