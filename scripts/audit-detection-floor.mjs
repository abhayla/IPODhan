#!/usr/bin/env node
// T-335 — the fresh-review coverage floor, promoted into FAIL-level nightly
// checks. See docs/reviews/round-7-detection-rca.md (why the existing
// substance audit missed P1-3/P1-4) and docs/reviews/detection-checks.json
// (the machine-readable check->finding-class->threshold map the round-8
// review contract reads).
//
// READ-ONLY against prod: SELECT-only SQL, GET-only HTTP, read-only
// filesystem/git inspection. Never writes. Every check enumerates its
// population from the filesystem/DB/git tree — no hand-maintained lists.
//
// Usage:
//   node scripts/audit-detection-floor.mjs           -> human report, exit 0 always
//   node scripts/audit-detection-floor.mjs --gate    -> report + gate (see exit codes)
//   BASE_URL=https://ipodhan.com node scripts/audit-detection-floor.mjs --gate
//
// EXIT CODES (--gate mode; report mode always exits 0):
//   0  every check PASSed.
//   1  at least one check FAILed — a defect is live.
//   3  no FAIL, but at least one check is UNVERIFIABLE — the audit was BLIND
//      tonight. Distinct from 1 so the cron log and the owner can tell "the
//      data is broken" from "the audit could not see". FAIL dominates when both
//      are present.
//   2  the audit itself crashed / could not start.
//
// A source that cannot be reached reports UNVERIFIABLE (never OK), PAGES the
// owner at P2, and makes the gate exit non-zero. A check that silently passes
// when its dependency is down is the T-321 silent-pass class again (see
// evidence/2026-08-26-T-322/DETECTION-RCA.md "Honest limits"); the T-335C
// checker found exactly that hole in the first cut of this file and it is
// closed here.
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createUtcPool, installUtcTimestampParsing, assertUtcSession } from './lib/pg-utc.mjs';
import { MISSING_ROW_TRIGGERS_SQL } from './ops/lock-guard-reading.mjs';
import { resolveDiscreteDbParams } from './lib/pg-connection-params.mjs';
import { istDayIso } from './lib/ist-day.mjs';
import { fetchNseHolidayMaster, judgeMarketHolidaysAgainstNse } from './lib/nse-holiday-calendar.mjs';
import { stuckReclaimCutoff, PULL_PLAN_STUCK_RECLAIM_MAX_ATTEMPTS, isStrandedPendingRow, LIVE_IPO_STATUSES, isConfigGapAtCapRow, isStalledGapRow, FIELD_PLAN_GAP_STALLED_DAYS, classifyStuckReclaimRow } from './lib/field-plan-slot.mjs';
import { columnToCamelCase, DIGIT_AFTER_UNDERSCORE_COLUMNS } from './lib/column-camel-case.mjs';
const DIGIT_COLUMN_CASE_SQL = Object.entries(DIGIT_AFTER_UNDERSCORE_COLUMNS).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(' ');
import { evaluatePullNoblank } from './lib/pull-noblank-checks.mjs';
import { classifyNoopWrites, evaluatePullWrite } from './lib/pull-write-noop-checks.mjs';
import { CREATE_PROVENANCE_COLUMNS, CREATE_PROVENANCE_LEGACY_CUTOFF_UTC, evaluateLegacyCeiling, buildUnprovenancedColumnsSql, evaluateUnprovenancedColumns } from './lib/create-provenance-checks.mjs';
import { collectPullFrozen } from './lib/pull-frozen-checks.mjs';
import { runCheckAgainstIds } from './lib/run-check.mjs';
import { runDocYieldPerDocument, runDocRank1Unanswered, runWitnessMissing, runListedSourceNeverAsked, runOcrAmountMagnitude } from './lib/doc-yield-checks.mjs';
import { judgePromotersPeersYield } from './lib/prospectus-yield-checks.mjs';
import { CHITTORGARH_STORED_SQL, judgeDocumentOnlyChittorgarh, REFUSAL_COMMIT } from './lib/document-only-chittorgarh-checks.mjs';
import { evaluateShiftedHolidayCopies } from './lib/shifted-holiday-copies.mjs';
import { fetchServedHolidays, judgeServedHolidays } from './lib/served-holiday-checks.mjs';
import { parseIpowatchSitemapIndex, parseIpowatchIpoSitemap, parseIpowatchDetail, computeOracleCoverageWarning } from './lib/ipowatch-oracle-parser.mjs';
import { fetchOracleCalendar } from './lib/chittorgarh-oracle-parser.mjs';
import { parseChittorgarhIssueSizeDetail, evaluateUpcomingSourceDrift, ROUNDING_TOLERANCE_RUPEES } from './lib/upcoming-source-drift-checks.mjs';
import {
  checkBlockedAllAge,
  checkOutageStampedEarly,
  checkBseNumberNeverAsked,
  checkFoundNotExtracted,
  checkLiveIpoHasStateRows,
  checkListedRotationStall,
  LISTED_ROTATION_WINDOW_DAYS,
  STALE_ROTATION_HOURS,
  checkExtractFailed,
  checkLeadManagerCount,
  checkDocumentTypeMatchesClassifier,
  classifyDocumentUrlOrTitle,
  DOCUMENT_TYPE_REFINEMENTS,
  checkNotYetFiledAge,
  checkAbsenceWithoutEvidence,
  checkCycleOverrun,
  checkExtractionStuck,
  MAX_EXTRACTION_ATTEMPTS,
  checkStrandedNotExtractable,
  AUTO_PERSIST_DOC_TYPES_MIRROR,
  checkNseLeadManagerProvenanceHasValue,
  checkBrlmChildRowsHaveColumn,
  parseCheckConstraintValues,
  checkExtractionStatusDeclared,
  checkBseOnlyWithoutBseNumber,
  checkNeverSettledKeyedListed,
  THIRD_PARTY_URL_PATTERN,
} from './lib/document-state-checks.mjs';
import { findSourceOrderExceptions, rankOrderSwitches } from './lib/source-order-check.mjs';
import { checkDelistedRow, describeDelistedRow } from './lib/delisting-checks.mjs';
import { IPO_FK_CATALOG_SQL, TIMESTAMP_COLUMNS_SQL, planHiddenChildWriteCheck, childWritesAfterHideSql, summariseHiddenChildWrites } from './lib/hidden-ipo-child-writes.mjs';
import {
  summariseIssueSizeConsistency, summariseFreshOfsReconciliation, summariseTimelineDatesBlank,
  checkNoUnresolvedConflictOnLiveIpo, HIGH_VALUE_FIELDS, LIVE_STATUSES,
  checkIssueSizeSegmentFloor, checkIssueSizeSharesConsistency,
  checkIssueSizeSourceCapability,
  checkLotBandSebiWindow, checkCorporateActionShape,
  classifyRouteResponse, classifyVerdictLeak, classifyConflictNoiseRatio, checkFreshnessPerType,
  checkPm2EnvHasTz, checkPm2LogSize, pm2ProcessInTzScope, findUnreferencedDefinitions,
  checkSectorPopulatedPct, checkListedSectorMissing, checkCronScriptExecutable, checkDeadSourceHasRetireBy, isSourceDead,
  checkSegmentPopulatedForIpo, checkSegmentHasProvenance, checkSegmentMatchesDocumentBoard, pickDecidingBoardReceipt, DEAD_SOURCE_MAX_DEGRADED_CYCLES,
  findLiveCrossSourceDisagreements, ORACLE_COMPARABLE_FIELDS, normalizeCompanyKey,
  findLotDisagreements, findMinApplicationDisagreements,
  buildRunPayloads, evaluateCronExecutable,
  computeExitCode, EXIT_UNVERIFIABLE, computeSummaryCounts,
  parseStepNames, checkStepSilence, checkStepConsecutiveFailures,
  STEP_LEDGER_WINDOW_HOURS,
  crossCheckNseStatuses,
  findSameIpoTwoRows, checkIpoTitleInName, findCompanyTwoLiveRows, findNameBoundLiveRows, findUndecidedIdentityHolds, readIdentityTables,
  evaluateSourceKeyConflicts,
  findSettledFieldRewrites, SETTLED_FIELD_COLUMNS, policyWriterOnFromEnv, settledCurrentValueSql, DOCUMENT_REWRITE_COLUMNS_SQL,
  findClosedIpoDoneWithoutWalk,
  checkPublishedWithoutProvenance, classifyRowKeyProbeError, checkLiveRowWithoutProvenance,
  checkStatusClosedBeforeCloseDate,
  checkClosedWithoutListingDate,
  checkClosedPastListingDate, checkClosedWithoutCloseDate, checkBandEqualsFaceValue, checkFaceValueContradictsPage, checkLivePastListingDate, checkLiveListingBeforeOpen, checkOcrValueOverWebsite, checkListedByAgedRuleOnly, checkListedButNotOnExchange, exchangeWitnessHoldsListing, checkToolAdminStamp, checkIntermediaryBankName, checkRefusedBankName, findTypoTwinPairs, checkBookBuiltBandCollapsed, checkChittorgarhClosedOnCloseDay, checkStatusRowOlderThanDrivingDate,
  evaluateChildProvenanceOrphans,
  evaluatePlanNotPrintedOverFailedRead,
  detailBodySlug,
} from './lib/detection-floor-checks.mjs';
import { evaluateOrphanAdminOverrideRows } from './lib/orphan-admin-override-rows.mjs';
import { evaluateClosedRowReconcileFreshness } from './lib/closed-row-reconcile-freshness.mjs';
import { checkFixMergedNotServed, checkDeployFailureOpen } from './lib/fix-served-checks.mjs';
import { DEPLOY_STATUS_FILE } from './deploy-status.mjs';
import { checkPriceBand } from './lib/substance-checks.mjs';
import {
  checkPlanRankMatchesPolicy, checkWriteSourceInPolicy, checkManifestMatchesGenerator,
  lookupManifestRanks, ipoTypeKey, checkOverrideRow, validateOverrideRankSet,
} from './lib/pull-policy-checks.mjs';
import { collectRowKeyCoverage, ROW_KEYED_CHILD_TABLES } from './lib/row-key-coverage-checks.mjs';
import { extractShape, compareShape, partitionFixtures, loadHtmlFixtureEntries, summarizeCorpusShape, toPosixPath } from './lib/corpus-shape-checks.mjs';
import { findFixtureFiles } from './lib/fixture-provenance-checks.mjs';
import {
  checkScraperWakeCrontabLine, checkScraperWakeFreshness, checkScraperWakeSkippedRun,
  checkProvenanceMarkerWriteFailed, checkIssuerPageVsDocumentMismatch, aggregateWakeLogSlotResults,
  SCRAPER_WAKE_CADENCE_BY_SLOT, SCRAPER_WAKE_CADENCE_MINUTES, SCRAPER_WAKE_FRESHNESS_SLACK_MINUTES,
  SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD, PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS,
  readWakeLogSignalLines,
} from './lib/scraper-wake-detection.mjs';
import { newestWakeTimestamp } from './ops/wake-delta.mjs';
import { findListingPriceDisagreements, parseReport25Rows, listingReportUrl, listingReportWindows } from './lib/listing-price-crosscheck.mjs';
import { checkPriceJobZeroPricedStreak, PRICE_JOB_ZERO_PRICED_STREAK_THRESHOLD } from './lib/post-listing-price-checks.mjs';
import { COVER_REFUSALS_SQL, describeCoverRefusal } from './lib/cover-name-refusals.mjs';
import { CIN_REFUSALS_SQL, describeCinRefusal } from './lib/cin-refusals.mjs';
import { CIN_LEG_SQL, SHA_LEG_SQL, describeForeignDocument, mergeForeignDocumentFindings } from './lib/document-of-another-ipo.mjs';
import { collectNotApplicableDocuments, NOT_APPLICABLE_CHECK_NAME, EXTRACTABLE_DOC_TYPES_MIRROR } from './lib/not-applicable-documents.mjs';
import { adminQueueSize, formatAdminQueueBlock } from './ops/admin-queue-size.mjs';
import { ratioYieldVerdict, summarizeRatioYield, RATIO_FIXED_EXTRACTOR_VERSION, RATIO_YIELD_TRACKING_ISSUE } from './lib/ratio-yield-verdict.mjs';
import { behaviourConflictPredicate, unresolvedConflictCountSql, unresolvedConflictNoiseSql, conflictsInserted24hSql, ensureDocumentIdProbe, conflictWriterNoiseSql } from './lib/conflict-reasons.mjs';

// The three filing-extractor types this specific stuck-detection query cares about
// (never the anchor report or PRICE_BAND_AD — this check is about `scripts/extract_filing.py`
// candidates going stuck, not every AUTO_PERSIST candidate). Derived from the same
// mirror `not-applicable-documents.mjs` keeps, so there is one list in the audit for
// "what does the filing extractor handle" instead of a second hand-copied literal.
const FILING_EXTRACTOR_STUCK_TYPES = EXTRACTABLE_DOC_TYPES_MIRROR.filter(
  (t) => t !== 'ANCHOR_ALLOCATION_REPORT' && t !== 'PRICE_BAND_AD'
);
import {
  classifyRepeatedMessages, classifyConflictBacklogRatchet, nextRatchetBaseline, classifyInertDetector,
  REPEATED_MESSAGE_MAX_OCCURRENCES_24H, formatRepeatedMessagesDetail,
} from './lib/signal-health-checks.mjs';
import {
  fetchZipCentralDirectory, pdfMembers, selectMainMember, classifyOtherMembers, compareZipToRows,
  memberNameFromUrl as zipMemberNameFromUrl, formatMissing as formatZipMissing,
} from './lib/zip-member-rows.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');

const envPath = join(REPO_ROOT, 'web', '.env.local');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
if (!process.env.DATABASE_HOST && !process.env.DATABASE_URL) {
  console.error('FATAL: no DB connection configured — provide web/.env.local or DATABASE_* in the environment');
  process.exit(2);
}

const GATE = process.argv.includes('--gate');
// T-465 round 2: seeds/lowers config/conflict-backlog-baseline.json for the
// CURRENT database (current_database()) — never raises an existing entry.
const REBASELINE_CONFLICTS = process.argv.includes('--rebaseline-conflicts');
const CONFLICT_BASELINE_PATH = join(REPO_ROOT, 'config', 'conflict-backlog-baseline.json');
function readConflictBaseline() {
  try { return JSON.parse(readFileSync(CONFLICT_BASELINE_PATH, 'utf8')); }
  catch { return { databases: {} }; }
}
function writeConflictBaseline(data) {
  writeFileSync(CONFLICT_BASELINE_PATH, JSON.stringify(data, null, 2) + '\n');
}
const BASE_URL = (process.env.BASE_URL || 'https://ipodhan.com').replace(/\/$/, '');
const MAX_OFFENDERS = 8;

// Item 10: checks that compare against the PREVIOUS run need to persist
// something other than a list of failing row keys, which is all `nextState`
// carries. Without this bag their delta branch reads `undefined` every night,
// never fires, and the check looks permanently healthy — a guard that cannot
// fail. Anything put here is merged into the state file at the end of the run.
const extraState = {};
// Item 8 slice 3a: the day the ratio reader was actually wired into the
// extractor. Documents extracted before it could not carry a ratio however
// healthy the pipeline was, so they are outside this check's population
// (their backfill is slice 3b).
const RATIO_WIRING_MERGED_AT = process.env.RATIO_WIRING_MERGED_AT || '2026-09-16';
// #545: the date the RHP/DRHP extractor started emitting promoters and peers.
const PROMOTER_PEER_WIRING_MERGED_AT = process.env.PROMOTER_PEER_WIRING_MERGED_AT || '2026-09-26';

// installUtcTimestampParsing() MUST run before the pool is created / any
// query runs — it registers the process-wide OID-1114 parser (see pg-utc.mjs
// for why this and the session-level pin are both required).
installUtcTimestampParsing();

const pool = createUtcPool(
  process.env.DATABASE_HOST && process.env.DATABASE_PASSWORD
    ? {
        ...resolveDiscreteDbParams(),
        ssl: false,
        max: 4,
      }
    : { connectionString: process.env.DATABASE_URL, ssl: false, max: 4 }
);

async function assertSessionTimezoneUtc() {
  try {
    await assertUtcSession(pool);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
const q = (sql, p) => pool.query(sql, p).then((r) => r.rows);
const REAL_IPO = `offering_type = 'IPO'`;

// Findings are collected PER CHECK and emitted as ONE DIGEST per check per
// night — not one page per row. The first cut of this file paged per row: the
// T-335C checker measured ~72 Notifier pages per run against a 30-minute
// cooldown, i.e. ~72 Telegram messages every night until every legacy defect
// cleared. A channel that noisy gets muted, and a muted channel is a dead
// mechanism. See buildCheckDigest() for the severity rule (P1 only for rows
// that are NEW versus the previous run).
const findingsByCheck = new Map(); // checkId -> [{ rowKey, title, body }]
function notify(checkId, _severity, rowKey, title, body) {
  if (!findingsByCheck.has(checkId)) findingsByCheck.set(checkId, []);
  findingsByCheck.get(checkId).push({ rowKey: String(rowKey), title, body });
}

const results = []; // { id, name, status: 'PASS'|'FAIL'|'UNVERIFIABLE', detail }
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
  console.log(`[${status}] ${id} ${name}${detail ? ' — ' + detail : ''}`);
}

// Last night's failing row keys, so a digest can say what is NEW. Kept in the
// audit's own state dir on the box (same dir the cron script already owns);
// falls back to the OS temp dir off-box so a dev run never writes to /root.
const STATE_DIR = process.env.DETECTION_FLOOR_STATE_DIR
  || (existsSync('/root/data-audit-ipodhan/state') ? '/root/data-audit-ipodhan/state' : tmpdir());
const STATE_FILE = join(STATE_DIR, 'detection-floor-last-run.json');
const FINDINGS_FILE = join(STATE_DIR, 'findings-latest.json');
const RUN_DATE = istDayIso();
const REPORT_PATH = join(STATE_DIR, `run-${RUN_DATE}.log`);

// Cap per check so one runaway check (e.g. a full-table sweep with thousands
// of offenders) cannot blow up the findings file or, downstream, the number
// of rows the issue-sync script tries to render into a single GitHub issue
// body.
const FINDINGS_MAX_ROWS_PER_CHECK = 200;

function readPreviousState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function writeCurrentState(state) {
  try { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }
  catch (e) { console.log(`[STATE-WARN] could not persist ${STATE_FILE}: ${e.message} — every row will look "new" next run`); }
}

// Recurrence loop part 2 (nightly audit -> GitHub issues): a durable,
// machine-readable snapshot of tonight's run that scripts/audit-findings-to-issues.mjs
// reads. Written in the SAME try/catch shape as writeCurrentState — this file
// must never be the reason the audit itself fails or exits non-zero.
function writeFindingsLatest({ results, findingsByCheck, runDate }) {
  try {
    const failed = results.filter((r) => r.status === 'FAIL');
    const unverifiable = results.filter((r) => r.status === 'UNVERIFIABLE');
    const findings = {};
    for (const [checkId, rows] of findingsByCheck) {
      findings[checkId] = rows.slice(0, FINDINGS_MAX_ROWS_PER_CHECK).map((r) => ({
        rowKey: r.rowKey, title: r.title, body: r.body,
      }));
    }
    const payload = {
      runDate,
      generatedAt: new Date().toISOString(),
      gate: failed.length === 0 && unverifiable.length === 0 ? 'PASS' : 'FAIL',
      results,
      findings,
    };
    writeFileSync(FINDINGS_FILE, JSON.stringify(payload, null, 2));
  } catch (e) {
    console.log(`[FINDINGS-WARN] could not persist ${FINDINGS_FILE}: ${e.message} — tonight's findings will not sync to GitHub issues`);
  }
}

async function tableExists(name) {
  const rows = await q(`SELECT to_regclass($1) AS reg`, [`public.${name}`]);
  return rows[0]?.reg !== null && rows[0]?.reg !== undefined;
}

// ---- (a)/(b): live IPO vs cross-source disagreement -----------------------
// INDEPENDENT BY CONSTRUCTION. The first cut read `data_conflicts` only, and the
// T-335C checker caught it PASSing at 05:00:22Z and FAILing (Lumino, Annu) at
// 05:03:03Z on the SAME live defect: the cross-source-disagreement monitor
// resolves and re-inserts every conflict each 30-minute cycle, so there is a
// ~11-30s window with zero unresolved rows — and a dead monitor would mean a
// permanent green PASS on a live wrong-date defect.
//
// The PRIMARY signal is now this audit's OWN live fetch of ipowatch.in — a
// source the scraper does NOT ingest (scraper/src/scrapers only reads NSE,
// BSE, Moneycontrol, Chittorgarh, InvestorGain; see field-priority-matrix.ts).
// T-472 replaced the prior Chittorgarh oracle (which IS ingested — comparing
// against it proved nothing about a scraper defect) and extended the compare
// from 2 fields (dates only) to all 6 fields behind GitHub #199's cited P1
// classes: band, lot size, and issue size wrong. `data_conflicts` is a
// SECONDARY signal only. A failed oracle fetch is UNVERIFIABLE, which pages
// (blocker 1) — never a silent PASS.
const IPOWATCH_SITEMAP_URL = 'https://ipowatch.in/sitemap.xml';
// Identifies this as the nightly audit, not a scrape masquerading as a browser
// — ipowatch is a courtesy oracle, not a scraper source, and the fetch volume
// here is bounded (one page per matched live IPO), so there is no reason to
// disguise it.
const IPOWATCH_HEADERS = {
  'User-Agent': 'IPODhan-detection-floor-audit/1.0 (+https://ipodhan.com; non-ingested cross-check, see scripts/audit-detection-floor.mjs)',
  Accept: 'text/html',
};
// Delay between successive detail-page requests so this audit does not hammer
// ipowatch with a back-to-back burst (round-2 review note). Configurable for
// tests/local runs; the nightly cron uses the 400ms default.
const IPOWATCH_REQUEST_DELAY_MS = Number(process.env.IPOWATCH_REQUEST_DELAY_MS ?? 400);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A matched-but-unreadable share this high means the page template likely
// changed under us — the check would otherwise shrink to near-nothing without
// ever going UNVERIFIABLE. Named, not a magic number.
const IPOWATCH_COVERAGE_WARN_THRESHOLD = 0.5;

async function fetchIpowatchHtml(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  const res = await fetch(url, { signal: ctrl.signal, headers: IPOWATCH_HEADERS }).finally(() => clearTimeout(t));
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

// Fetches ipowatch's own figures for the SAME companies our `ipoRows` name —
// never the whole site. The IPO sitemaps map company name -> detail-page URL; only detail pages for names we can match
// against our own live IPOs are fetched, so this stays bounded to however
// many IPOs are actually live tonight, not every IPO ipowatch tracks.
//
// A detail page whose key-facts block cannot be parsed at all (structural
// failure — wrong page, redesign) is skipped from oracleRows rather than
// silently contributing nulls: skipping means the company is simply not
// compared this run (same as "not found"), not a false PASS on a broken parse.
async function fetchOracleRows(ipoRows) {
  const index = [];
  for (const url of parseIpowatchSitemapIndex(await fetchIpowatchHtml(IPOWATCH_SITEMAP_URL))) {
    await sleep(IPOWATCH_REQUEST_DELAY_MS);
    index.push(...parseIpowatchIpoSitemap(await fetchIpowatchHtml(url)));
  }
  if (index.length === 0) throw new Error('ipowatch sitemaps name no IPO page — site shape likely changed');

  const indexByKey = new Map();
  for (const entry of index) {
    const k = normalizeCompanyKey(entry.companyName);
    if (k && !indexByKey.has(k)) indexByKey.set(k, entry);
  }

  const out = [];
  let unparseable = 0;
  let matched = 0;
  let first = true;
  for (const ipo of ipoRows) {
    const entry = indexByKey.get(normalizeCompanyKey(ipo.companyName));
    if (!entry) continue;
    matched += 1;
    if (!first) await sleep(IPOWATCH_REQUEST_DELAY_MS);
    first = false;
    let detailHtml;
    try {
      detailHtml = await fetchIpowatchHtml(entry.detailUrl);
    } catch {
      continue; // this one company's page is unreachable; not a whole-audit failure
    }
    const values = parseIpowatchDetail(detailHtml);
    if (!values) {
      unparseable += 1;
      continue;
    }
    out.push({ companyName: entry.companyName, values });
  }

  const coverageWarning = computeOracleCoverageWarning(
    { liveCount: ipoRows.length, matched, unparseable }, IPOWATCH_COVERAGE_WARN_THRESHOLD);

  return { rows: out, matchedFromIndex: index.length, matched, unparseable, coverageWarning };
}

async function checkA_B() {
  const name = `live IPO open/close/band/lot/issue-size agree with the independent non-ingested oracle (ipowatch.in; fields: ${ORACLE_COMPARABLE_FIELDS.join(', ')})`;

  const ipoRows = (await q(
    `SELECT id, company_name AS "companyName", status, segment,
            open_date AS "openDate", close_date AS "closeDate",
            price_range_min AS "priceRangeMin", price_range_max AS "priceRangeMax",
            lot_size AS "lotSize", issue_size AS "issueSize"
       FROM ipos
      WHERE hidden_at IS NULL AND ${REAL_IPO} AND status IN ('${LIVE_STATUSES.join("','")}')`
  )).map((r) => ({
    id: r.id, companyName: r.companyName, status: r.status, segment: r.segment,
    values: {
      openDate: r.openDate, closeDate: r.closeDate,
      priceRangeMin: r.priceRangeMin, priceRangeMax: r.priceRangeMax,
      lotSize: r.lotSize, issueSize: r.issueSize,
    },
  }));

  let oracleRows;
  let oracleFetchNote = '';
  try {
    const fetched = await fetchOracleRows(ipoRows);
    oracleRows = fetched.rows;
    if (fetched.unparseable > 0) {
      oracleFetchNote = `; ${fetched.unparseable} matched ipowatch page(s) could not be parsed and were excluded, not silently passed`;
    }
    if (fetched.coverageWarning) {
      oracleFetchNote += `; WARN: ${fetched.coverageWarning}`;
    }
  } catch (e) {
    record('a_b_live_conflict', name, 'UNVERIFIABLE',
      `could not reach the independent oracle (${e.message}) — this check is BLIND tonight, not passing`);
    record('a_b_min_application', 'live IPO minimum retail application agrees with the independent non-ingested oracle (ipowatch.in)', 'UNVERIFIABLE',
      `could not reach the independent oracle (${e.message}) — this check is BLIND tonight, not passing`);
    return;
  }

  // SECONDARY — best-effort; its absence must never blind the primary signal.
  let conflictRows = [];
  let conflictSignalAvailable = false;
  if (await tableExists('data_conflicts')) {
    conflictSignalAvailable = true;
    const fieldList = HIGH_VALUE_FIELDS.map((f) => `'${f}'`).join(',');
    conflictRows = await q(
      `SELECT c.ipo_id AS "ipoId", i.company_name AS "companyName", c.field_name AS "fieldName",
              c.source1, c.value1, c.source2, c.value2
         FROM data_conflicts c
         JOIN ipos i ON i.id = c.ipo_id AND i.hidden_at IS NULL AND i.${REAL_IPO}
        WHERE c.resolved_at IS NULL
          AND ${behaviourConflictPredicate('c')}
          AND c.field_name IN (${fieldList})
          AND i.status IN ('${LIVE_STATUSES.join("','")}')`
    );
  }

  const fieldViolations = findLiveCrossSourceDisagreements({ ipoRows, oracleRows, conflictRows, oracleName: 'IPOWATCH' });
  // T-506 (#415): the lot pair is compared separately from the generic field
  // loop — ipowatch's figure is a minimum-BID-shares figure, not the exchange
  // lot, so it must be divided by the segment's minimum-application-lot
  // multiplier before comparison (see ORACLE_COMPARABLE_FIELDS comment).
  const lotViolations = findLotDisagreements({ ipoRows, oracleRows });
  const violations = [...fieldViolations, ...lotViolations];
  for (const v of violations) {
    notify('a_b_live_conflict', 'P1', `${v.ipoId}-${v.fieldName}`,
      `Live IPO "${v.companyName}" publishes a disputed ${v.fieldName}`, v.message);
  }
  const primary = violations.filter((v) => v.signal === 'oracle').length;
  const detail = `${violations.length} violation(s) (${primary} from this audit's own live oracle comparison over `
    + `${oracleRows.length} matched oracle rows vs ${ipoRows.length} live IPOs, ${violations.length - primary} `
    + `data_conflicts-only${conflictSignalAvailable ? '' : '; data_conflicts absent'})${oracleFetchNote}`
    + (violations.length ? `: ${violations.slice(0, MAX_OFFENDERS).map((v) => v.message).join('; ')}` : '');
  record('a_b_live_conflict', name, violations.length === 0 ? 'PASS' : 'FAIL', detail);

  // (b) SEPARATE check, its own PASS/FAIL: our derived minimum RETAIL
  // application (exchange lot x segment multiplier) vs ipowatch's own
  // "minimum bid is N Shares" figure. Same oracle fetch, no second HTTP round.
  const minAppName = 'live IPO minimum retail application (lot_size x segment multiplier) agrees with the independent non-ingested oracle (ipowatch.in)';
  const minAppViolations = findMinApplicationDisagreements({ ipoRows, oracleRows });
  for (const v of minAppViolations) {
    notify('a_b_min_application', 'P1', `${v.ipoId}-${v.fieldName}`,
      `Live IPO "${v.companyName}" publishes a disputed minimum retail application`, v.message);
  }
  record('a_b_min_application', minAppName, minAppViolations.length === 0 ? 'PASS' : 'FAIL',
    `${minAppViolations.length} violation(s) over ${oracleRows.length} matched oracle rows vs ${ipoRows.length} live IPOs${oracleFetchNote}`
    + (minAppViolations.length ? `: ${minAppViolations.slice(0, MAX_OFFENDERS).map((v) => v.message).join('; ')}` : ''));
}

// ---- (c): issue_size plausibility -------------------------------------------
async function checkC() {
  const rows = await q(
    `SELECT id, company_name, slug, status, segment, issue_size AS "issueSize", price_range_max AS "priceRangeMax",
            (SELECT s.shares_offered FROM subscriptions s WHERE s.ipo_id = i.id AND s.shares_offered IS NOT NULL
              ORDER BY s.timestamp DESC LIMIT 1) AS "sharesOffered",
            -- The RAW listing_performance.issue_price, so the floor message can
            -- test the share-count reading instead of asserting it. LATERAL, not
            -- a plain LEFT JOIN: a second listing_performance row for one IPO
            -- would multiply this query's rows and silently inflate the coverage
            -- denominator item 14 slice 4 added. Today staging has 255 rows over
            -- 255 distinct IPOs (zero duplicates), but that is a fact about
            -- today's data, not a constraint.
            lp.issue_price AS authoritative_issue_price
       FROM ipos i
       LEFT JOIN LATERAL (
         SELECT issue_price FROM listing_performance
          WHERE ipo_id = i.id
          ORDER BY id DESC
          LIMIT 1
       ) lp ON true
      WHERE i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const floorOffenders = [];
  const consistencyOffenders = [];
  for (const r of rows) {
    const v1 = checkIssueSizeSegmentFloor(r);
    if (v1) { floorOffenders.push(`"${r.company_name}" — ${v1}`); notify('c_issue_size_floor', 'P1', r.id, `issue_size below segment floor: ${r.company_name}`, v1); }
  }
  // Item 14 slice 4: coverage is part of the verdict. This check examined 24 of
  // 277 production rows (8.7%) while reporting a bare "0 violation(s)", and it
  // skipped the exact rows c_issue_size_floor was failing on.
  const consistency = summariseIssueSizeConsistency(rows);
  for (const { row, message } of consistency.violations) {
    consistencyOffenders.push(`"${row.company_name}" — ${message}`);
    notify('c_issue_size_consistency', 'P1', row.id, `issue_size inconsistent with shares x price: ${row.company_name}`, message);
  }
  record('c_issue_size_floor', 'issue_size >= segment-appropriate floor', floorOffenders.length === 0 ? 'PASS' : 'FAIL',
    `${floorOffenders.length} violation(s)` + (floorOffenders.length ? `: ${floorOffenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
  record('c_issue_size_consistency', 'issue_size (total incl. OFS) is within 0.75x-3.0x of shares_offered (net public offer) x price_range_max', consistency.status,
    consistency.detail + (consistencyOffenders.length ? `: ${consistencyOffenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// ---- (c): fresh issue + OFS = issue size (F-51). Reads only stored values, never report 82. -------------
async function checkC_freshOfsReconciliation() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.issue_size AS "issueSize", d.fresh_issue AS "freshIssue", d.ofs_issue AS "ofsIssue"
       FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
      WHERE i.hidden_at IS NULL AND i.${REAL_IPO}`
  );
  const result = summariseFreshOfsReconciliation(rows);
  for (const { row, message } of result.violations) {
    notify('c_fresh_ofs_reconciliation', 'P1', row.id, `fresh + OFS does not equal issue size: ${row.company_name}`, message);
  }
  record('c_fresh_ofs_reconciliation', 'fresh issue + OFS equals issue size within 0.5% (stored values only)', result.status,
    result.detail + (result.violations.length ? `: ${result.violations.slice(0, MAX_OFFENDERS).map((v) => `"${v.row.company_name}" - ${v.message}`).join('; ')}` : ''));
}

// ---- (c): timeline dates blank past their expected day. Reads only stored values. ------------------------
async function checkC_timelineDatesBlank() {
  const rows = await q(
    `SELECT i.id, i.company_name AS "companyName", i.slug, i.close_date AS "closeDate",
            d.basis_of_allotment_date AS "basisOfAllotmentDate", d.initiation_of_refunds_date AS "initiationOfRefundsDate",
            d.credit_of_shares_date AS "creditOfSharesDate"
       FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
      WHERE i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('CLOSED', 'LISTED')`
  );
  const result = summariseTimelineDatesBlank(rows.map((r) => ({ ...r, closeDate: r.closeDate instanceof Date ? istDayIso(r.closeDate) : r.closeDate })), RUN_DATE);
  for (const { row, message } of result.violations) {
    notify('c_timeline_dates_blank', 'P2', row.id, `timeline date blank past due: ${row.companyName}`, message);
  }
  record('c_timeline_dates_blank', 'CLOSED/LISTED IPO has basis, refund and credit dates once close + 2/4/6 days has passed', result.status,
    result.detail + (result.violations.length ? `: ${result.violations.slice(0, MAX_OFFENDERS).map((v) => `"${v.row.slug}" - ${v.message}`).join('; ')}` : ''));
}

// ---- (c, source capability): current issueSize provenance vs field-manifest -
// capability (item 14, #728 class). Reads capability directly from
// field-manifest.json — never hard-codes BSE — so a future manifest edit
// (adding/removing a capable source for this field) changes this check's
// population without a code change.
let ISSUE_SIZE_MANIFEST_CAPABILITY;
let ISSUE_SIZE_MANIFEST_READ_ERROR;
function loadIssueSizeManifestCapability() {
  if (ISSUE_SIZE_MANIFEST_CAPABILITY !== undefined || ISSUE_SIZE_MANIFEST_READ_ERROR) return;
  try {
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'scraper', 'config', 'field-manifest.json'), 'utf8'));
    ISSUE_SIZE_MANIFEST_CAPABILITY = manifest?.fields?.['ipos.issue_size']?.capability ?? null;
    if (!ISSUE_SIZE_MANIFEST_CAPABILITY) ISSUE_SIZE_MANIFEST_READ_ERROR = 'field-manifest.json has no fields["ipos.issue_size"].capability entry';
  } catch (e) {
    ISSUE_SIZE_MANIFEST_READ_ERROR = e.message;
  }
}

// field_sources.row_key ships in 20260910043758_salty_shen (#1055: prod was 19 migrations behind
// main and did not have it, which threw 'column fs.row_key does not exist' and, before main()
// isolated each check, aborted every check after this one). Not-applied -> PASS, not-applicable;
// applied-but-fails, or unknown state -> UNVERIFIABLE (#947's class, same shape as
// checkSourceKeyConflicts' 0053 gate).
const FIELD_SOURCES_ROW_KEY_MIGRATION = '20260910043758_salty_shen';
async function checkC_issueSizeSourceCapability() {
  loadIssueSizeManifestCapability();
  const name = 'ipos.issue_size current provenance source is manifest-capable for ipos.issue_size (field-manifest.json)';
  if (ISSUE_SIZE_MANIFEST_READ_ERROR) {
    record('c_issue_size_noncapable_source', name, 'UNVERIFIABLE', `field-manifest.json not readable: ${ISSUE_SIZE_MANIFEST_READ_ERROR}`);
    return;
  }
  let rows;
  try {
    rows = await q(
      `SELECT i.id, i.company_name, i.slug, i.status, i.segment, i.issue_size AS "issueSize",
              fs.source AS "issueSizeSource"
         FROM ipos i
         LEFT JOIN field_sources fs
           ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.row_key = '' AND fs.field_name = 'issueSize'
        WHERE i.hidden_at IS NULL AND ${REAL_IPO}`
    );
  } catch (e) {
    if (e.code === '42703' || e.code === '42P01') {
      const applied = await isMigrationApplied(FIELD_SOURCES_ROW_KEY_MIGRATION);
      if (applied === false) {
        record('c_issue_size_noncapable_source', name, 'PASS',
          `not applicable — migration ${FIELD_SOURCES_ROW_KEY_MIGRATION} (field_sources.row_key) not applied on this database`);
        return;
      }
      record('c_issue_size_noncapable_source', name, 'UNVERIFIABLE',
        `field_sources.row_key read failed (migration applied=${applied}): ${e.message}`);
      return;
    }
    record('c_issue_size_noncapable_source', name, 'UNVERIFIABLE', `field_sources read failed: ${e.message}`);
    return;
  }
  const offenders = [];
  for (const r of rows) {
    const row = { source: r.issueSizeSource, issueSize: r.issueSize };
    const v = checkIssueSizeSourceCapability(row, ISSUE_SIZE_MANIFEST_CAPABILITY);
    if (v) {
      const identity = `${r.slug ?? r.id} (status=${r.status}, segment=${r.segment ?? 'NULL'})`;
      offenders.push(`${identity} — ${v}`);
      notify('c_issue_size_noncapable_source', 'P1', r.id, `issue_size sourced from a non-capable source: ${r.company_name}`, `${identity} — ${v}`);
    }
  }
  record('c_issue_size_noncapable_source', name, offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} of ${rows.length} IPO row(s) currently source issueSize from a source field-manifest.json ranks non-capable`
      + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// ---- c_upcoming_source_drift (#349) -----------------------------------------
// Karamtara's issue_size sat stale at 1,750 Cr for 4+ days after the issuer
// cut it to 875 Cr — every 30-min cycle since left the wrong figure in place
// (#349). c_issue_size_floor/c_issue_size_consistency (checkC above) only
// catch a stored value that is implausible in isolation; they never re-check
// a plausible-but-STALE value against the live source. This check does: it
// fetches chittorgarh.com's own IPO detail page for every live IPO and
// compares its printed "Total Issue Size" against ipos.issue_size (OD-73/
// OD-74 rank DOC then CHITTORGARH for this field, so CHITTORGARH is the
// legitimate current source for the rows that are not DOC-sourced).
//
// Spec: docs/design/data-sourcing-pull-model.md issue_size rank (OD-74),
// OD-73/OD-75. signal-ownership.md R1: a failure is named by identity
// (slug, stored vs page value, provenance source/date), never a bare count.
const CHITTORGARH_DETAIL_HEADERS = {
  'User-Agent': 'IPODhan-detection-floor-audit/1.0 (+https://ipodhan.com; non-ingested cross-check, see scripts/audit-detection-floor.mjs)',
  Accept: 'text/html',
};
// Politeness delay between successive Chittorgarh detail-page fetches — same
// convention as IPOWATCH_REQUEST_DELAY_MS (checkA_B): configurable for
// tests/local runs, the nightly cron uses the 400ms default.
const CHITTORGARH_DETAIL_REQUEST_DELAY_MS = Number(process.env.CHITTORGARH_DETAIL_REQUEST_DELAY_MS ?? 400);

async function fetchChittorgarhDetailHtml(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  const res = await fetch(url, { signal: ctrl.signal, headers: CHITTORGARH_DETAIL_HEADERS }).finally(() => clearTimeout(t));
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

async function checkUpcomingSourceDrift() {
  const name = `live IPO ipos.issue_size agrees with the Chittorgarh detail-page "Total Issue Size" figure (tolerance Rs ${ROUNDING_TOLERANCE_RUPEES.toLocaleString('en-IN')} — the smallest difference CG's 2-decimal-crore print format can express)`;

  let rows;
  try {
    rows = await q(
      `SELECT i.id, i.company_name AS "companyName", i.slug, i.status,
              i.issue_size AS "issueSize", fs.source AS "issueSizeSource",
              fs.updated_at AS "issueSizeUpdatedAt"
         FROM ipos i
         LEFT JOIN field_sources fs
           ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.row_key = '' AND fs.field_name = 'issueSize'
        WHERE i.hidden_at IS NULL AND ${REAL_IPO} AND i.status IN ('${LIVE_STATUSES.join("','")}')`
    );
  } catch (e) {
    record('c_upcoming_source_drift', name, 'UNVERIFIABLE', `ipos/field_sources read failed: ${e.message}`);
    return;
  }
  const ipoRows = rows.map((r) => ({
    id: r.id, companyName: r.companyName, slug: r.slug, issueSize: r.issueSize,
    issueSizeSource: r.issueSizeSource, issueSizeUpdatedAt: r.issueSizeUpdatedAt,
    normalizedKey: normalizeCompanyKey(r.companyName),
  }));

  let calendar;
  try {
    calendar = await fetchOracleCalendar();
  } catch (e) {
    record('c_upcoming_source_drift', name, 'UNVERIFIABLE',
      `could not reach chittorgarh.com's dashboard at all (${e.message}) — this check is BLIND tonight, not passing`);
    return;
  }
  if (calendar.entries.length === 0) {
    record('c_upcoming_source_drift', name, 'UNVERIFIABLE',
      'chittorgarh.com dashboard returned zero entries for both segments — page shape likely changed, this check is BLIND tonight');
    return;
  }
  const dashboardByKey = new Map();
  for (const entry of calendar.entries) {
    const k = normalizeCompanyKey(entry.name);
    if (k && !dashboardByKey.has(k)) dashboardByKey.set(k, entry);
  }

  const pageResultsByKey = new Map();
  let first = true;
  for (const ipo of ipoRows) {
    const entry = dashboardByKey.get(ipo.normalizedKey);
    if (!entry) continue; // not on chittorgarh's live dashboard at all — outside this check's reach
    if (!first) await sleep(CHITTORGARH_DETAIL_REQUEST_DELAY_MS);
    first = false;
    try {
      const html = await fetchChittorgarhDetailHtml(entry.sourceUrl);
      const parsed = parseChittorgarhIssueSizeDetail(html);
      pageResultsByKey.set(ipo.normalizedKey, parsed ? { ok: true, parsed } : { ok: false, reason: 'unparseable' });
    } catch {
      pageResultsByKey.set(ipo.normalizedKey, { ok: false, reason: 'unreachable' });
    }
  }

  const result = evaluateUpcomingSourceDrift({ ipoRows, pageResultsByKey });
  const dashboardNote = calendar.ok ? '' : `; WARN: chittorgarh dashboard fetch partial (${calendar.errors.join('; ')})`;

  if (result.totalLiveIpos === 0) {
    record('c_upcoming_source_drift', name, 'PASS', `not applicable — 0 live IPOs${dashboardNote}`);
    return;
  }
  if (result.noneMatched) {
    record('c_upcoming_source_drift', name, 'UNVERIFIABLE',
      `${result.totalLiveIpos} live IPO(s) exist but 0 were matched on chittorgarh.com's dashboard — this check is BLIND tonight, not passing`
      + `${dashboardNote}: ${result.unmatchedSlugs.slice(0, 10).map((s) => `"${s}"`).join(', ')}`);
    return;
  }
  if (result.allUnreachable) {
    record('c_upcoming_source_drift', name, 'UNVERIFIABLE',
      `all ${result.examined} matched Chittorgarh detail page(s) were unreachable/unparseable — this check is BLIND tonight, not passing${dashboardNote}: ${result.unreadable.slice(0, MAX_OFFENDERS).join(', ')}`);
    return;
  }

  for (const v of result.violations) {
    notify('c_upcoming_source_drift', 'P1', v.ipoId, `Live IPO "${v.companyName}" carries a stale issue_size vs Chittorgarh`, v.message);
  }
  const detail = `${result.violations.length} violation(s) over ${result.consideredForVerdict} of ${result.examined} matched-and-readable `
    + `Chittorgarh detail page(s) (${ipoRows.length} live IPOs total, ${result.unreachable} unreachable, ${result.unparseable} unparseable, excluded not passed)${dashboardNote}`
    + (result.unreadable.length ? `; not read: ${result.unreadable.slice(0, MAX_OFFENDERS).join(', ')}` : '')
    + (result.violations.length ? `: ${result.violations.slice(0, MAX_OFFENDERS).map((v) => v.message).join('; ')}` : '');
  record('c_upcoming_source_drift', name, result.violations.length === 0 ? 'PASS' : 'FAIL', detail);
}

// ---- (d): lot x band SEBI window + corporate-action shape -------------------
async function checkD() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.offering_type AS "offeringType", i.segment, i.listing_exchanges AS "listingExchanges",
            i.lot_size AS "lotSize", i.price_range_min AS "priceRangeMin", i.price_range_max AS "priceRangeMax",
            CASE WHEN i.open_date IS NOT NULL AND i.close_date IS NOT NULL
                 THEN (i.close_date - i.open_date) ELSE NULL END AS "windowDays"
       FROM ipos i WHERE i.hidden_at IS NULL AND i.offering_type = 'IPO'`
  );
  const lotOffenders = [];
  const shapeOffenders = [];
  for (const r of rows) {
    const v1 = checkLotBandSebiWindow(r);
    if (v1) { lotOffenders.push(`"${r.company_name}" — ${v1}`); notify('d_lot_band_window', 'P1', r.id, `lot x band outside SEBI window: ${r.company_name}`, v1); }
    const v2 = checkCorporateActionShape(r);
    if (v2) { shapeOffenders.push(`"${r.company_name}" — ${v2}`); notify('d_corporate_action_shape', 'P1', r.id, `corporate-action shape typed as IPO: ${r.company_name}`, v2); }
  }
  record('d_lot_band_window', 'lot_size x price_range_max within the segment SEBI retail window', lotOffenders.length === 0 ? 'PASS' : 'FAIL',
    `${lotOffenders.length} violation(s)` + (lotOffenders.length ? `: ${lotOffenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
  record('d_corporate_action_shape', 'no offering_type=IPO row matches the corporate-action shape', shapeOffenders.length === 0 ? 'PASS' : 'FAIL',
    `${shapeOffenders.length} violation(s)` + (shapeOffenders.length ? `: ${shapeOffenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// #1256's core: status is forward-only on every writer (0a8b3ff8), so the ONLY
// legitimate way a row already written CLOSED moves out of that state is a real
// close_date extension from a source, applied on the next walk cycle. If the
// walk misses that cycle, the row is stuck CLOSED while close_date says the
// offer is still open today or later — this check is the next-morning catch for
// exactly that miss. Names each offending IPO (slug, status, close_date) per
// signal-ownership.md R1 — never a bare count.
async function checkD_statusClosedBeforeCloseDate() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status,
            to_char(i.close_date, 'YYYY-MM-DD') AS "closeDate"
       FROM ipos i
      WHERE i.status = 'CLOSED' AND i.close_date IS NOT NULL AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkStatusClosedBeforeCloseDate({ status: r.status, closeDate: r.closeDate, todayIst: RUN_DATE });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}, status=${r.status}, close_date=${r.closeDate}) — ${v}`);
      notify('d_status_closed_before_close_date', 'P1', r.id, `CLOSED with close_date today/future: ${r.company_name}`, v);
    }
  }
  record('d_status_closed_before_close_date', 'no CLOSED IPO has a close_date that is today or later (IST) — a missed extension', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// Stuck CLOSED: no listing_date more than 30 days after close. Names each IPO (signal-ownership.md R1).
async function checkD_closedWithoutListingDate() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status,
            to_char(i.close_date, 'YYYY-MM-DD') AS "closeDate",
            to_char(i.listing_date, 'YYYY-MM-DD') AS "listingDate"
       FROM ipos i
      WHERE i.status = 'CLOSED' AND i.listing_date IS NULL AND i.close_date IS NOT NULL
        AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkClosedWithoutListingDate({ status: r.status, closeDate: r.closeDate, listingDate: r.listingDate, todayIst: RUN_DATE });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}, close_date=${r.closeDate}) — ${v}`);
      notify('d_closed_without_listing_date', 'P2', r.id, `CLOSED with no listing date: ${r.company_name}`, v);
    }
  }
  record('d_closed_without_listing_date', 'no visible CLOSED IPO is still without a listing_date 30+ days after close_date', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// OD-190: CLOSED with a passed listing date and no listing price. Names each IPO (signal-ownership.md R1).
async function checkD_closedPastListingDate() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status,
            to_char(i.listing_date, 'YYYY-MM-DD') AS "listingDate",
            (COALESCE(i.listing_price_historical, 0) > 0
             OR EXISTS (SELECT 1 FROM listing_performance lp WHERE lp.ipo_id = i.id AND COALESCE(lp.listing_price, 0) > 0)) AS "hasListingPrice"
       FROM ipos i
      WHERE i.status = 'CLOSED' AND i.listing_date IS NOT NULL AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkClosedPastListingDate({ status: r.status, listingDate: r.listingDate, hasListingPrice: r.hasListingPrice, todayIst: RUN_DATE });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}, listing_date=${r.listingDate}) — ${v}`);
      notify('d_closed_past_listing_date', 'P2', r.id, `CLOSED past its listing date with no listing price: ${r.company_name}`, v);
    }
  }
  record('d_closed_past_listing_date', 'no visible CLOSED IPO is 3+ days past its listing_date without a listing price (OD-190)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// A46: UPCOMING or OPEN with a passed listing date. Names each IPO (signal-ownership.md R1).
async function checkD_livePastListingDate() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status,
            to_char(i.listing_date, 'YYYY-MM-DD') AS "listingDate", to_char(i.open_date, 'YYYY-MM-DD') AS "openDate"
       FROM ipos i
      WHERE i.status IN ('UPCOMING', 'OPEN') AND i.listing_date IS NOT NULL AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkLivePastListingDate({ status: r.status, listingDate: r.listingDate, openDate: r.openDate, todayIst: RUN_DATE });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}, listing_date=${r.listingDate}) — ${v}`);
      notify('d_live_past_listing_date', 'P2', r.id, `${r.status} past its listing date: ${r.company_name}`, v);
    }
  }
  record('d_live_past_listing_date', 'no visible UPCOMING or OPEN IPO has a listing_date that already passed (A46)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// A46-W7: UPCOMING or OPEN with a listing date before its open date. Names each IPO (signal-ownership.md R1).
async function checkD_liveListingBeforeOpen() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status,
            to_char(i.listing_date, 'YYYY-MM-DD') AS "listingDate", to_char(i.open_date, 'YYYY-MM-DD') AS "openDate"
       FROM ipos i
      WHERE i.status IN ('UPCOMING', 'OPEN') AND i.listing_date IS NOT NULL AND i.open_date IS NOT NULL AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkLiveListingBeforeOpen({ status: r.status, listingDate: r.listingDate, openDate: r.openDate });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}, open_date=${r.openDate}, listing_date=${r.listingDate}) — ${v}`);
      notify('d_live_listing_before_open', 'P2', r.id, `${r.status} with listing date before open date: ${r.company_name}`, v);
    }
  }
  record('d_live_listing_before_open', 'no visible UPCOMING or OPEN IPO has a listing_date earlier than its open_date (A46-W7)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// E-ocr-date: an OCR or MIXED document value stored over a website-stated value (open conflict). Names every member.
async function checkD_ocrValueOverWebsite() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, fs.field_name AS "fieldName", fs.source::text AS "winnerSource",
            fs.data_lineage->'ocr'->>'sourceText' AS "ocrKind",
            c.source1::text AS "conflictSource1", c.value1 AS "conflictValue1", c.source2::text AS "conflictSource2", c.value2 AS "conflictValue2"
       FROM field_sources fs
       JOIN ipos i ON i.id = fs.ipo_id AND i.hidden_at IS NULL AND i.${REAL_IPO}
       JOIN data_conflicts c ON c.ipo_id = fs.ipo_id AND c.table_name = fs.table_name AND c.resolved_at IS NULL
                            AND lower(replace(c.field_name, '_', '')) = lower(replace(fs.field_name, '_', ''))
      WHERE fs.table_name IN ('ipos', 'ipo_details') AND fs.source = 'DRHP' AND fs.data_lineage->'ocr'->>'sourceText' IN ('OCR', 'MIXED')`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkOcrValueOverWebsite(r);
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}) — ${v}`);
      notify('d_ocr_value_over_website', 'P2', r.id, `OCR document value over a website value: ${r.company_name}`, v);
    }
  }
  record('d_ocr_value_over_website', 'no stored value is an OCR or MIXED document read that overrode a website-stated value (E-ocr-date)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// A46-W6: CLOSED with no close date. Names each IPO (signal-ownership.md R1).
async function checkD_closedWithoutCloseDate() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status, to_char(i.listing_date, 'YYYY-MM-DD') AS "listingDate",
            to_char(i.close_date, 'YYYY-MM-DD') AS "closeDate"
       FROM ipos i
      WHERE i.status = 'CLOSED' AND i.close_date IS NULL AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkClosedWithoutCloseDate({ status: r.status, closeDate: r.closeDate, listingDate: r.listingDate });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}, listing_date=${r.listingDate ?? 'none'}) — ${v}`);
      notify('d_closed_without_close_date', 'P2', r.id, `CLOSED with no close date: ${r.company_name}`, v);
    }
  }
  record('d_closed_without_close_date', 'no visible CLOSED IPO is without a close_date (A46-W6)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// A25b: a face value stored as the price band (floor = cap = face value). Names every member.
async function checkD_bandEqualsFaceValue() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.price_range_min AS "priceMin", i.price_range_max AS "priceMax", i.face_value AS "faceValue"
       FROM ipos i
      WHERE i.price_range_min = i.price_range_max AND i.price_range_min = i.face_value AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkBandEqualsFaceValue({ priceMin: r.priceMin, priceMax: r.priceMax, faceValue: r.faceValue });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}) — ${v}`);
      notify('d_band_equals_face_value', 'P2', r.id, `Price band equals the face value: ${r.company_name}`, v);
    }
  }
  record('d_band_equals_face_value', 'no visible IPO stores its face value as the price band (A25b)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// E-listed-face-value-10: the stored face value against the value the IPO's own Chittorgarh source row states (STATED only).
// An admin-set value is a decision, not a defect, so it is skipped. Reads 0 candidates for an IPO with no CHITTORGARH source row.
async function checkD_faceValueContradictsPage() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.face_value AS "faceValue", r.fields->'face_value'->>'value' AS "pageFaceValue"
       FROM ipos i
       JOIN ipo_source_rows r ON r.ipo_id = i.id AND r.source_type = 'CHITTORGARH' AND r.fields->'face_value'->>'status' = 'STATED'
      WHERE i.hidden_at IS NULL AND ${REAL_IPO} AND i.face_value IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'faceValue' AND fs.source::text = 'ADMIN')`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkFaceValueContradictsPage({ faceValue: r.faceValue, pageFaceValue: r.pageFaceValue });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}) — ${v}`);
      notify('d_face_value_contradicts_page', 'P2', r.id, `Face value contradicts the Chittorgarh page: ${r.company_name}`, v);
    }
  }
  record('d_face_value_contradicts_page', 'no visible IPO stores a face value its own Chittorgarh source row states differently (E-listed-face-value-10)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// A46: LISTED resting on the OD-199 aged-date rule alone. Names EVERY such IPO with its close date.
async function checkD_listedByAgedRuleOnly() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status, to_char(i.close_date, 'YYYY-MM-DD') AS "closeDate",
            fs.source::text AS "listingDateSource",
            (COALESCE(i.listing_price_historical, 0) > 0
             OR EXISTS (SELECT 1 FROM listing_performance lp WHERE lp.ipo_id = i.id AND COALESCE(lp.listing_price, 0) > 0)) AS "hasListingPrice",
            EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fs.witnesses) = 'array' THEN fs.witnesses ELSE '[]'::jsonb END) w
                     WHERE w->>'source' IN ('NSE', 'BSE')
                       AND (left(w->>'value', 10) = to_char(i.listing_date, 'YYYY-MM-DD') OR w->>'outcome' = 'LISTED_ON_EXCHANGE')) AS "exchangeWitnessesDate"
       FROM ipos i
       LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
      WHERE i.status = 'LISTED' AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkListedByAgedRuleOnly({ status: r.status, hasListingPrice: r.hasListingPrice, listingDateSource: r.listingDateSource, exchangeWitnessesDate: r.exchangeWitnessesDate, closeDate: r.closeDate });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}) — ${v}`);
      notify('d_listed_by_aged_rule_only', 'P3', r.id, `LISTED on the 30-day rule only: ${r.company_name}`, v);
    }
  }
  record('d_listed_by_aged_rule_only', 'every LISTED IPO has a listing price or an exchange-stated listing date (A46, OD-199)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// OD-234: LISTED while both exchanges answered "not listed" (fresh NOT_LISTED witnesses). Names EVERY such IPO.
async function checkD_listedButNotOnExchange() {
  const fresh = (ex) => `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fs.witnesses) = 'array' THEN fs.witnesses ELSE '[]'::jsonb END) w
                     WHERE w->>'source' = '${ex}' AND w->>'outcome' = 'NOT_LISTED' AND (w->>'at')::timestamptz >= now() - interval '7 days')`;
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status, to_char(i.close_date, 'YYYY-MM-DD') AS "closeDate",
            fs.source::text AS "listingDateSource",
            (COALESCE(i.listing_price_historical, 0) > 0
             OR EXISTS (SELECT 1 FROM listing_performance lp WHERE lp.ipo_id = i.id AND COALESCE(lp.listing_price, 0) > 0)) AS "hasListingPrice",
            fs.witnesses AS "witnesses", to_char(i.listing_date, 'YYYY-MM-DD') AS "listingDate",
            to_char(i.open_date, 'YYYY-MM-DD') AS "openDate",
            to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS "today",
            ${fresh('NSE')} AS "nseNotListedFresh", ${fresh('BSE')} AS "bseNotListedFresh"
       FROM ipos i
       JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
      WHERE i.status = 'LISTED' AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkListedButNotOnExchange({ status: r.status, hasListingPrice: r.hasListingPrice, listingDateSource: r.listingDateSource, exchangeWitnessesDate: exchangeWitnessHoldsListing(r.witnesses, r.listingDate, r.today, { openDate: r.openDate, closeDate: r.closeDate }), nseNotListedFresh: r.nseNotListedFresh, bseNotListedFresh: r.bseNotListedFresh, closeDate: r.closeDate });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}) — ${v}`);
      notify('d_listed_but_not_on_exchange', 'P3', r.id, `LISTED but not on NSE or BSE: ${r.company_name}`, v);
    }
  }
  record('d_listed_but_not_on_exchange', 'no LISTED IPO is one that NSE and BSE both answered "not listed" within 7 days (OD-234)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// A52b: ADMIN stamps the stuck-closed tool left on fields it never claimed (class tool-admin-stamp-on-unclaimed-field).
async function checkD_toolAdminStamps() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, fs.field_name AS "fieldName", fs.source::text AS source, fs.updated_by AS "updatedBy",
            (fs.data_lineage IS NOT NULL AND jsonb_typeof(fs.data_lineage) = 'object' AND (fs.data_lineage - 'policyOrigin' - 'sourceKeyIds') <> '{}'::jsonb) AS "hasLineage", fs.previous_source::text AS "previousSource",
            (extract(epoch FROM fs.updated_at) * 1000)::float8 AS "updatedAtMs",
            COALESCE((SELECT array_agg(extract(epoch FROM a.timestamp) * 1000) FROM audit_logs a
                       WHERE a.ipo_id = i.id AND a.action_type = 'IPO Listing Reconciled' AND a.details->>'tool' = 'reconcile-stuck-closed'), '{}'::float8[]) AS "toolAuditMs",
            COALESCE((SELECT array_agg(DISTINCT a.field_name) FROM audit_logs a WHERE a.ipo_id = i.id AND a.action_type = 'Field Updated' AND a.field_name IS NOT NULL), '{}'::text[])
              || COALESCE((SELECT array_agg(p.field_name) FROM field_protection_metadata p WHERE p.ipo_id = i.id AND (p.manually_edited_at IS NOT NULL OR p.is_protected)), '{}'::text[]) AS "humanEditedFields"
       FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id AND i.hidden_at IS NULL
      WHERE fs.table_name = 'ipos' AND fs.row_key = '' AND fs.source = 'ADMIN'
        AND EXISTS (SELECT 1 FROM audit_logs a WHERE a.ipo_id = i.id AND a.action_type = 'IPO Listing Reconciled' AND a.details->>'tool' = 'reconcile-stuck-closed')`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkToolAdminStamp({ ...r, toolAuditMs: (r.toolAuditMs ?? []).map(Number) });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}) ${r.fieldName}`);
      notify('d_tool_admin_stamps', 'P3', r.id, `tool ADMIN stamp on ${r.fieldName}: ${r.company_name}`, v);
    }
  }
  record('d_tool_admin_stamps', 'no ADMIN provenance row written by the stuck-closed tool on a field it never claimed (A52b)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// A31: bank-role intermediary names joined by the advertisement reader.
async function checkD_intermediaryBankNames() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, m.role::text AS role, m.name
       FROM ipo_intermediaries m JOIN ipos i ON i.id = m.ipo_id
      WHERE m.role IN ('SPONSOR_BANK', 'ESCROW_BANK', 'PUBLIC_ISSUE_BANK') AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkIntermediaryBankName(r);
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}) ${v}`);
      notify('d_intermediary_bank_names', 'P3', r.id, `joined bank name: ${r.company_name}`, v);
    }
  }
  // E-c21: a refused name is stored nowhere, so it is read from the refused values, only while the role is blank.
  const refused = await q(
    `SELECT i.id, i.company_name, i.slug, f.field_name AS role, f.extracted_value AS value
       FROM field_extraction_failures f JOIN ipos i ON i.id = f.ipo_id
      WHERE f.rule_id = 'DOC_HOLD:BANK_NAME' AND f.resolved_at IS NULL AND i.hidden_at IS NULL AND ${REAL_IPO}
        AND NOT EXISTS (SELECT 1 FROM ipo_intermediaries m WHERE m.ipo_id = f.ipo_id AND m.role::text = f.field_name)`
  );
  for (const r of refused) {
    const v = checkRefusedBankName(r);
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}) ${v}`);
      notify('d_intermediary_bank_names', 'P3', r.id, `refused bank name: ${r.company_name}`, v);
    }
  }
  record('d_intermediary_bank_names', 'no sponsor, escrow or public-issue bank name is garbled, off SEBI\'s register or refused and left blank (A31, E-c21)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// E-typo-twin: two visible rows that read as one IPO under a misspelt name (no shared CIN or ISIN). Names the pair.
async function checkD_typoTwinPair() {
  const rows = await q(
    `SELECT i.id, i.slug, i.company_name AS "companyName", i.segment::text AS segment, i.offering_type::text AS "offeringType",
            i.status::text AS status, i.open_date::text AS "openDate", i.close_date::text AS "closeDate", i.listing_date::text AS "listingDate"
       FROM ipos i WHERE i.hidden_at IS NULL AND ${REAL_IPO} AND i.close_date IS NOT NULL`
  );
  const pairs = findTypoTwinPairs(rows);
  const offenders = pairs.map((p) => `${p.a} + ${p.b} (similarity ${p.similarity}, open ${p.openA} vs ${p.openB})`);
  for (const p of pairs) notify('d_typo_twin_pair', 'P3', p.a, `typo-twin pair: ${p.a} + ${p.b}`, `similarity ${p.similarity}`);
  record('d_typo_twin_pair', 'no two visible rows are one IPO under a misspelt name (same segment, close within a day, same listing date, names 0.9 similar) (E-typo-twin)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} pair(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// A35: a BOOK_BUILDING issue whose stored band has floor equal to cap. Names each IPO (signal-ownership.md R1).
async function checkD_bookBuiltBandCollapsed() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status, i.price_range_min AS "priceRangeMin", i.price_range_max AS "priceRangeMax",
            d.issue_type AS "issueType"
       FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
      WHERE d.issue_type = 'BOOK_BUILDING' AND i.price_range_min IS NOT NULL AND i.price_range_min = i.price_range_max
        AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkBookBuiltBandCollapsed(r);
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}, ${r.status}) — ${v}`);
      notify('d_book_built_band_collapsed', 'P2', r.id, `book-built band collapsed to one price: ${r.company_name}`, v);
    }
  }
  record('d_book_built_band_collapsed', 'no visible BOOK_BUILDING IPO has a stored price band with floor equal to cap (A35, OD-184)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// E-status-closeday: a CLOSED status written by CHITTORGARH on or before the IPO's close day (IST). Known cause for FAIL
// lines written before the fix reached production: tracker row E-status-closeday (signal-ownership R2); they age out
// of the 7-day window. field_sources.updated_at is a plain UTC timestamp, so it is read as text and the IST day is
// computed in the pure predicate.
async function checkD_chittorgarhClosedOnCloseDay() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status, to_char(i.close_date, 'YYYY-MM-DD') AS "closeDate",
            fs.source AS source, to_char(fs.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS "updatedAtUtc"
       FROM ipos i
       JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'status' AND fs.row_key = ''
      WHERE i.status = 'CLOSED' AND i.close_date IS NOT NULL AND fs.source = 'CHITTORGARH' AND i.hidden_at IS NULL AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkChittorgarhClosedOnCloseDay({ ...r, todayIst: RUN_DATE });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}, close_date=${r.closeDate}) — ${v}`);
      notify('d_chittorgarh_closed_on_close_day', 'P2', r.id, `CLOSED by Chittorgarh on its close day: ${r.company_name}`, v);
    }
  }
  record('d_chittorgarh_closed_on_close_day', 'no IPO closing in the last 7 days was marked CLOSED by Chittorgarh on or before its close day (IST) (E-status-closeday)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : '') +
    (offenders.length ? ' [known cause until the fix is on prod and the rows age out: tracker row E-status-closeday]' : ''));
}

// P8 / E-listing-price-crosscheck: a SCRAPER listing price that differs from Chittorgarh report 25 by more than 0.01.
// Listing price is not in the 400-day comparison. Same publisher and column the scraper ingests, so this catches drift or
// an overwrite after the write, not a mapping bug in the scraper itself. Each IPO is named (signal-ownership R1).
// Report 25 answers a whole year per page; the loop stops when a page adds nothing new. A fetch that gets no rows is BLIND, not PASS.
async function checkD_listingPriceVsReport25() {
  const name = 'no SCRAPER-written listing price differs from Chittorgarh report 25 (Close Price on Listing) by more than 0.01 (P8)';
  const reportRows = [];
  const seen = new Set();
  try {
    for (const w of listingReportWindows(RUN_DATE)) {
      for (let page = 1; page <= 5; page++) {
        await new Promise((r) => setTimeout(r, 400));
        const res = await fetch(listingReportUrl(w, 10, page), { headers: { ...CHITTORGARH_DETAIL_HEADERS, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`report 25 HTTP ${res.status}`);
        const parsed = parseReport25Rows((await res.json())?.reportTableData);
        let added = 0;
        for (const r of parsed) {
          const k = `${r.isin ?? r.name}|${r.listingDate}`;
          if (!seen.has(k)) { seen.add(k); reportRows.push(r); added++; }
        }
        if (added === 0) break;
      }
    }
  } catch (e) {
    record('d_listing_price_vs_report25', name, 'UNVERIFIABLE', `could not read Chittorgarh report 25 (${e.message}) — BLIND tonight, not passing`);
    return;
  }
  if (reportRows.length === 0) {
    record('d_listing_price_vs_report25', name, 'UNVERIFIABLE', 'Chittorgarh report 25 returned zero priced rows — BLIND tonight, not passing');
    return;
  }
  const rows = await q(
    `SELECT i.id, i.slug, i.company_name AS name, i.isin, to_char(lp.listing_date, 'YYYY-MM-DD') AS "listingDate",
            lp.listing_price AS "listingPrice", lp.data_source::text AS "dataSource"
       FROM ipos i JOIN listing_performance lp ON lp.ipo_id = i.id
      WHERE lp.data_source = 'SCRAPER' AND COALESCE(lp.listing_price, 0) > 0 AND lp.listing_date IS NOT NULL
        AND lp.listing_date >= (CURRENT_DATE - INTERVAL '400 days') AND i.hidden_at IS NULL AND ${REAL_IPO.replace('offering_type', 'i.offering_type')}`
  );
  const v = findListingPriceDisagreements(rows, reportRows);
  for (const o of v.offenders) notify('d_listing_price_vs_report25', 'P2', o.id, `Listing price differs from report 25: ${o.name}`, o.detail);
  record('d_listing_price_vs_report25', name, v.offenders.length === 0 ? 'PASS' : 'FAIL',
    `${v.offenders.length} disagreement(s) of ${v.compared} compared (${v.unmatched} stored prices not in report 25)` +
    (v.offenders.length ? `: ${v.offenders.slice(0, MAX_OFFENDERS).map((o) => o.detail).join('; ')}` : ''));
}

// E-status-updater-prov: an OPEN or CLOSED status whose status field_sources row is older than the date that drives it.
// Rows flipped before the fix reached production appear until their date leaves the 7-day window (known cause:
// tracker row E-status-updater-prov, signal-ownership R2).
async function checkD_statusRowOlderThanDrivingDate() {
  const rows = await q(
    `SELECT i.id, i.company_name, i.slug, i.status, to_char(i.open_date, 'YYYY-MM-DD') AS "openDate", to_char(i.close_date, 'YYYY-MM-DD') AS "closeDate",
            to_char(fs.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS "updatedAtUtc"
       FROM ipos i
       JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'status' AND fs.row_key = ''
      WHERE i.status IN ('OPEN', 'CLOSED') AND i.hidden_at IS NULL AND fs.source <> 'ADMIN' AND ${REAL_IPO}`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkStatusRowOlderThanDrivingDate({ ...r, todayIst: RUN_DATE });
    if (v) {
      offenders.push(`"${r.company_name}" (${r.slug}) — ${v}`);
      notify('d_status_row_older_than_driving_date', 'P3', r.id, `status row older than its driving date: ${r.company_name}`, v);
    }
  }
  record('d_status_row_older_than_driving_date', 'no OPEN or CLOSED IPO in the last 7 days has a status provenance row written before the open or close date that drives it (E-status-updater-prov)', offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} violation(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : '') +
    (offenders.length ? ' [known cause until the fix is on prod and the rows age out: tracker row E-status-updater-prov]' : ''));
}

// ---- (d, segment provenance): a non-NULL ipos.segment with no field_sources
// row for that field is a value with no record of who said it — exactly the
// class the binary-test write bug (lane C item 2 slice 3b) produced. The
// repair tool (scripts/repair-segment-provenance.ts) closes the EXISTING
// rows; this check is what stops the gap from silently reopening — measured
// missing on 2026-09-10 (no existing check asserts provenance PRESENCE; the
// checks above measure share and lineage, never absence).
// ---- (T-999, source-local-time-parsed-in-utc-process): a BSE subscription
// row's Maxdt is IST wall-clock with no numeric offset; `new Date(maxdt)` in
// the TZ=UTC scraper process read it as UTC, shifting the stored value +5h30m.
// BSE's day-end snapshot Maxdt is always "5:00:00 PM" IST -> the true instant
// is 11:30:00 UTC, never 17:00:00 UTC (which would itself be 22:30 IST, hours
// after the exchange session closed) — so any BSE_ONLY row time-stamped
// exactly 17:00:00 is this class, not a coincidence. See
// docs/reviews/failure-classes/source-local-time-parsed-in-utc-process.json.
async function checkT_bseSubscriptionIstShift() {
  const rows = await q(
    `SELECT s.id, s.ipo_id AS "ipoId", i.slug, i.company_name AS "companyName", s."timestamp"
       FROM subscriptions s
       JOIN ipos i ON i.id = s.ipo_id AND i.hidden_at IS NULL
      WHERE s.scope = 'BSE_ONLY'
        AND to_char(s."timestamp", 'HH24:MI:SS') = '17:00:00'`
  );
  for (const r of rows) {
    notify(
      't_source_local_time_shift', 'P1', r.id,
      `BSE_ONLY subscription row stamped exactly 17:00:00 (IST-as-UTC shift class): ${r.companyName}`,
      `slug=${r.slug} ipoId=${r.ipoId} timestamp=${r.timestamp} — repair via scripts/repair-bse-subscription-ist-shift.ts`
    );
  }
  record('t_source_local_time_shift', 'no BSE_ONLY subscription row is stamped exactly 17:00:00 (the IST-parsed-as-UTC shift signature)',
    rows.length === 0 ? 'PASS' : 'FAIL', `${rows.length} row(s) at exactly 17:00:00`);
}

// f_final_sub_exchange_moved (E-final-sub-kept-when-category-missing, requirement 1.28): a subscription the page calls
// final while the exchange's newest after-close answer differs from it. The final-subscription pass notes that answer
// on the reading's mark (data_lineage.exchangeDiffers) and clears it when the two agree again.
async function checkF_finalSubExchangeMoved() {
  const rows = await q(
    `SELECT i.slug, i.company_name AS "companyName", f.data_lineage->'exchangeDiffers'->>'total' AS "exchangeTotal",
            f.data_lineage->'exchangeDiffers'->>'at' AS "answeredAt", s.total_subscription AS "shownTotal"
       FROM field_sources f
       JOIN ipos i ON i.id = f.ipo_id AND i.hidden_at IS NULL
       JOIN LATERAL (SELECT id, total_subscription FROM subscriptions WHERE ipo_id = i.id ORDER BY "timestamp" DESC LIMIT 1) s ON true
      WHERE f.table_name = 'subscriptions' AND f.field_name = 'totalSubscription'
        AND f.data_lineage->>'snapshotId' = s.id::text
        AND f.data_lineage->'exchangeDiffers'->>'snapshotId' = s.id::text
        AND (f.data_lineage->>'method' = 'final-subscription-confirmed'
             OR (f.source = 'CHITTORGARH' AND (f.data_lineage->>'exchangeAgreed' IS NOT NULL
                 OR (f.data_lineage->>'asOn')::timestamptz >= ((i.close_date::date::text || 'T19:00:00+05:30')::timestamptz))))`
  );
  record('f_final_sub_exchange_moved', "no subscription is shown as final after the exchange's newest answer moved away from it",
    rows.length === 0 ? 'PASS' : 'FAIL',
    rows.length === 0 ? '0 final figure(s) behind the exchange' : rows.map((r) => `${r.slug}: shown ${r.shownTotal}, exchange ${r.exchangeTotal} at ${r.answeredAt}`).join('; '));
}

// d_ocr_lone_leg_below_total (OD-212, A16 rule 2): exactly one of fresh_issue and ofs_issue is stored, its provenance
// carries a known OCR mark (data_lineage.ocr.sourceText = 'OCR') and it is not the whole issue (within 0.5%). That is the
// shape the persister now holds back; this finds stored rows from before the rule and any write path that bypasses it.
async function checkD_ocrLoneLegBelowTotal() {
  const rows = await q(
    `SELECT i.slug, i.issue_size::numeric AS "issueSize", d.fresh_issue::numeric AS "freshIssue", d.ofs_issue::numeric AS "ofsIssue"
       FROM ipo_details d
       JOIN ipos i ON i.id = d.ipo_id
      WHERE i.hidden_at IS NULL AND i.issue_size IS NOT NULL AND i.issue_size > 0
        AND ((d.fresh_issue IS NULL AND d.ofs_issue IS NOT NULL AND ABS(d.ofs_issue - i.issue_size) > i.issue_size * 0.005
              AND EXISTS (SELECT 1 FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipo_details' AND fs.row_key = ''
                            AND fs.field_name = 'ofsIssue' AND fs.data_lineage->'ocr'->>'sourceText' = 'OCR'))
          OR (d.ofs_issue IS NULL AND d.fresh_issue IS NOT NULL AND ABS(d.fresh_issue - i.issue_size) > i.issue_size * 0.005
              AND EXISTS (SELECT 1 FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipo_details' AND fs.row_key = ''
                            AND fs.field_name = 'freshIssue' AND fs.data_lineage->'ocr'->>'sourceText' = 'OCR')))
      ORDER BY i.slug`
  );
  for (const r of rows) {
    notify(
      'd_ocr_lone_leg_below_total', 'P2', r.slug,
      `a lone fresh or OFS leg was read only by OCR and is not the whole issue: ${r.slug}`,
      `slug=${r.slug} issue_size ${r.issueSize} fresh_issue ${r.freshIssue ?? 'null'} ofs_issue ${r.ofsIssue ?? 'null'} (OD-212; the report 82 fill refills a cleared pair)`
    );
  }
  record('d_ocr_lone_leg_below_total', 'no ipo_details row holds exactly one fresh or OFS leg read only by OCR that is not the whole issue',
    rows.length === 0 ? 'PASS' : 'FAIL',
    `${rows.length} row(s)` + (rows.length ? `: ${rows.slice(0, MAX_OFFENDERS).map((r) => r.slug).join('; ')}` : ''));
}

// d_lone_leg_exceeds_total (A16, F-51 "arithmetically impossible"): with one of fresh_issue and ofs_issue
// missing, the stored leg can still not be larger than the whole issue. Rows with issue_size 0 or null are
// skipped (no base to compare, W2: a wrong-low issue size is a separate class, #728). The persister gate
// (reconcileFreshAndOfs lone-leg rule) stops new ones; this finds the stored ones and any new write path.
async function checkD_loneLegExceedsTotal() {
  const rows = await q(
    `SELECT i.slug, i.company_name AS "companyName", i.issue_size::numeric AS "issueSize",
            d.fresh_issue::numeric AS "freshIssue", d.ofs_issue::numeric AS "ofsIssue"
       FROM ipo_details d
       JOIN ipos i ON i.id = d.ipo_id
      WHERE i.hidden_at IS NULL AND i.issue_size IS NOT NULL AND i.issue_size > 0
        AND (d.fresh_issue > i.issue_size * 1.005 OR d.ofs_issue > i.issue_size * 1.005)
      ORDER BY i.slug`
  );
  for (const r of rows) {
    const leg = `fresh_issue ${r.freshIssue ?? 'null'} / ofs_issue ${r.ofsIssue ?? 'null'}`;
    notify(
      'd_lone_leg_exceeds_total', 'P2', r.slug,
      `a fresh or OFS leg is larger than the whole issue: ${r.companyName}`,
      `slug=${r.slug} ${leg} > issue_size ${r.issueSize} x 1.005 (A16; repair: repair-lone-leg.yml, dry run first)`
    );
  }
  record('d_lone_leg_exceeds_total', 'no ipo_details row holds a fresh or OFS leg larger than ipos.issue_size x 1.005',
    rows.length === 0 ? 'PASS' : 'FAIL',
    `${rows.length} row(s)` + (rows.length ? `: ${rows.slice(0, MAX_OFFENDERS).map((r) => r.slug).join('; ')}` : ''));
}

// d_lone_leg_below_total (A11b): exactly one of fresh_issue and ofs_issue is stored, it is more than 0.5% BELOW the whole issue,
// and its provenance is the filing persister with NO OCR mark at all (`data_lineage->'ocr' IS NULL`, a row written before
// OD-97) from a source that is not NSE, BSE or ADMIN. Current writes always carry a mark, so this is the stored remainder of a
// retired writer (Glass Wall fresh 260 cr vs issue 427.89 cr, 2026-12-14). A TEXT- or MIXED-marked lone leg is outside this
// check on purpose (it is a current read; OD-212 and d_ocr_lone_leg_below_total cover the OCR-marked ones). Repair:
// repair-lone-leg.yml with --slug after the dry run. Known gap: after the repair no live writer is left to catch here.
const LONE_LEG_BELOW_TOTAL_LEG = (column, field) => `(d.${column} IS NOT NULL AND ${column === 'fresh_issue' ? 'd.ofs_issue' : 'd.fresh_issue'} IS NULL
        AND d.${column} < i.issue_size * 0.995
        AND EXISTS (SELECT 1 FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipo_details' AND fs.row_key = ''
                      AND fs.field_name = '${field}' AND fs.updated_by = 'FILING_PERSISTER'
                      AND fs.source::text NOT IN ('NSE', 'BSE', 'ADMIN') AND fs.data_lineage->'ocr' IS NULL))`;
async function checkD_loneLegBelowTotal() {
  const rows = await q(
    `SELECT i.slug, i.company_name AS "companyName", i.issue_size::numeric AS "issueSize",
            d.fresh_issue::numeric AS "freshIssue", d.ofs_issue::numeric AS "ofsIssue"
       FROM ipo_details d
       JOIN ipos i ON i.id = d.ipo_id
      WHERE i.hidden_at IS NULL AND i.issue_size IS NOT NULL AND i.issue_size > 0
        AND (${LONE_LEG_BELOW_TOTAL_LEG('fresh_issue', 'freshIssue')} OR ${LONE_LEG_BELOW_TOTAL_LEG('ofs_issue', 'ofsIssue')})
      ORDER BY i.slug`
  );
  for (const r of rows) {
    notify(
      'd_lone_leg_below_total', 'P3', r.slug,
      `a lone fresh or OFS leg from a retired unmarked document read is below the whole issue: ${r.companyName}`,
      `slug=${r.slug} issue_size ${r.issueSize} fresh_issue ${r.freshIssue ?? 'null'} ofs_issue ${r.ofsIssue ?? 'null'} (A11b; repair: repair-lone-leg.yml with --slug after the dry run)`
    );
  }
  record('d_lone_leg_below_total', 'no ipo_details row holds exactly one fresh or OFS leg below the whole issue that an unmarked filing write stored',
    rows.length === 0 ? 'PASS' : 'FAIL',
    `${rows.length} row(s)` + (rows.length ? `: ${rows.slice(0, MAX_OFFENDERS).map((r) => r.slug).join('; ')}` : ''));
}

// d_source_order_exceptions (E-rank-order-build): a shown value, live or listed in the last 30 days, that a stored NSE or
// BSE reading ranked higher by the owner's order (D26-D30, D63) contradicts. It FAILs only while
// ENABLE_RANK_TABLE_ORDER=on; before that the old deciders are expected to differ and the count is reported.
async function checkD_sourceOrderExceptions() {
  const id = 'd_source_order_exceptions';
  const title = "shown values follow the owner's source order";
  const rules = await q('SELECT rule_set AS "ruleSet", field_group AS "fieldGroup", tiers FROM write_path_rank_rules');
  const fields = await q(
    `SELECT i.slug, i.segment, i.listing_exchanges AS "listingExchanges", d.designated_exchange AS "designatedExchange",
            fs.field_name AS field, fs.source::text AS "shownSource", fs.data_lineage->>'docType' AS "shownDocType",
            to_jsonb(i)->>lower(regexp_replace(fs.field_name, '([A-Z])', '_\\1', 'g')) AS "shownValue",
            COALESCE((SELECT jsonb_agg(jsonb_build_object('source', r.src, 'value', r.val))
                        FROM (SELECT DISTINCT ON (x.src) x.src, x.val
                                FROM data_conflicts c
                                CROSS JOIN LATERAL (VALUES (c.source1::text, c.value1), (c.source2::text, c.value2)) AS x(src, val)
                               WHERE c.ipo_id = i.id AND c.table_name = 'ipos' AND c.row_key = '' AND c.field_name = fs.field_name
                                 AND x.src IN ('NSE', 'BSE')
                               ORDER BY x.src, c.detected_at DESC) r), '[]'::jsonb) AS readings
       FROM field_sources fs
       JOIN ipos i ON i.id = fs.ipo_id
       LEFT JOIN ipo_details d ON d.ipo_id = i.id
      WHERE fs.table_name = 'ipos' AND fs.row_key = '' AND i.hidden_at IS NULL
        AND (i.status IN ('UPCOMING', 'OPEN', 'CLOSED') OR (i.status = 'LISTED' AND i.listing_date > now() - interval '30 days'))`
  );
  const scraperEnv = [process.env.DATA_AUDIT_SCRAPER_ENV, '/var/www/ipodhan/shared/env/prod/scraper.env', join(REPO_ROOT, 'scraper', '.env')]
    .find((p) => p && existsSync(p));
  const { on, hold, readable } = rankOrderSwitches(process.env, scraperEnv ? readFileSync(scraperEnv, 'utf8') : null);
  const { exceptions, held, designatedMissing } = findSourceOrderExceptions(rules, fields, { hold });
  if (on) {
    for (const e of exceptions) {
      notify(id, 'P2', `${e.slug}:${e.field}`, `${e.slug} shows ${e.field} from ${e.shownSource}; ${e.winner} ranks higher and differs`,
        `shown ${e.shownValue} (${e.shownSource}), ${e.winner} states ${e.winnerValue}`);
    }
  }
  const listed = exceptions.slice(0, MAX_OFFENDERS).map((e) => `${e.slug}.${e.field} ${e.shownSource}=${e.shownValue} ${e.winner}=${e.winnerValue}`);
  record('d_source_order_exceptions', title, on && exceptions.length ? 'FAIL' : 'PASS',
    `${on ? '' : 'switch not on, report only: '}${exceptions.length} exception(s)` + (listed.length ? `: ${listed.join('; ')}` : '') +
    `; held for the offer document: ${held.join(', ') || 'none'}; designated exchange missing: ${designatedMissing.join(', ') || 'none'}` +
    (readable ? '' : '; scraper.env not found, switch read from this process'));
}

// ---- (#993, provenance-write-drops-the-document-id): the filing path wrote `ipos`
// provenance through upsertIPO WITHOUT the document lineage it passes to every
// child table, so every DRHP-source `ipos` field_sources row named no document
// (staging 2026-09-25: 331 of 331) and the item 6 DOC fetcher credited whichever
// COMPLETED document it found first. The fix threads the lineage; this check
// catches the NEXT write path that drops it: any DRHP-source `ipos` row WRITTEN in
// the last 24h with no documentId. Scoped to 24h because rows written before the
// fix are the repair tool's population (scraper/scripts/repair-ipos-lineage-document-id.ts),
// not a new occurrence. See docs/reviews/failure-classes/provenance-write-drops-the-document-id.json.
async function checkD_iposDocLineageDocumentId() {
  const rows = await q(
    `SELECT fs.id, fs.ipo_id AS "ipoId", i.slug, i.company_name AS "companyName", fs.field_name AS "fieldName",
            to_char(fs.updated_at, 'YYYY-MM-DD HH24:MI:SS') AS "updatedAt"
       FROM field_sources fs
       JOIN ipos i ON i.id = fs.ipo_id AND i.hidden_at IS NULL
      WHERE fs.table_name = 'ipos'
        AND fs.source = 'DRHP'
        AND (fs.data_lineage->>'documentId') IS NULL
        AND fs.updated_at >= now() - interval '24 hours'
      ORDER BY i.slug, fs.field_name`
  );
  for (const r of rows) {
    notify(
      'd_ipos_doc_lineage_document_id', 'P2', r.id,
      `ipos provenance written from a document names no document: ${r.companyName} ipos.${r.fieldName}`,
      `slug=${r.slug} ipoId=${r.ipoId} written=${r.updatedAt} UTC — the write path dropped data_lineage.documentId (#993 class)`
    );
  }
  record('d_ipos_doc_lineage_document_id', 'every DRHP-source ipos provenance row written in the last 24h names its document',
    rows.length === 0 ? 'PASS' : 'FAIL',
    `${rows.length} row(s)` + (rows.length ? `: ${rows.slice(0, MAX_OFFENDERS).map((r) => `${r.slug}.${r.fieldName}`).join('; ')}` : ''));
}

// ---- (OD-131, refused-value-keeps-provenance): a value the write path REFUSED
// (sanitizer or validation) was never set, so it must leave no field_sources row
// (OD-131, 2026-09-27). A provenance row naming an `ipos` column that is NULL on
// the row is that class: the stale row then made the source's next valid value
// read as a "changed own value" (OD-75). Measured on ipodhan_staging 2026-09-27:
// 37 such rows (issueSize 20, listingDate 13, priceRangeMin/Max 2+2), 2 written
// in the last 24h. FAIL only on rows written in the last 24h (a write path that
// still does it); the standing population is the data contract's row repair and
// is reported in the detail line with identities, never as a bare count.
// See docs/reviews/failure-classes/refused-value-keeps-provenance.json.
async function checkR_provenanceWithoutValue() {
  const rows = await q(
    `SELECT fs.id, fs.ipo_id AS "ipoId", i.slug, i.status::text AS status, fs.field_name AS "fieldName",
            fs.source::text AS source, to_char(fs.updated_at, 'YYYY-MM-DD HH24:MI:SS') AS "updatedAt",
            (fs.updated_at >= now() - interval '24 hours') AS fresh
       FROM field_sources fs
       JOIN ipos i ON i.id = fs.ipo_id AND i.hidden_at IS NULL
       CROSS JOIN LATERAL (SELECT CASE fs.field_name ${DIGIT_COLUMN_CASE_SQL} ELSE lower(regexp_replace(fs.field_name, '([A-Z])', '_' || chr(92) || '1', 'g')) END AS col) c
      WHERE fs.table_name = 'ipos'
        AND fs.row_key = ''
        AND to_jsonb(i) ? c.col
        AND to_jsonb(i) -> c.col = 'null'::jsonb
      ORDER BY i.slug, fs.field_name`
  );
  const fresh = rows.filter((r) => r.fresh);
  for (const r of fresh) {
    notify(
      'r_provenance_without_value', 'P2', r.id,
      `provenance row for a value that is not stored: ${r.slug} ipos.${r.fieldName}`,
      `slug=${r.slug} ipoId=${r.ipoId} status=${r.status} source=${r.source} written=${r.updatedAt} UTC — a refused value kept its field_sources row (OD-131)`
    );
  }
  const ids = (list) => list.slice(0, MAX_OFFENDERS).map((r) => `${r.slug}.${r.fieldName}(${r.source})`).join('; ');
  record('r_provenance_without_value', 'no ipos provenance row written in the last 24h names a column that is NULL on the row (OD-131: a refused value was never set)',
    fresh.length === 0 ? 'PASS' : 'FAIL',
    `${fresh.length} fresh row(s)` + (fresh.length ? `: ${ids(fresh)}` : '') +
    ` | standing (data-contract repair population): ${rows.length}` + (rows.length ? `: ${ids(rows)}` : ''));
}

// ---- (d, stranded readmit): F-158/OD-90 follow-up — a documents row
// stamped NOT_EXTRACTABLE whose type is NOW on the extractable list is
// stranded (pre-#989 admission, never revisited by the document cycle once
// its IPO leaves the live window). Population is enumerated from the SAME
// mirror the pure predicate reads (AUTO_PERSIST_DOC_TYPES_MIRROR), never a
// hand-typed 'CORRIGENDUM' — a type added to the list tomorrow is caught by
// this same check with no code change. Repair: scraper/scripts/
// repair-readmit-stranded-documents.ts.
async function checkD_strandedReadmit() {
  const placeholders = AUTO_PERSIST_DOC_TYPES_MIRROR.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await q(
    `SELECT d.id, i.company_name AS "companyName", i.slug, d.type::text AS type,
            d.extraction_status AS "extractionStatus", d.updated_at AS "updatedAt"
       FROM documents d
       JOIN ipos i ON i.id = d.ipo_id AND i.hidden_at IS NULL
      WHERE d.extraction_status = 'NOT_EXTRACTABLE'
        AND d.type::text IN (${placeholders})`,
    AUTO_PERSIST_DOC_TYPES_MIRROR
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkStrandedNotExtractable(r);
    if (v) {
      offenders.push(v);
      notify('d_stranded_readmit', 'P2', r.id, `documents row stranded NOT_EXTRACTABLE though its type is extractable: ${r.companyName}`, v);
    }
  }
  record(
    'd_stranded_readmit',
    'no documents row is NOT_EXTRACTABLE while its type is on the current extractable list (F-158/OD-90)',
    offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} of ${rows.length} candidate row(s) stranded` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : '')
  );
}

// ---- (d, document of another IPO): OD-177 — an IPO holds an active document that is another
// IPO's (its printed CIN, or its bytes). The write-time guard (document-other-ipo-guard.ts) stops
// new reads; this finds what was stored before it or slipped past it (a document with no CIN).
// Repair: scraper/scripts/repair-foreign-documents.ts.
async function checkD_documentOfAnotherIpo() {
  const found = mergeForeignDocumentFindings(await q(CIN_LEG_SQL), await q(SHA_LEG_SQL));
  for (const r of found) {
    notify('d_document_of_another_ipo', r.leg === 'cin' ? 'P1' : 'P2', r.documentId,
      r.leg === 'cin' ? `document of another IPO stored on ${r.companyName}` : `one document stored on two IPOs: ${r.companyName}`, describeForeignDocument(r));
  }
  record(
    'd_document_of_another_ipo',
    'no IPO holds an active document that prints another IPO\'s CIN or has another IPO\'s bytes (OD-177)',
    found.length === 0 ? 'PASS' : 'FAIL',
    `${found.length} document(s)` + (found.length ? `: ${found.slice(0, MAX_OFFENDERS).map(describeForeignDocument).join('; ')}` : '') +
      (found.some((r) => r.leg === 'cin') ? ' | repair for a printed-CIN finding: repair-foreign-documents.yml (dry run first)' : '')
  );
}

// ---- (d, cover-name refusals): OD-196 — the cover check is exact, so a real cover that spells the
// company differently from the stored name is refused. Lists every refusal on the last run of each
// IPO document so a wrongly refused real cover is read by hand the next morning. A listing is a
// reading task (a genuinely wrong document is refused the same way), P2.
async function checkD_coverNameRefusals() {
  if (!(await tableExists('document_fetch_state'))) {
    record('d_cover_name_refusals', 'cover-name refusals are listed by IPO and stored name (OD-196)', 'UNVERIFIABLE', 'document_fetch_state does not exist on this database');
    return;
  }
  const rows = await q(COVER_REFUSALS_SQL);
  for (const r of rows) {
    notify('d_cover_name_refusals', 'P2', `${r.slug}:${r.docType}:${r.source}`, `cover name refusal on ${r.companyName}`, describeCoverRefusal(r));
  }
  record(
    'd_cover_name_refusals',
    'cover-name refusals are listed by IPO and stored name (OD-196)',
    rows.length === 0 ? 'PASS' : 'FAIL',
    `${rows.length} refusal(s) on the last run of each document` +
      (rows.length ? `: ${rows.slice(0, MAX_OFFENDERS).map(describeCoverRefusal).join('; ')}` : '') +
      (rows.length ? ' | read each URL: a real cover that was refused is a false refusal (fix proveIssuer); a different company is a correct refusal' : '')
  );
}

// ---- (d, CIN refusals): E1680b - a document refused on a cover CIN that is not the IPO's is settled as a miss, so
// the row no longer shows BLOCKED_ALL. Listed by identity so a wrongly refused real document is read by hand;
// the nightly floor-delta consumer (signal-ownership R3) diffs it by slug:docType:source.
async function checkD_cinRefusals() {
  if (!(await tableExists('document_fetch_state'))) {
    record('d_cin_refusals', 'CIN refusals are listed by IPO and stored CIN (E1680b)', 'UNVERIFIABLE', 'document_fetch_state does not exist on this database');
    return;
  }
  const rows = await q(CIN_REFUSALS_SQL);
  for (const r of rows) {
    notify('d_cin_refusals', 'P2', `${r.slug}:${r.docType}:${r.source}`, `CIN refusal on ${r.companyName}`, describeCinRefusal(r));
  }
  record(
    'd_cin_refusals',
    'CIN refusals are listed by IPO and stored CIN (E1680b)',
    rows.length === 0 ? 'PASS' : 'FAIL',
    `${rows.length} refusal(s) on the last run of each document` +
      (rows.length ? `: ${rows.slice(0, MAX_OFFENDERS).map(describeCinRefusal).join('; ')}` : '') +
      (rows.length ? ' | read each URL: a wrong stored ipos.cin or a third-party CIN on the cover refuses a real document (fix the CIN or readCins); a different company is a correct refusal' : '')
  );
}

// ---- (d, never settled keyed LISTED): E1687 - a visible LISTED IPO past the live window with an exchange key,
// no document and no concluded fetch outcome is a row the document cycle is not reaching. Listed by identity;
// the nightly floor-delta consumer (signal-ownership R3) diffs it against the previous run.
async function checkD_neverSettledKeyedListed() {
  const id = 'd_never_settled_keyed_listed';
  const text = 'no visible LISTED IPO past the live window with an exchange key is left with no document and no concluded fetch outcome (E1687)';
  if (!(await tableExists('document_fetch_state'))) {
    record('d_never_settled_keyed_listed', text, 'UNVERIFIABLE', 'document_fetch_state does not exist on this database');
    return;
  }
  const rows = await q(`
    SELECT i.slug, i.company_name AS "companyName", i.status, i.symbol, i.bse_ipo_no AS "bseIpoNo",
           (CURRENT_DATE - i.listing_date) AS "daysSinceListing",
           i.listing_exchanges AS "listingExchanges",
           (SELECT count(*) FROM documents dx WHERE dx.ipo_id = i.id
              AND dx.is_active IS NOT FALSE AND dx.url !~* '${THIRD_PARTY_URL_PATTERN}')::int AS "documentsRowCount",
           (SELECT count(*) FROM document_fetch_state sx
             WHERE sx.ipo_id = i.id AND sx.attempted_at_stage IS NOT NULL
               AND sx.state::text NOT IN ('WANTED', 'BLOCKED_ALL'))::int AS "settledStateRowCount"
      FROM ipos i
     WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.status = 'LISTED' AND i.listing_date IS NOT NULL`);
  const found = rows.map((r) => ({ slug: r.slug, line: checkNeverSettledKeyedListed(r) })).filter((f) => f.line);
  for (const f of found) notify(id, 'P2', f.slug, 'LISTED IPO never settled by the document cycle', f.line);
  const offenders = found.map((f) => f.line);
  record('d_never_settled_keyed_listed', text, offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} row(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// ---- (d, BSE-only without a BSE number): E-bse-no-number-check - without bse_ipo_no nothing can ask BSE about the
// issue, so it can stay without an official document. Listed by slug, never a bare count.
async function checkD_bseOnlyWithoutBseNumber() {
  const id = 'd_bse_only_without_bse_number';
  const text = 'no visible BSE-only IPO that has opened is without its BSE issue number (E-bse-no-number-check)';
  const rows = await q(`
    SELECT i.slug, i.company_name AS "companyName", i.status, i.bse_ipo_no AS "bseIpoNo",
           i.listing_exchanges AS "listingExchanges", to_char(i.open_date, 'YYYY-MM-DD') AS "openDate",
           to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS "today"
      FROM ipos i
     WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.bse_ipo_no IS NULL AND i.status IN ('OPEN', 'CLOSED', 'LISTED')`);
  const found = rows.map((r) => ({ slug: r.slug, line: checkBseOnlyWithoutBseNumber(r) })).filter((f) => f.line);
  for (const f of found) notify(id, 'P2', f.slug, 'BSE-only IPO without a BSE issue number', f.line);
  const offenders = found.map((f) => f.line);
  record('d_bse_only_without_bse_number', text, offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} row(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// ---- (d, extraction status declared): #676 — every documents.extraction_status
// is a declared value. The declared set is read from the DB's own CHECK
// (ck_documents_extraction_status, migration 0065), never hand-mirrored; a DB
// that has not applied 0065 yet is UNVERIFIABLE, not PASS.
async function checkD_extractionStatusDeclared() {
  const id = 'd_extraction_status_declared';
  const text = 'every documents.extraction_status is a value declared by ck_documents_extraction_status (#676)';
  const defs = await q(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname = 'ck_documents_extraction_status' AND conrelid = 'public.documents'::regclass`
  );
  const declared = defs.length ? parseCheckConstraintValues(defs[0].def) : [];
  if (declared.length === 0) {
    record('d_extraction_status_declared', text, 'UNVERIFIABLE', 'ck_documents_extraction_status not present on this database (migration 0065 not applied)');
    return;
  }
  const rows = await q(
    `SELECT d.id, d.ipo_id AS "ipoId", i.slug, d.type::text AS type, d.extraction_status AS "extractionStatus"
       FROM documents d LEFT JOIN ipos i ON i.id = d.ipo_id
      WHERE (d.extraction_status IS NULL OR NOT (d.extraction_status = ANY($1::text[])))
        AND (i.id IS NULL OR i.hidden_at IS NULL)`,
    [declared]
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkExtractionStatusDeclared(r, declared);
    if (v) { offenders.push(v); notify(id, 'P2', r.id, 'documents row holds an undeclared extraction_status', v); }
  }
  record('d_extraction_status_declared', text, offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} row(s) outside {${declared.join(', ')}}` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// ---- (d, delisted reads): #983 / OD-132 — every row the post-listing price job set DELISTED,
// named with the three consecutive delisting reads that set it, so a false delisting is read the
// next morning. A DELISTED row without exactly those three reads (and delisted_at = the third)
// was not made by the rule and FAILS. A DB without migration 0066 is UNVERIFIABLE.
async function checkD_delistedReads() {
  const id = 'd_delisted_reads';
  const text = 'every DELISTED ipos row carries the three consecutive delisting reads that set it (#983, OD-132)';
  const cols = await q(
    `SELECT 1 FROM information_schema.columns WHERE table_name = 'ipos' AND column_name = 'delisting_strike_reads'`
  );
  if (cols.length === 0) {
    record('d_delisted_reads', text, 'UNVERIFIABLE', 'ipos.delisting_strike_reads not present on this database (migration 0066 not applied)');
    return;
  }
  const rows = await q(
    `SELECT id, slug, delisting_strikes AS strikes, delisting_strike_reads AS reads, delisted_at::text AS "delistedAt"
       FROM ipos WHERE status::text = 'DELISTED' ORDER BY delisted_at DESC NULLS FIRST`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkDelistedRow(r);
    if (v) { offenders.push(v); notify(id, 'P1', r.id, 'DELISTED row without its three delisting reads', v); }
  }
  const listed = rows.map(describeDelistedRow);
  record('d_delisted_reads', text, offenders.length === 0 ? 'PASS' : 'FAIL',
    `${rows.length} DELISTED row(s)` + (listed.length ? `: ${listed.slice(0, MAX_OFFENDERS).join('; ')}` : '') +
    (offenders.length ? ` | ${offenders.length} without their reads: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// §9.2 item 23 (OD-116/OD-118/OD-150): a hidden IPO receives no scraper write. The table list is
// read from the FK catalog at run time (scripts/lib/hidden-ipo-child-writes.mjs), never typed.
async function checkD_hiddenIpoChildWrites() {
  const id = 'd_hidden_ipo_child_writes';
  const text = 'no child row of a hidden IPO was written after its hidden_at (#1289, OD-150)';
  const cols = await q(`SELECT 1 FROM information_schema.columns WHERE table_name = 'ipos' AND column_name = 'hidden_at'`);
  if (cols.length === 0) {
    record('d_hidden_ipo_child_writes', text, 'UNVERIFIABLE', 'ipos.hidden_at not present on this database (item 23 migration not applied)');
    return;
  }
  const hidden = await q(`SELECT count(*)::int AS n FROM ipos WHERE hidden_at IS NOT NULL`);
  const { plans, unmeasured, staleExemptions } = planHiddenChildWriteCheck(await q(IPO_FK_CATALOG_SQL), await q(TIMESTAMP_COLUMNS_SQL));
  const offenders = [];
  for (const plan of plans) {
    for (const r of await q(childWritesAfterHideSql(plan))) {
      offenders.push({ table: plan.table, ...r });
      notify(id, 'P1', `${plan.table}:${r.id}`, `hidden IPO ${r.slug} got ${r.n} ${plan.table} write(s) after it was hidden`,
        `${plan.table}: ${r.n} row(s), newest ${r.newestWrite}, hidden ${r.hiddenAt}`);
    }
  }
  const v = summariseHiddenChildWrites({ hiddenCount: hidden[0].n, plans, unmeasured, staleExemptions, offenders });
  record('d_hidden_ipo_child_writes', text, v.status, v.detail);
}

// OD-395: the migration skips the guard's triggers, with only a warning, when it lacks TRIGGER rights.
async function checkD_lockGuardInstalled() {
  const id = 'd_lock_guard_installed';
  const text = 'the admin-lock guard trigger is on all nine admin-editable tables (OD-395)';
  const table = await q(`SELECT 1 FROM information_schema.tables WHERE table_name = 'lock_guard_settings'`);
  if (table.length === 0) {
    record('d_lock_guard_installed', text, 'UNVERIFIABLE', 'lock_guard_settings not present on this database (OD-395 migration not applied)');
    return;
  }
  const [{ n }] = await q(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'admin_lock_guard' AND tgenabled <> 'D'`);
  const missing = (await q(MISSING_ROW_TRIGGERS_SQL)).map((r) => r.missing);
  const ok = n === 9 && missing.length === 0;
  const detail = `${n} of 9 triggers present${missing.length ? `; list and row triggers missing or off: ${missing.join(', ')}` : ''}`;
  if (!ok) notify(id, 'P1', 'guard', 'admin-lock guard is not installed on every table', `${detail}; run SELECT install_admin_lock_guard() after granting TRIGGER`);
  record('d_lock_guard_installed', text, ok ? 'PASS' : 'FAIL', detail);
}

// #1304 M1 (§2.9, clarified 2026-10-01): a POSTPONED IPO whose postponement time is unknown
// (ipos.postponed_at NULL) never gets the automatic relaunch clear, so it is listed here for the admin
// by slug. The trigger ipos_stamp_postponed_at must exist, or every new postponement stays unknown.
async function checkD_postponedAtUnknown() {
  const id = 'd_postponed_at_unknown';
  const text = 'every POSTPONED IPO has a known postponement time (ipos.postponed_at), else it is listed for the admin (#1304)';
  const cols = await q(`SELECT 1 FROM information_schema.columns WHERE table_name = 'ipos' AND column_name = 'postponed_at'`);
  if (cols.length === 0) {
    record('d_postponed_at_unknown', text, 'UNVERIFIABLE', 'ipos.postponed_at not present on this database (#1304 migration not applied)');
    return;
  }
  const trig = await q(`SELECT 1 FROM pg_trigger WHERE tgname = 'ipos_stamp_postponed_at' AND NOT tgisinternal`);
  if (trig.length === 0) {
    record('d_postponed_at_unknown', text, 'FAIL', 'trigger ipos_stamp_postponed_at is missing: new postponements are not stamped');
    return;
  }
  const rows = await q(`SELECT slug FROM ipos WHERE status = 'POSTPONED' AND postponed_at IS NULL AND hidden_at IS NULL ORDER BY slug`);
  for (const r of rows) {
    notify(id, 'P3', r.slug, `POSTPONED IPO ${r.slug} has no known postponement time`, 'the automatic relaunch clear will not fire; review its admin values on a relaunch');
  }
  record('d_postponed_at_unknown', text, rows.length === 0 ? 'PASS' : 'WARN',
    `${rows.length} POSTPONED IPO(s) with postponed_at unknown` + (rows.length ? `: ${rows.slice(0, MAX_OFFENDERS).map((r) => r.slug).join('; ')}` : ''));
}

async function checkD_segmentProvenance() {
  const rows = await q(
    `SELECT i.id, i.company_name AS "companyName", i.offering_type AS "offeringType", i.segment,
            EXISTS (
              SELECT 1 FROM field_sources fs
               WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'segment'
            ) AS "hasSegmentProvenance"
       FROM ipos i
      WHERE i.segment IS NOT NULL AND i.hidden_at IS NULL`
  );
  const offenders = [];
  for (const r of rows) {
    const v = checkSegmentHasProvenance(r);
    if (v) { offenders.push(v); notify('d_segment_provenance', 'P2', r.id, `ipos.segment set with no field_sources provenance row: ${r.companyName}`, v); }
  }
  record('d_segment_provenance', 'every ipos row with segment IS NOT NULL carries a field_sources row for segment',
    offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} row(s) with segment set but no recorded source` +
      (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// ---- (e): every web/app/api/** route, enumerated from the filesystem -------
function enumerateApiRoutes() {
  const apiDir = join(REPO_ROOT, 'web', 'app', 'api');
  const routes = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (entry.name === 'route.ts' || entry.name === 'route.js') {
        const rel = relative(apiDir, dirname(full)).split(/[\\/]/).join('/');
        routes.push('/api/' + rel);
      }
    }
  })(apiDir);
  return routes;
}

// A route path may contain [param] / [...param] segments — substitute a
// representative value so the sweep exercises the real handler rather than
// a guaranteed-404 literal bracket.
function fillRouteParams(routePath, sampleSlug, sampleId) {
  return routePath
    .replace(/\[\.\.\.[^\]]+\]/g, sampleSlug)
    .replace(/\[id\]/gi, sampleId)
    .replace(/\[ipoId\]/gi, sampleId)
    .replace(/\[table\]/gi, 'ipos')
    .replace(/\[slug\]/gi, sampleSlug)
    .replace(/\[[^\]]+\]/g, sampleSlug);
}

async function checkE() {
  const allRoutes = enumerateApiRoutes();
  const adminRoutes = allRoutes.filter((r) => r.startsWith('/api/admin/'));
  const publicRoutes = allRoutes.filter((r) => !r.startsWith('/api/admin/'));

  const [{ slug } = {}] = await q(`SELECT slug FROM ipos WHERE hidden_at IS NULL AND ${REAL_IPO} AND status = 'LISTED' ORDER BY listing_date DESC NULLS LAST LIMIT 1`);
  const [{ id } = {}] = await q(`SELECT id FROM ipos WHERE hidden_at IS NULL AND ${REAL_IPO} AND status = 'LISTED' ORDER BY listing_date DESC NULLS LAST LIMIT 1`);
  const sampleSlug = slug || 'sample-ipo';
  const sampleId = id || '00000000-0000-0000-0000-000000000000';

  const offenders = [];
  // S7 OD-61 half (docs/design/s7-consensus-check-plan.md): reuses this SAME loop's
  // already-fetched response text -- see classifyVerdictLeak's own header comment for why a
  // second sweep is not built. Admin routes are excluded by the EXISTING publicRoutes filter
  // above (adminRoutes = startsWith('/api/admin/')), named here explicitly per the plan rather
  // than relying on that filter silently.
  const verdictLeakOffenders = [];
  let unreachable = 0;
  for (const route of publicRoutes) {
    const path = fillRouteParams(route, sampleSlug, sampleId);
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch(BASE_URL + path, { signal: ctrl.signal }).finally(() => clearTimeout(t));
      const text = await res.text();
      const cls = classifyRouteResponse(path, res.status, text);
      if (cls.fail) offenders.push(`${path} — ${cls.reasons.join('; ')}`);
      const verdictCls = classifyVerdictLeak(path, text);
      if (verdictCls.fail) verdictLeakOffenders.push(`${path} — ${verdictCls.reasons.join('; ')}`);
    } catch (e) {
      unreachable++;
    }
  }
  for (const o of offenders) notify('e_route_sweep', 'P1', o.split(' — ')[0], `Public API route unhealthy: ${o.split(' — ')[0]}`, o);
  // ANY unreachable route means this sweep did not cover its whole population.
  // The first cut only reported UNVERIFIABLE when EVERY route was unreachable,
  // so 39/40 reachable + 1 hanging read as a clean PASS (checker finding). A
  // real FAIL still dominates — an unreachable route cannot un-break a broken
  // one — but a sweep with holes and no failures is BLIND, not green.
  const status = offenders.length > 0 ? 'FAIL' : unreachable > 0 ? 'UNVERIFIABLE' : 'PASS';
  record('e_route_sweep', `every web/app/api/** public route (${publicRoutes.length} enumerated, ${adminRoutes.length} admin routes skipped) returns non-5xx with no SQL/stack leak`,
    status, `${offenders.length} failing, ${unreachable} unreachable (of ${publicRoutes.length})` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join(' | ')}` : ''));

  for (const o of verdictLeakOffenders) notify('e_verdict_leak_sweep', 'P1', o.split(' — ')[0], `Public API route leaks a consensus verdict: ${o.split(' — ')[0]}`, o);
  const verdictLeakStatus = verdictLeakOffenders.length > 0 ? 'FAIL' : unreachable > 0 ? 'UNVERIFIABLE' : 'PASS';
  record('e_verdict_leak_sweep',
    `every web/app/api/** public route (${publicRoutes.length} enumerated, ${adminRoutes.length} admin routes excluded by design — OD-61) carries no "verdict" or "witnesses" JSON key`,
    verdictLeakStatus,
    `${verdictLeakOffenders.length} leaking, ${unreachable} unreachable (of ${publicRoutes.length})` + (verdictLeakOffenders.length ? `: ${verdictLeakOffenders.slice(0, MAX_OFFENDERS).join(' | ')}` : ''));
}

// ---- (e2): #350 — an unknown IPO slug must 404, never resolve to a
// different company via the fuzzy fallback. Three nonsense slugs (never a
// real row) must each 404; one real, currently-live slug must resolve to
// itself. Catches the NEXT member of the class: any slug the fuzzy fallback
// starts resolving to an unrelated IPO again (threshold regression, a
// normalization change, a new confusable pair) fails this check the same
// night it ships.
async function checkE_unknownSlug404() {
  const nonsenseSlugs = [
    'zzz-not-a-real-ipo',
    'this-company-does-not-exist-ltd',
    'qwzxy-industries-fake-9999',
  ];

  const offenders = [];
  let unreachable = 0;
  for (const slug of nonsenseSlugs) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch(`${BASE_URL}/api/ipos/${slug}`, { signal: ctrl.signal }).finally(() => clearTimeout(t));
      if (res.status !== 404) {
        offenders.push(`${slug} -> HTTP ${res.status} (want 404)`);
      }
    } catch (e) {
      unreachable++;
    }
  }

  const [{ slug: realSlug } = {}] = await q(
    `SELECT slug FROM ipos WHERE hidden_at IS NULL AND ${REAL_IPO} ORDER BY listing_date DESC NULLS LAST, created_at DESC LIMIT 1`
  );
  let realSlugOk = null; // null = skipped (no row to test against)
  if (realSlug) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch(`${BASE_URL}/api/ipos/${realSlug}`, { signal: ctrl.signal }).finally(() => clearTimeout(t));
      const body = res.ok ? await res.json().catch(() => null) : null;
      const resolved = detailBodySlug(body);
      realSlugOk = res.ok && resolved === realSlug;
      if (!realSlugOk) {
        offenders.push(`${realSlug} (real slug) -> HTTP ${res.status}, resolved slug ${resolved ?? 'n/a'} (want itself)`);
      }
    } catch (e) {
      unreachable++;
    }
  }

  const status = offenders.length > 0 ? 'FAIL' : unreachable > 0 ? 'UNVERIFIABLE' : 'PASS';
  record(
    'e_unknown_slug_404',
    `/api/ipos/<slug>: ${nonsenseSlugs.length} nonsense slugs 404, and a real slug resolves to itself (never a different IPO via the fuzzy fallback, #350)`,
    status,
    `${offenders.length} failing, ${unreachable} unreachable` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join(' | ')}` : realSlug ? `; real slug checked: ${realSlug}` : '; no LISTED row to check the positive case')
  );
}

// ---- (f2, #818 / F-181): rows the conflict writer must never produce ------------
async function checkF_conflictWriterNoise() {
  const label = 'no data_conflicts row written in 48h on a bookkeeping field or with float residue in a rupee-amount value (#818)';
  if (!(await tableExists('data_conflicts'))) {
    record('f_conflict_writer_noise', label, 'UNVERIFIABLE', 'data_conflicts table not present');
    return;
  }
  const rows = await q(conflictWriterNoiseSql());
  const offenders = rows.map((r) => `${r.slug ?? '?'} ${r.fieldName} ${r.source1}=${r.value1} vs ${r.source2}=${r.value2}`);
  if (offenders.length) {
    notify('f_conflict_writer_noise', 'P2', 'aggregate', 'data_conflicts writer noise (bookkeeping field or float residue)', offenders.slice(0, MAX_OFFENDERS).join(' | '));
  }
  record('f_conflict_writer_noise', label, offenders.length ? 'FAIL' : 'PASS', `${offenders.length} row(s)` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join(' | ')}` : ''));
}

// ---- (f): conflict noise ratio + shrink-only backlog ratchet ----------------
async function checkF() {
  if (!(await tableExists('data_conflicts'))) {
    record('f_conflict_noise_ratio', 'unresolved data_conflicts noise ratio < 5% AND backlog within shrink-only ratchet baseline', 'UNVERIFIABLE', 'data_conflicts table not present');
    return;
  }
  const [{ dbName }] = await q(`SELECT current_database() AS "dbName"`);
  // OD-75 round 2 (PR #914): admin-only SOURCE_CHANGED_OWN_VALUE rows never count toward the backlog.
  // Item 9: probe once before building any document_id-dependent SQL — the audited DB may lag main's migrations.
  await ensureDocumentIdProbe(q);
  const [{ total }] = await q(unresolvedConflictCountSql());
  const [{ noise }] = await q(unresolvedConflictNoiseSql());
  const cls = classifyConflictNoiseRatio(total, noise);
  if (cls.fail) notify('f_conflict_noise_ratio', 'P2', 'aggregate', 'data_conflicts noise ratio too high', `${noise}/${total} (${(cls.ratio * 100).toFixed(1)}%) unresolved conflicts are noise (empty value2 or value1==value2)`);

  // F2 (#191, round 2): a flat 500-row ceiling is red forever on a database
  // that starts above 500 (staging: 14,252) — a ratchet instead: FAIL only on
  // a RISE above this database's checked-in baseline (T-285 unbounded-growth
  // class), WARN (not FAIL) with the delta on a fall, and the baseline is
  // only ever lowered by an explicit `--rebaseline-conflicts` run, which
  // itself refuses to raise a stored baseline.
  if (REBASELINE_CONFLICTS) {
    const baseline = readConflictBaseline();
    const existing = baseline.databases[dbName]?.unresolved ?? null;
    const next = nextRatchetBaseline(existing, total);
    baseline.databases[dbName] = { unresolved: next, recordedAt: new Date().toISOString() };
    writeConflictBaseline(baseline);
    console.log(`[REBASELINE] data_conflicts backlog for "${dbName}": ${existing ?? '(none)'} -> ${next}`);
  }
  const baselineNow = readConflictBaseline();
  const baselineEntry = baselineNow.databases[dbName]?.unresolved ?? null;
  const ratchetCls = classifyConflictBacklogRatchet(total, baselineEntry);
  if (ratchetCls.status === 'FAIL') {
    notify('f_conflict_noise_ratio', 'P2', 'aggregate', 'data_conflicts unresolved backlog ROSE above its shrink-only baseline', `${total} unresolved > baseline ${ratchetCls.baseline} for database "${dbName}" (+${ratchetCls.delta}) — unbounded-growth class, T-285`);
  }

  const status = cls.fail || ratchetCls.status === 'FAIL' ? 'FAIL'
    : ratchetCls.status === 'UNVERIFIABLE' ? 'UNVERIFIABLE'
    : 'PASS';
  const ratchetDetail = ratchetCls.status === 'UNVERIFIABLE'
    ? `no ratchet baseline seeded for database "${dbName}" — run --rebaseline-conflicts to seed`
    : ratchetCls.status === 'WARN'
      ? `backlog fell ${Math.abs(ratchetCls.delta)} below baseline ${ratchetCls.baseline} (WARN; baseline not auto-lowered, rerun --rebaseline-conflicts to lower it)`
      : `${total} vs baseline ${ratchetCls.baseline} (${ratchetCls.delta >= 0 ? '+' : ''}${ratchetCls.delta})`;
  record('f_conflict_noise_ratio', 'unresolved data_conflicts noise ratio < 5% AND backlog within shrink-only ratchet baseline', status, `${noise}/${total} = ${(cls.ratio * 100).toFixed(1)}% noise; ${ratchetDetail}`);
}

// ---- (g1): repeated-WARN detector (#191 F1) ---------------------------------
// A validation warning logged 20+ times per cycle while the mis-typed rows
// still write through stops being a signal (T-272 P2-2, InvIT/REIT). Groups
// scraper_logs FAILURE/PARTIAL rows by their (truncated) error message over
// the last 24h; any single message occurring more than the threshold FAILs.
async function checkG1_repeatedWarn() {
  if (!(await tableExists('scraper_logs'))) {
    record('g_repeated_warn', `no single scraper_logs message repeats >${REPEATED_MESSAGE_MAX_OCCURRENCES_24H}x/24h`, 'UNVERIFIABLE', 'scraper_logs table not present');
    return;
  }
  const rows = await q(`
    SELECT left(error_message, 120) AS message, status, count(*)::int AS count
      FROM scraper_logs
     WHERE status IN ('FAILURE', 'PARTIAL')
       AND error_message IS NOT NULL
       AND created_at > now() - interval '24 hours'
     GROUP BY 1, 2
     HAVING count(*) > $1
     ORDER BY count(*) DESC`, [REPEATED_MESSAGE_MAX_OCCURRENCES_24H]);
  const cls = classifyRepeatedMessages(rows);
  for (const o of cls.offenders.slice(0, MAX_OFFENDERS)) {
    notify('g_repeated_warn', 'P2', o.message, 'scraper_logs message repeated beyond threshold', `"${o.message}" (${o.status}) logged ${o.count}x in the last 24h (>${REPEATED_MESSAGE_MAX_OCCURRENCES_24H}) — a signal that repeats forever stops being a signal`);
  }
  // #599: was `${cls.offenders.length} offending message(s)` — a bare count
  // (signal-ownership.md R1 violation). Now mirrors m_blocked_all_age /
  // l_nse_status_crosscheck: the offending message text (truncated to 120
  // chars by the query), its status ("level") and its repeat count, one per
  // offender, bounded by MAX_OFFENDERS like every other identity list in
  // this file.
  record('g_repeated_warn', `no single scraper_logs message repeats >${REPEATED_MESSAGE_MAX_OCCURRENCES_24H}x/24h`, cls.fail ? 'FAIL' : 'PASS', formatRepeatedMessagesDetail(cls.offenders.slice(0, MAX_OFFENDERS)));
}

// ---- (g3): inert detector, WINDOWED (#191 F3, T-465 round 2) ----------------
// The important one, per the issue: a detector reporting zero is
// indistinguishable from a healthy system UNLESS cross-checked against an
// invariant independently known to be violated (T-272 P3-5, conflictsDetected
// read 0 across 3,760 fields while real disagreements demonstrably existed).
// Round 2: compares LIKE WITH LIKE — violations are counted only among rows
// whose relevant fields were WRITTEN in the same trailing-24h window the
// conflict count is windowed to (round 1 compared an all-time violation
// snapshot against a 24h conflict count: a violation caught days ago with no
// new activity, or one that never involves cross-source disagreement, was
// wrongly called "inert"). An empty windowed population (nothing written)
// SKIPs — the cross-check has nothing to say, so a quiet night is never
// silently read as "detector healthy".
async function checkG3_inertDetector() {
  if (!(await tableExists('data_conflicts')) || !(await tableExists('ipos'))) {
    record('g_inert_detector', 'windowed price-band violations without any windowed conflicts inserted -> detector inert', 'UNVERIFIABLE', 'data_conflicts or ipos table not present');
    return;
  }
  const priceRows = await q(`SELECT price_range_min, price_range_max FROM ipos WHERE hidden_at IS NULL AND ${REAL_IPO} AND updated_at > now() - interval '24 hours'`);
  const population = priceRows.length;
  const violations = priceRows.filter((r) => checkPriceBand(r) !== null).length;
  // OD-75 round 2: an admin-only self-change row is not evidence the detector is alive.
  await ensureDocumentIdProbe(q);
  const [{ inserted }] = await q(conflictsInserted24hSql());
  const cls = classifyInertDetector(population, violations, inserted);
  if (cls.status === 'FAIL') notify('g_inert_detector', 'P1', 'aggregate', 'conflict detector appears inert', `${cls.violations} of ${cls.population} IPO row(s) written in the last 24h fail checkPriceBand (real corruption exists) but 0 data_conflicts rows were inserted in that SAME window — the detector is inert, not the data clean`);
  record('g_inert_detector', 'windowed price-band violations without any windowed conflicts inserted -> detector inert', cls.status, `${cls.violations} violation(s) among ${cls.population} row(s) written/24h, ${cls.inserted} conflict(s) inserted/24h`);
}

// ---- (m): document_fetch_state — did the document machine do its job? ---------
// T-403 WP B, decision-matrix 7.4 item 4. Four FAIL-level checks plus one WARN.
// The most important is m_live_ipo_has_state: every other check reads rows the
// job wrote, and only that one notices it wrote NONE — i.e. that the whole
// machine silently stopped.
async function checkM() {
  if (!(await tableExists('document_fetch_state'))) {
    // UNVERIFIABLE, never PASS: a missing table means the audit is BLIND to
    // documents tonight, which is not the same as documents being healthy.
    record('m_document_state', 'document_fetch_state checks', 'UNVERIFIABLE',
      'document_fetch_state table not present (migration 0035 not applied here)');
    return;
  }

  const now = new Date().toISOString();
  // Only meaningful once WP C wires the extractor; until then FOUND is terminal
  // by design and this check is deliberately inert rather than noisily wrong.
  const extractionWired = process.env.ENABLE_DRHP_EXTRACTION === 'true';

  const rows = await q(`
    SELECT s.doc_type, s.state, s.blocked_since_at, s.last_attempt_at, s.first_seen_at,
           s.last_attempt, s.attempted_at_stage, s.extractor_version, i.company_name, i.open_date, i.close_date,
           i.status AS ipo_status, i.bse_ipo_no
      FROM document_fetch_state s JOIN ipos i ON i.id = s.ipo_id
     WHERE i.hidden_at IS NULL AND i.offering_type = 'IPO'
  `);

  const norm = (r) => ({
    docType: r.doc_type, state: r.state, blockedSinceAt: r.blocked_since_at,
    lastAttemptAt: r.last_attempt_at, firstSeenAt: r.first_seen_at,
    lastAttempt: r.last_attempt, attemptedAtStage: r.attempted_at_stage, ipoStatus: r.ipo_status, bseIpoNo: r.bse_ipo_no,
    extractorVersion: r.extractor_version, companyName: r.company_name,
    openDate: r.open_date, closeDate: r.close_date,
  });

  // #861: `m_document_state` is declared in section "checks", so the coverage
  // floor counts it as live — but its ONLY record() call was the
  // table-missing branch above. On a healthy night, when the table exists,
  // this function records under m_blocked_all_age / m_found_not_extracted /
  // m_extraction_stuck and `m_document_state` emitted nothing at all.
  //
  // The wire-or-retire self-test could not see it: that test asks "does a
  // record() call exist for this id?", which is true. `check_roster` (item 10)
  // asks "did it report tonight?", which is the different question, and it
  // caught this on its first run.
  //
  // So the id now reports on BOTH paths. It is the population line for the
  // per-row checks below: how many rows this function examined at all.
  record('m_document_state', 'document_fetch_state rows examined this run',
    rows.length > 0 ? 'PASS' : 'UNVERIFIABLE',
    rows.length > 0
      ? `${rows.length} document_fetch_state row(s) examined for IPO-type offerings`
      : 'document_fetch_state has no rows for IPO-type offerings — the per-row checks below have nothing to examine, which is not the same as them passing');

  const blocked = rows.map(norm).map((r) => checkBlockedAllAge(r, now)).filter(Boolean);
  for (const v of blocked) notify('m_blocked_all_age', 'P2', v, 'Document blocked on every source > 24h', v);
  record('m_blocked_all_age', 'no document BLOCKED_ALL for more than 24h',
    blocked.length === 0 ? 'PASS' : 'FAIL', blocked.slice(0, MAX_OFFENDERS).join('; '));

  const earlyStamp = rows.map(norm).map((r) => checkOutageStampedEarly(r)).filter(Boolean);
  for (const v of earlyStamp) notify('m_outage_stamped_early', 'P2', v, 'LISTED outage row stamped before its retries (E1688)', v);
  record('m_outage_stamped_early', 'no LISTED BLOCKED_ALL row stamped with its stage inside the first 6h of its outage',
    earlyStamp.length === 0 ? 'PASS' : 'FAIL', earlyStamp.slice(0, MAX_OFFENDERS).join('; '));

  const neverAsked = rows.map(norm).map((r) => checkBseNumberNeverAsked(r, now)).filter(Boolean);
  for (const v of neverAsked) notify('m_bse_number_never_asked', 'P2', v, 'BSE never asked with the issue number (OD-313)', v);
  record('m_bse_number_never_asked', 'no LISTED offer document row left unasked of BSE 48h after a visit without the number',
    neverAsked.length === 0 ? 'PASS' : 'FAIL', neverAsked.slice(0, MAX_OFFENDERS).join('; '));

  const unread = rows.map(norm).map((r) => checkFoundNotExtracted(r, now, extractionWired)).filter(Boolean);
  for (const v of unread) notify('m_found_not_extracted', 'P2', v, 'Document found but never read', v);
  record('m_found_not_extracted',
    `no document FOUND-but-unextracted for more than 48h${extractionWired ? '' : ' (inert: extractor not wired)'}`,
    unread.length === 0 ? 'PASS' : 'FAIL', unread.slice(0, MAX_OFFENDERS).join('; '));

  // M-4: a document the pipeline can never REACH settles as NOT_YET_FILED and
  // stays there silently. That is the shape T-403's B-1 produced for every DRHP,
  // and nothing would have noticed it without this check.
  const staleUnfiled = rows.map(norm).map((r) => checkNotYetFiledAge(r, now)).filter(Boolean);
  for (const v of staleUnfiled) notify('m_not_yet_filed_age', 'P2', v, 'Document NOT_YET_FILED past its filing calendar', v);
  record('m_not_yet_filed_age', 'no document NOT_YET_FILED past its filing calendar (DRHP 14d / RHP 2d / Prospectus 3d / anchor 1d)',
    staleUnfiled.length === 0 ? 'PASS' : 'FAIL', staleUnfiled.slice(0, MAX_OFFENDERS).join('; '));

  // #796: every check above reads FROM document_fetch_state, so it can only
  // grade a row that EXISTS — it measures the AGE or STATE of a record and is
  // structurally incapable of reporting its ABSENCE. The stage-gate deadlock
  // (#795, failure class `stage gate requires the value the gated work would
  // supply`) produces exactly that shape: an UPCOMING issue with no price band
  // never reaches PRE_OPEN, so PRICE_BAND_AD is never due, so no row is ever
  // created, so nothing above says a word — while the IPO walks to its open
  // date with a blank price band on the page.
  //
  // This check is therefore anchored on the ENTITY (`ipos`) with a NOT EXISTS,
  // not on the tracking table. Measured on staging 2026-09-19: of 20 live IPOs
  // opening within 7 days it flagged exactly 2 (Anand Seamless 09-22, Liqvd
  // Digital 09-23) and passed the other 18, so a PASS carries information.
  // P1, not P2: the window closes. An IPO opening on the 22nd cannot be fixed
  // on the 23rd.
  const missingBandTracking = await q(`
    SELECT i.company_name, i.open_date
      FROM ipos i
     WHERE i.hidden_at IS NULL AND i.offering_type = 'IPO'
       AND i.status IN ('UPCOMING', 'OPEN')
       AND i.open_date IS NOT NULL
       AND i.open_date <= (CURRENT_DATE + INTERVAL '7 days')
       AND NOT EXISTS (
         SELECT 1 FROM document_fetch_state s
          WHERE s.ipo_id = i.id AND s.doc_type = 'PRICE_BAND_AD'
       )
     ORDER BY i.open_date
  `);
  const untracked = missingBandTracking.map(
    (r) => `${r.company_name} (opens ${String(r.open_date).slice(0, 10)}): no PRICE_BAND_AD fetch-state row`
  );
  for (const v of untracked) {
    notify('m_upcoming_missing_price_band_tracking', 'P1', v, 'Live IPO has no PRICE_BAND_AD tracking row', v);
  }
  record('m_upcoming_missing_price_band_tracking',
    'every IPO opening within 7 days has a PRICE_BAND_AD fetch-state row',
    untracked.length === 0 ? 'PASS' : 'FAIL', untracked.slice(0, MAX_OFFENDERS).join('; '));

  // r6: an absence NOBODY OBSERVED. `m_not_yet_filed_age` above only notices
  // days later, once the filing calendar has run out; this reads the row's own
  // rung chain on the first night and fails when a NOT_YET_FILED for a type the
  // exchanges cannot serve has no answered rung behind it. Four rounds of T-403
  // Class 1 arrived through four different doors; this check does not care which.
  const unevidenced = rows.map(norm).map((r) => checkAbsenceWithoutEvidence(r)).filter(Boolean);
  for (const v of unevidenced)
    notify('m_absence_without_evidence', 'P2', v, 'Document NOT_YET_FILED with no rung that answered', v);
  record('m_absence_without_evidence',
    'no NOT_YET_FILED row whose rung chain contains zero answered rungs',
    unevidenced.length === 0 ? 'PASS' : 'FAIL', unevidenced.slice(0, MAX_OFFENDERS).join('; '));

  const failedExtractions = rows.map(norm).map(checkExtractFailed).filter(Boolean);
  record('m_extract_failed', 'no document stuck in EXTRACT_FAILED (WARN-level)',
    failedExtractions.length === 0 ? 'PASS' : 'WARN', failedExtractions.slice(0, MAX_OFFENDERS).join('; '));

  // m_extraction_stuck (round 5, #333 follow-up): m_extract_failed above is
  // WARN-only and blind to `documents.extraction_status` entirely (MANUAL_REVIEW,
  // or FAILED behind a HARD_FAILURE marker) — see checkExtractionStuck's header
  // comment. FAIL-level, joins `documents` to its sibling `document_fetch_state`
  // row (same ipo+doc_type) so all three stuck shapes are caught in one check.
  const extractionStuckRows = await q(`
    SELECT i.company_name, i.slug, i.status AS ipo_status, i.id AS ipo_id, d.id AS document_id, d.type AS doc_type,
           d.extraction_status, d.extraction_error, d.retry_count, d.updated_at AS doc_updated_at,
           fs.state AS fetch_state
      FROM documents d
      JOIN ipos i ON i.id = d.ipo_id
      LEFT JOIN document_fetch_state fs ON fs.ipo_id = d.ipo_id AND fs.doc_type = d.type
     WHERE i.hidden_at IS NULL AND i.${REAL_IPO}
       AND i.status IN ('UPCOMING','OPEN','CLOSED','LISTED')
       AND (d.type = ANY($1) OR d.retry_count >= $2 OR starts_with(d.extraction_error, 'UNFINISHED_EXHAUSTED:') OR starts_with(d.extraction_error, 'blocked_after_'))
  `, [FILING_EXTRACTOR_STUCK_TYPES, MAX_EXTRACTION_ATTEMPTS]);
  const nowMs = Date.now();
  const extractionStuck = extractionStuckRows
    .map((r) => ({
      ipoId: r.ipo_id,
      documentId: r.document_id,
      companyName: r.company_name,
      slug: r.slug,
      ipoStatus: r.ipo_status,
      docType: r.doc_type,
      extractionStatus: r.extraction_status,
      extractionError: r.extraction_error,
      retryCount: r.retry_count,
      fetchState: r.fetch_state,
      hoursSinceUpdate: r.doc_updated_at ? (nowMs - new Date(r.doc_updated_at).getTime()) / (1000 * 60 * 60) : null,
    }))
    .map(checkExtractionStuck)
    .filter(Boolean);
  for (const v of extractionStuck)
    notify('m_extraction_stuck', 'P1', v, 'Required document type stuck in extraction (MANUAL_REVIEW/EXTRACT_FAILED/HARD_FAILURE) past 48h', v);
  record('m_extraction_stuck',
    'no DRHP/RHP/PROSPECTUS stuck MANUAL_REVIEW, EXTRACT_FAILED, or FAILED+HARD_FAILURE for more than 48h on a live IPO, and no document of ANY type at the retry ceiling (blocked or retry_count >= 10), whatever its age',
    extractionStuck.length === 0 ? 'PASS' : 'FAIL', extractionStuck.slice(0, MAX_OFFENDERS).join('; '));

  const liveIpos = await q(`
    SELECT i.company_name, i.status, count(s.id)::int AS state_row_count
      FROM ipos i LEFT JOIN document_fetch_state s ON s.ipo_id = i.id
     WHERE i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('UPCOMING','OPEN','CLOSED')
     GROUP BY i.id, i.company_name, i.status
  `);
  const forgotten = liveIpos
    .map((r) => checkLiveIpoHasStateRows({ companyName: r.company_name, status: r.status, stateRowCount: r.state_row_count }))
    .filter(Boolean);
  for (const v of forgotten) notify('m_live_ipo_has_state', 'P2', v, 'Live IPO has no document state rows', v);
  record('m_live_ipo_has_state', 'every UPCOMING/OPEN/CLOSED IPO has document_fetch_state rows',
    forgotten.length === 0 ? 'PASS' : 'FAIL', forgotten.slice(0, MAX_OFFENDERS).join('; '));

  // j_live_row_without_provenance (#735 RCA, 2026-09-30): the row-level
  // sibling of m_live_ipo_has_state above, for field_sources instead of
  // document_fetch_state. ADVENZYMES on staging had 0 field_sources rows
  // and was invisible to every per-field provenance check (e.g.
  // checkSegmentHasProvenance) because those checks only fire when a FIELD
  // has a value with no source — a row that never went through
  // consolidation at all has no fields to be missing provenance FROM.
  const liveRowsProvenance = await q(`
    SELECT i.company_name, i.slug, i.status, count(fs.id)::int AS field_sources_count
      FROM ipos i LEFT JOIN field_sources fs ON fs.ipo_id = i.id
     WHERE i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('UPCOMING','OPEN')
     GROUP BY i.id, i.company_name, i.slug, i.status
  `);
  const orphaned = liveRowsProvenance
    .map((r) => checkLiveRowWithoutProvenance({ companyName: r.company_name, slug: r.slug, status: r.status, fieldSourcesCount: r.field_sources_count }))
    .filter(Boolean);
  for (const v of orphaned) notify('j_live_row_without_provenance', 'P2', v, 'Live IPO row has zero field_sources rows — never consolidated', v);
  record('j_live_row_without_provenance', 'every UPCOMING/OPEN IPO has at least one field_sources row',
    orphaned.length === 0 ? 'PASS' : 'FAIL', orphaned.slice(0, MAX_OFFENDERS).join('; '));

  // listed_rotation_stall (2026-09-06): the check above deliberately excludes
  // LISTED (STAGE_DOCUMENT_TYPES.LISTED === [] — nothing NEW becomes due), but
  // `dueDocTypesForStage` is cumulative, so a LISTED IPO still needed every
  // earlier-stage document already fetched. A LISTED IPO inside the 10-day
  // rotation window with `documents` on file but ZERO `document_fetch_state`
  // rows sorts first in the LISTED rotation order forever (NULLS FIRST on
  // MAX(last_attempt_at)) and starves every LISTED row behind it.
  const listedRotationCandidates = await q(`
    SELECT i.company_name, i.slug, i.status,
           EXTRACT(EPOCH FROM (now() - i.listing_date)) / 86400.0 AS days_since_listing,
           count(DISTINCT s.id)::int AS state_row_count,
           count(DISTINCT d.id)::int AS documents_row_count,
           count(DISTINCT s.id) FILTER (
             WHERE s.state NOT IN ('FOUND', 'NOT_APPLICABLE', 'SUPERSEDED')
               AND (s.next_retry_at IS NULL OR s.next_retry_at <= now())
           )::int AS incomplete_row_count,
           EXTRACT(EPOCH FROM (now() - MAX(s.last_attempt_at))) / 3600.0 AS hours_since_last_attempt
      FROM ipos i
      LEFT JOIN document_fetch_state s ON s.ipo_id = i.id
      LEFT JOIN documents d ON d.ipo_id = i.id
     WHERE i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status = 'LISTED' AND i.listing_date IS NOT NULL
       AND i.listing_date >= now() - interval '${LISTED_ROTATION_WINDOW_DAYS} days'
     GROUP BY i.id, i.company_name, i.slug, i.status, i.listing_date
  `);
  const rotationStalled = listedRotationCandidates
    .map((r) => checkListedRotationStall({
      companyName: r.company_name,
      slug: r.slug,
      status: r.status,
      daysSinceListing: r.days_since_listing,
      stateRowCount: r.state_row_count,
      documentsRowCount: r.documents_row_count,
      incompleteRowCount: r.incomplete_row_count,
      hoursSinceLastAttempt: r.hours_since_last_attempt,
    }))
    .filter(Boolean);
  for (const v of rotationStalled)
    notify('listed_rotation_stall', 'P2', v, 'LISTED IPO stuck at the front of the document rotation', v);
  record('listed_rotation_stall',
    `no LISTED IPO inside the ${LISTED_ROTATION_WINDOW_DAYS}-day live window is stuck at the front of the rotation: documents on file with 0 fetch-state rows, or due rows with MAX(last_attempt_at) older than ${STALE_ROTATION_HOURS}h`,
    rotationStalled.length === 0 ? 'PASS' : 'FAIL', rotationStalled.slice(0, MAX_OFFENDERS).join('; '));

  // Item 8 slice 3a (#610): does a completed prospectus-family extraction
  // actually YIELD the issuer's ratios, or does it come back empty in silence?
  //
  // `financial_ratios.py` shipped in #638 with zero importers - correct,
  // tested, and never called - so every extraction produced null ratios and
  // nothing anywhere said so. That is the class this check watches: not "the
  // ratio is wrong" but "the reader stopped running and no one noticed".
  //
  // PASS needs one of two things per document, never a bare count: a
  // current_ratio on the row, or a recorded reason for its absence in the E9
  // evidence (the extractor emits `ratio_note_not_in_document` /
  // `ratio_row_not_in_note` / `balance_sheet_inputs_absent:...`). An absence
  // with neither is the failure.
  //
  // Scoped to documents extracted AFTER the fix, because the backfill of
  // already-completed documents is slice 3b: judging pre-fix rows against a
  // post-fix behaviour would report a permanent FAIL that no night can clear.
  const ratioRows = await q(`
    SELECT i.company_name, d.id::text AS document_id, d.type::text AS doc_type,
           fd.current_ratio IS NOT NULL AS has_ratio,
           coalesce(s.evidence::text, '') AS step_evidence,
           dfs.extractor_version
      FROM documents d
      JOIN ipos i ON i.id = d.ipo_id
      LEFT JOIN financial_data fd ON fd.ipo_id = d.ipo_id
      LEFT JOIN ipo_pipeline_steps s ON s.ipo_id = d.ipo_id AND s.step_id = 'E9'
      LEFT JOIN LATERAL (
        SELECT f.extractor_version FROM document_fetch_state f
         WHERE f.document_id = d.id
         ORDER BY f.extracted_at DESC NULLS LAST LIMIT 1
      ) dfs ON true
     WHERE i.hidden_at IS NULL AND i.${REAL_IPO}
       AND d.type::text IN ('RHP', 'DRHP', 'PROSPECTUS')
       AND d.extraction_status = 'COMPLETED'
       AND d.extracted_at IS NOT NULL
       AND d.extracted_at >= timestamp '${RATIO_WIRING_MERGED_AT}'
  `);
  // #771: the verdict reads E9 `ratioReasons.current_ratio` only (quick_ratio
  // always records a reason, so an any-token match passed everything), and it
  // JUDGES only documents stored by the fixed reader - compared by the stored
  // extractor_version, not by a date. Older documents are pending re-read (the
  // version bump re-opens them), never FAIL: a pre-fix row judged against
  // post-fix behaviour is a FAIL no night can clear (signal-ownership R5).
  const ratioVerdicts = ratioRows.map((r) => ({
    r,
    ...ratioYieldVerdict({ stepEvidence: r.step_evidence, extractorVersion: r.extractor_version }),
  }));
  const ratioSummary = summarizeRatioYield(ratioVerdicts);
  const ratioSilent = ratioVerdicts
    .filter((v) => v.status === 'FAIL')
    .map(({ r, cause }) => `${r.company_name} (${r.doc_type} ${r.document_id.slice(0, 8)} @${r.extractor_version}): ${cause} [#${RATIO_YIELD_TRACKING_ISSUE}]`);
  for (const v of ratioSilent)
    notify('issuer_ratio_yield', 'P2', v, 'A completed filing extraction yielded no issuer ratio and named no cause', v);
  const ratioCounts = `${ratioSummary.judged} judged at >= ${RATIO_FIXED_EXTRACTOR_VERSION}, ${ratioSummary.pending} pending re-read, ${ratioSummary.refused} refused with a named reason, ${ratioSummary.fails} FAIL`;
  record('issuer_ratio_yield',
    `every COMPLETED RHP/DRHP/PROSPECTUS stored at extractor ${RATIO_FIXED_EXTRACTOR_VERSION} or later either read its current ratio FOR the latest statement period (E9 ratioRead period = latest_statement_period, value 0-50), refused with a named reason, or truthfully has no ratio note (no page prints a Current Ratio line); older ones are pending re-read (${ratioCounts}; tracking #${RATIO_YIELD_TRACKING_ISSUE})`,
    ratioSummary.status,
    ratioRows.length === 0
      ? `no prospectus-family document has completed extraction since ${RATIO_WIRING_MERGED_AT}`
      : ratioSummary.status === 'UNVERIFIABLE'
        ? `no document re-read by the fixed reader yet: ${ratioCounts}`
        : [ratioCounts, ...ratioSilent.slice(0, MAX_OFFENDERS)].join('; '));

  // #545: does a completed prospectus extraction YIELD the issuer's promoters
  // and listed peers? Both are printed in every RHP/DRHP (the cover's "OUR
  // PROMOTERS:" line; the Basis for Offer Price peer comparison), yet staging on
  // 2026-09-26 had 59 of 91 COMPLETED RHP/DRHP documents on IPOs with 0 promoter
  // rows and 89 of 91 with 0 peer rows, and nothing said so. An IPO with no peer
  // rows PASSES only when its E6 step carries the extractor's own statement that
  // the issuer has no listed peer - any other empty result is a miss with an
  // identity, never a count. Scoped to documents extracted after the fix, for
  // the same reason as issuer_ratio_yield: earlier rows cannot carry what the
  // extractor did not yet emit, and are only re-read on their next extraction.
  const yieldRows = await q(`
    SELECT i.company_name, d.id::text AS document_id, d.type::text AS doc_type,
           (SELECT count(*) FROM promoters p WHERE p.ipo_id = d.ipo_id)::int AS promoter_rows,
           (SELECT count(*) FROM peer_companies pc WHERE pc.ipo_id = d.ipo_id)::int AS peer_rows,
           coalesce(s.evidence::text, '') AS e6_evidence,
           -- Item 46 (OD-165, OD-158): the cover STATES the issuer has no identifiable promoter
           -- (NSE); the persister records it as an open NOT_PRINTED promoters row.
           EXISTS (SELECT 1 FROM field_extraction_failures fef
                    WHERE fef.ipo_id = d.ipo_id AND fef.document_id = d.id AND fef.table_name = 'promoters'
                      AND fef.rule_id = 'NOT_PRINTED' AND fef.resolved_at IS NULL
                      AND fef.cause LIKE '%: promoters_issuer_states_no_identifiable_promoter') AS promoters_stated_none
      FROM documents d
      JOIN ipos i ON i.id = d.ipo_id
      LEFT JOIN ipo_pipeline_steps s ON s.ipo_id = d.ipo_id AND s.step_id = 'E6'
     WHERE i.hidden_at IS NULL AND i.${REAL_IPO}
       AND d.type::text IN ('RHP', 'DRHP')
       AND d.extraction_status = 'COMPLETED'
       AND d.extracted_at IS NOT NULL
       AND d.extracted_at >= timestamp '${PROMOTER_PEER_WIRING_MERGED_AT}'
  `);
  const yieldMisses = yieldRows.flatMap(judgePromotersPeersYield);
  for (const v of yieldMisses)
    notify('prospectus_promoters_peers_yield', 'P2', v, 'A completed RHP/DRHP extraction left its IPO with no promoters or no peers', v);
  record('prospectus_promoters_peers_yield',
    `every COMPLETED RHP/DRHP extracted since ${PROMOTER_PEER_WIRING_MERGED_AT} leaves its IPO with >=1 promoter row (or a cover-stated no-identifiable-promoter NOT_PRINTED row) and >=1 peer row (or a stated no-listed-peers reason) (${yieldRows.length} document(s) in the population)`,
    yieldRows.length === 0
      ? 'UNVERIFIABLE'
      : (yieldMisses.length === 0 ? 'PASS' : 'FAIL'),
    yieldRows.length === 0
      ? `no RHP/DRHP has completed extraction since ${PROMOTER_PEER_WIRING_MERGED_AT}`
      : yieldMisses.slice(0, MAX_OFFENDERS).join('; '));

  // BRLM count vs the BSE payload (F17). We cannot re-fetch BSE from the audit
  // (read-only, and it would double the traffic), so the comparison is against
  // the count the scraper recorded at write time; a row with no recorded payload
  // count is skipped rather than assumed healthy.
  const brlm = await q(`
    SELECT company_name,
           coalesce(CASE WHEN jsonb_typeof(lead_managers) = 'array' THEN jsonb_array_length(lead_managers) END, 0)::int AS stored_count,
           bse_payload_lead_manager_count::int AS payload_count
      FROM ipos
     WHERE hidden_at IS NULL AND ${REAL_IPO} AND bse_payload_lead_manager_count IS NOT NULL
  `);
  const short = brlm
    .map((r) => checkLeadManagerCount({ companyName: r.company_name, storedLeadManagerCount: r.stored_count, bsePayloadLeadManagerCount: r.payload_count }))
    .filter(Boolean);
  for (const v of short) notify('m_brlm_count', 'P2', v, 'Fewer lead managers stored than BSE lists', v);
  record('m_brlm_count', `stored lead managers >= the BSE payload count (${brlm.length} row(s) with a recorded payload count)`,
    short.length === 0 ? 'PASS' : 'FAIL', short.slice(0, MAX_OFFENDERS).join('; '));

  // #418: m_brlm_count only covers the BSE arm (BSE payload count vs stored
  // count). The NSE-sourced arm (recordDiscoveredLeadManagers's
  // parseNseLeadManagers fallback) has no BSE payload count to compare
  // against, so the one checkable invariant is that its OWN provenance row
  // agrees with the value it claims to have written: every field_sources row
  // naming NSE as the source of ipos.lead_managers must see a non-empty
  // ipos.lead_managers.
  const nseProvenance = await q(`
    SELECT i.company_name, fs.source AS provenance_source,
           coalesce(CASE WHEN jsonb_typeof(i.lead_managers) = 'array' THEN jsonb_array_length(i.lead_managers) END, 0)::int AS stored_count
      FROM field_sources fs
      JOIN ipos i ON i.id = fs.ipo_id AND i.hidden_at IS NULL
     WHERE fs.table_name = 'ipos' AND fs.field_name = 'leadManagers' AND fs.source = 'NSE'
  `);
  const nseOffenders = nseProvenance
    .map((r) => checkNseLeadManagerProvenanceHasValue({ companyName: r.company_name, provenanceSource: r.provenance_source, storedLeadManagerCount: r.stored_count }))
    .filter(Boolean);
  for (const v of nseOffenders) notify('m_brlm_nse_provenance', 'P2', v, 'field_sources names NSE as the lead-manager source but ipos.lead_managers is empty', v);
  record('m_brlm_nse_provenance', `every field_sources row naming NSE as the source of ipos.lead_managers has a non-empty stored value (${nseProvenance.length} such provenance row(s))`,
    nseOffenders.length === 0 ? 'PASS' : 'FAIL', nseOffenders.slice(0, MAX_OFFENDERS).join('; '));

  // E-persister-lm-child-not-stored / LMC-1959-W1: BRLM child rows and the ipos column are two homes of one
  // fact; the check compares the two SETS of names (not only "column empty").
  const brlmChildren = await q(`
    SELECT i.company_name, array_agg(c.name ORDER BY c.name) AS child_names, i.lead_managers,
           EXISTS (SELECT 1 FROM field_protection_metadata p
                    WHERE p.ipo_id = i.id AND p.table_name = 'ipo_intermediaries' AND p.field_name = '*' AND p.is_protected = true) AS admin_owned
      FROM ipo_intermediaries c
      JOIN ipos i ON i.id = c.ipo_id AND i.hidden_at IS NULL
     WHERE c.role::text = 'BRLM'
     GROUP BY i.id, i.company_name, i.lead_managers
  `);
  const brlmChildOffenders = brlmChildren
    .map((r) => checkBrlmChildRowsHaveColumn({ companyName: r.company_name, brlmChildNames: r.child_names, leadManagers: r.lead_managers, intermediariesAdminOwned: r.admin_owned }))
    .filter(Boolean);
  for (const v of brlmChildOffenders) notify('m_brlm_children_have_column', 'P2', v, 'BRLM child rows and ipos.lead_managers name different lead managers', v);
  record('m_brlm_children_have_column', `every IPO with BRLM child rows has the same set of lead managers in ipos.lead_managers (${brlmChildren.length} IPO(s) with BRLM child rows)`,
    brlmChildOffenders.length === 0 ? 'PASS' : 'FAIL', brlmChildOffenders.slice(0, MAX_OFFENDERS).join('; '));

  // T-403 M6: does the stored type still agree with the classifier? Fixing the
  // classifier only helped documents discovered afterwards; nothing compared the
  // corpus against it, so a Prospectus stored as RHP stayed invisible.
  // The classifier itself is TypeScript and this audit runs as plain Node on the
  // box, so the rules are mirrored here — same convention as HIGH_VALUE_FIELDS.
  // #1116: the mirror lives in scripts/lib/document-state-checks.mjs, unit-tested there.
  const REFINEMENTS = DOCUMENT_TYPE_REFINEMENTS;
  const classifyUrlOrTitle = classifyDocumentUrlOrTitle;
  const docRows = await q(`SELECT d.id, d.url, d.title, d.type::text AS type FROM documents d`);
  const mistyped = docRows
    .map((r) => checkDocumentTypeMatchesClassifier(r, classifyUrlOrTitle, REFINEMENTS))
    .filter(Boolean);
  for (const v of mistyped) notify('m_document_type_classifier', 'P2', v, 'Stored document type disagrees with the classifier', v);
  record('m_document_type_classifier', 'documents.type agrees with the classifier for every stored row',
    mistyped.length === 0 ? 'PASS' : 'FAIL', mistyped.slice(0, MAX_OFFENDERS).join('; '));
}

// ---- (g): newest-row age per offering_type ------------------------------------
async function checkG() {
  const rows = await q(
    `SELECT offering_type AS "offeringType", MAX(created_at) AS newest
       FROM ipos GROUP BY offering_type`
  );
  const offenders = [];
  for (const r of rows) {
    const ageDays = r.newest ? Math.floor((Date.now() - new Date(r.newest).getTime()) / 86400000) : null;
    const violation = checkFreshnessPerType(r.offeringType, ageDays);
    if (violation) { offenders.push(violation); notify('g_freshness_per_type', 'P2', r.offeringType, `${r.offeringType} calendar is stale`, violation); }
  }
  record('g_freshness_per_type', 'newest row age per offering_type within its freshness ceiling', offenders.length === 0 ? 'PASS' : 'FAIL',
    offenders.length ? offenders.join('; ') : 'all fresh');
}

// ---- (h): pm2 env TZ + log size -----------------------------------------------
async function checkH() {
  let list;
  try {
    list = JSON.parse(execFileSync('pm2', ['jlist'], { encoding: 'utf8', timeout: 10000 }));
  } catch (e) {
    record('h_pm2_env_tz', 'every pm2 process has TZ in its environment', 'UNVERIFIABLE', 'pm2 not reachable on this host (expected on a dev machine; runs for real on the box via cron)');
    record('h_pm2_log_size', 'every pm2 log file is under 100MB', 'UNVERIFIABLE', 'pm2 not reachable on this host');
    return;
  }
  const tzOffenders = [];
  const sizeOffenders = [];
  const skipped = [];
  for (const proc of list) {
    const name = proc.name;
    const env = proc.pm2_env?.env || {};
    if (pm2ProcessInTzScope(name)) {
      const v1 = checkPm2EnvHasTz(name, env);
      if (v1) { tzOffenders.push(v1); notify('h_pm2_env_tz', 'P1', name, `pm2 process "${name}" has no TZ`, v1); }
    } else {
      skipped.push(name);
    }
    for (const [label, p] of [['out', proc.pm2_env?.pm_out_log_path], ['err', proc.pm2_env?.pm_err_log_path]]) {
      if (!p || !existsSync(p)) continue;
      const size = statSync(p).size;
      const v2 = checkPm2LogSize(name, `${label}:${p}`, size);
      if (v2) { sizeOffenders.push(v2); notify('h_pm2_log_size', 'P2', `${name}-${label}`, `pm2 log oversized for "${name}"`, v2); }
    }
  }
  const skippedNote = skipped.length ? ` (skipped, out of scope: ${skipped.join(', ')})` : '';
  record('h_pm2_env_tz', 'every ipodhan-* / notifier pm2 process has TZ in its environment (owner decision 2026-09-29, #1115)',
    tzOffenders.length === 0 ? 'PASS' : 'FAIL', (tzOffenders.join('; ') || 'all set') + skippedNote);
  record('h_pm2_log_size', 'every pm2 log file is under 100MB', sizeOffenders.length === 0 ? 'PASS' : 'FAIL', sizeOffenders.join('; ') || 'all under ceiling');
}

// ---- (h2): #663 — the scraper's crontab wake, and evidence it fired -----------
//
// Same "runs for real on the box, UNVERIFIABLE elsewhere" convention as
// checkH's pm2 checks: `crontab -l` and the slot's local wake log both exist
// only on the deploying host, never on a dev machine or in CI. This audit
// script runs unattended on the box via cron (h_pm2_env_tz's own comment:
// "runs for real on the box via cron"), so THAT run is the first real proof —
// this dev-machine run below can only demonstrate UNVERIFIABLE gracefully.
const SCRAPER_WAKE_SLOTS = ['prod', 'staging'];
const SCRAPER_WAKE_LOG_PATH_BY_SLOT = {
  prod: '/var/log/ipodhan-scraper-wake-prod.log',
  staging: '/var/log/ipodhan-scraper-wake-staging.log',
};
const SCRAPER_WAKE_FRESHNESS_CEILING_MINUTES = SCRAPER_WAKE_CADENCE_MINUTES + SCRAPER_WAKE_FRESHNESS_SLACK_MINUTES;

// Six checks read each slot's log; one pass over a file this size is enough per run.
const wakeLogCache = new Map();
function wakeLogSignalLines(logPath) {
  if (!wakeLogCache.has(logPath)) wakeLogCache.set(logPath, readWakeLogSignalLines(logPath));
  return wakeLogCache.get(logPath);
}

function scraperWakeFreshnessViolation(slot) {
  const logPath = SCRAPER_WAKE_LOG_PATH_BY_SLOT[slot];
  try {
    if (!existsSync(logPath)) return `slot ${slot}: log file not present at ${logPath}`;
    return checkScraperWakeFreshness(slot, newestWakeTimestamp(wakeLogSignalLines(logPath)), new Date().toISOString());
  } catch (e) {
    return `slot ${slot}: could not read the wake log: ${e.message}`;
  }
}

// #707: after a SIGKILL, OOM or reboot the scraper cycle lock (TTL 2h05m)
// makes every wake print "wake-skipped" until the lock clears — up to 2h05m
// with nothing raising an alert. Same "runs for real on the box, UNVERIFIABLE
// elsewhere" convention as scraperWakeFreshnessViolation above: it reads the
// SAME log file the same way, just judging the tail instead of the newest
// line's age, so a stale lock (or a hung run, or any other cause holding it)
// is caught even while the freshness check still sees a "recent enough" line.
// #707/#648: an absent log FILE means the predicate never ran — it is
// UNVERIFIABLE, not a clean read and not an offense. checkScraperWakeSkippedRun
// and checkProvenanceMarkerWriteFailed already return null (no violation) for
// empty/unreadable text by design ("an unreadable/empty log returns null,
// never a false FAIL — freshness already covers 'no wake at all'"); this
// wrapper used to short-circuit past that contract by returning the
// "not present" string as if it WERE a violation, which folded straight into
// FAIL below. It now returns { violation, unverifiable } so the caller can
// tell "verified clean" apart from "never verified" (aggregateWakeLogSlotResults).
// m_scraper_wake_freshness is deliberately NOT changed this way: its own
// predicate treats "no wake at all" as the FAIL it exists to catch, so an
// absent log there is correctly reported as freshness's real signal.
function scraperWakeLogSlotResult(slot, checkFn) {
  const logPath = SCRAPER_WAKE_LOG_PATH_BY_SLOT[slot];
  if (!existsSync(logPath)) {
    return { violation: null, unverifiable: true, detail: `slot ${slot}: log file not present at ${logPath}` };
  }
  try {
    const violation = checkFn(wakeLogSignalLines(logPath));
    return { violation, unverifiable: false, detail: null };
  } catch (e) {
    return { violation: null, unverifiable: true, detail: `slot ${slot}: could not read the wake log: ${e.message}` };
  }
}

function scraperWakeSkippedRunResult(slot) {
  return scraperWakeLogSlotResult(slot, (raw) => checkScraperWakeSkippedRun(slot, raw));
}

// #648: same log file, same "runs for real on the box, UNVERIFIABLE
// elsewhere" convention — cron redirects the scraper's own stdout (pino JSON)
// into this file alongside the scraper-wake.sh `log()` lines the checks above
// read (scripts/deploy-linux.sh install_scraper_cron: `>> $SCRAPER_WAKE_LOG
// 2>&1`). See scripts/lib/scraper-wake-detection.mjs's
// checkProvenanceMarkerWriteFailed for the class this closes.
function scraperMarkerWriteFailedResult(slot) {
  const now = new Date().toISOString();
  return scraperWakeLogSlotResult(slot, (raw) => checkProvenanceMarkerWriteFailed(slot, raw, now));
}

// #663: two invariants over BOTH slots, one record() id each (same
// "population, offenders" shape as m_brlm_count/checkH) — reported by slot
// per signal-ownership.md R1, never as a bare pass/fail. `crontab -l` and the
// local wake log both exist only on the deploying host, so this check runs
// for real on the box via cron (checkH's pm2 pattern) and is UNVERIFIABLE on
// a dev machine or in CI; that box's own next scheduled run is the first real
// proof of a VPS-only runtime input.
async function checkScraperWake() {
  let crontabText;
  try {
    crontabText = execFileSync('crontab', ['-l'], { encoding: 'utf8', timeout: 10000 });
  } catch (e) {
    const detail = 'crontab not reachable on this host (expected on a dev machine/CI; runs for real on the box via cron)';
    record('m_scraper_wake_crontab', `crontab -l carries exactly one "# ipodhan-scraper-wake:<slot>" line per slot, naming the current symlink and that slot's cadence`, 'UNVERIFIABLE', detail);
    record('m_scraper_wake_freshness', `newest wake log line per slot is within ${SCRAPER_WAKE_FRESHNESS_CEILING_MINUTES} minutes`, 'UNVERIFIABLE', detail);
    record('m_scraper_wake_skipped_run', `newest ${SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD} wake log lines per slot are not all wake-skipped`, 'UNVERIFIABLE', detail);
    record('m_provenance_marker_write_failed', `no provenance-marker-write-failed event in the last ${PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS}h per slot`, 'UNVERIFIABLE', detail);
    record('m_price_job_zero_priced_streak', `the newest ${PRICE_JOB_ZERO_PRICED_STREAK_THRESHOLD} post-listing price run-complete lines per slot are not all candidates>0 with priced=0`, 'UNVERIFIABLE', detail);
    record('issuer_page_vs_document_mismatch', `no issuer_page_vs_document_mismatch event in the last ${PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS}h per slot`, 'UNVERIFIABLE', detail);
    return;
  }

  const cronOffenders = SCRAPER_WAKE_SLOTS
    .map((slot) => checkScraperWakeCrontabLine(slot, crontabText))
    .filter(Boolean);
  for (const v of cronOffenders) notify('m_scraper_wake_crontab', 'P1', v, 'no live crontab wake for a scraper slot', v);
  record('m_scraper_wake_crontab', `crontab -l carries exactly one "# ipodhan-scraper-wake:<slot>" line per slot, naming the current symlink and that slot's cadence (${SCRAPER_WAKE_SLOTS.length} slot(s) checked)`,
    cronOffenders.length === 0 ? 'PASS' : 'FAIL', cronOffenders.join('; ') || 'present for every slot');

  const freshOffenders = SCRAPER_WAKE_SLOTS
    .map((slot) => scraperWakeFreshnessViolation(slot))
    .filter(Boolean);
  for (const v of freshOffenders) notify('m_scraper_wake_freshness', 'P1', v, 'a scraper slot has not been woken recently', v);
  record('m_scraper_wake_freshness', `newest wake log line per slot is within ${SCRAPER_WAKE_FRESHNESS_CEILING_MINUTES} minutes (${SCRAPER_WAKE_SLOTS.length} slot(s) checked)`,
    freshOffenders.length === 0 ? 'PASS' : 'FAIL', freshOffenders.join('; ') || 'fresh for every slot');

  // #707: absent log file -> unverifiable, never a false FAIL (see
  // scraperWakeLogSlotResult / aggregateWakeLogSlotResults above).
  const skippedRunResults = SCRAPER_WAKE_SLOTS.map((slot) => ({ slot, ...scraperWakeSkippedRunResult(slot) }));
  for (const r of skippedRunResults) if (r.violation) notify('m_scraper_wake_skipped_run', 'P1', r.violation, 'a scraper slot has printed a run of consecutive wake-skipped lines', r.violation);
  {
    const agg = aggregateWakeLogSlotResults(skippedRunResults);
    const unverifiableDetails = skippedRunResults.filter((r) => r.unverifiable).map((r) => r.detail);
    const detail = agg.offenders.join('; ') || unverifiableDetails.join('; ') || 'no stuck-lock run on any slot';
    record('m_scraper_wake_skipped_run', `newest ${SCRAPER_WAKE_SKIPPED_RUN_THRESHOLD} wake log lines per slot are not all wake-skipped (${SCRAPER_WAKE_SLOTS.length} slot(s) checked)`,
      agg.status, detail);
  }

  // #648: F-101/#615 made a failed provenance-marker write catchable-and-silent
  // (child-row-unresolved-noter.ts logs it as event `provenance-marker-write-failed`
  // but nothing read that log until now — signal-ownership.md R3, "every nightly
  // signal has a consumer that diffs"). Same absent-log-is-unverifiable fix as #707.
  const markerWriteResults = SCRAPER_WAKE_SLOTS.map((slot) => ({ slot, ...scraperMarkerWriteFailedResult(slot) }));
  for (const r of markerWriteResults) if (r.violation) notify('m_provenance_marker_write_failed', 'P2', r.violation, 'a scraper slot logged a failed provenance-marker write', r.violation);
  {
    const agg = aggregateWakeLogSlotResults(markerWriteResults);
    const unverifiableDetails = markerWriteResults.filter((r) => r.unverifiable).map((r) => r.detail);
    const detail = agg.offenders.join('; ') || unverifiableDetails.join('; ') || 'no failed marker writes on any slot';
    record('m_provenance_marker_write_failed', `no provenance-marker-write-failed event in the last ${PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS}h per slot (${SCRAPER_WAKE_SLOTS.length} slot(s) checked)`,
      agg.status, detail);
  }

  // F-252: a document replaced a differing Chittorgarh-page issuer value (filing-persister dropIssuerOutranked).
  const issuerMismatchResults = SCRAPER_WAKE_SLOTS.map((slot) => ({ slot, ...scraperWakeLogSlotResult(slot, (raw) => checkIssuerPageVsDocumentMismatch(slot, raw, new Date().toISOString())) }));
  for (const r of issuerMismatchResults) if (r.violation) notify('issuer_page_vs_document_mismatch', 'P2', r.violation, 'a document replaced a differing Chittorgarh-page issuer value', r.violation);
  {
    const agg = aggregateWakeLogSlotResults(issuerMismatchResults);
    const unverifiableDetails = issuerMismatchResults.filter((r) => r.unverifiable).map((r) => r.detail);
    record('issuer_page_vs_document_mismatch', `no issuer_page_vs_document_mismatch event in the last ${PROVENANCE_MARKER_WRITE_FAILED_WINDOW_HOURS}h per slot (${SCRAPER_WAKE_SLOTS.length} slot(s) checked)`,
      agg.status, agg.offenders.join('; ') || unverifiableDetails.join('; ') || 'no page-vs-document mismatch on any slot');
  }

  // #1310 (listed-rotation-stall, 2nd write path): same per-slot log, read for the price job's
  // OWN pino "run complete" lines this time — a starved rotation (candidates>0, priced=0 for
  // PRICE_JOB_ZERO_PRICED_STREAK_THRESHOLD consecutive runs) is exactly the shape staging showed
  // before the write-time fix. Same absent-log-is-unverifiable, never-a-false-FAIL contract.
  const priceZeroPricedResults = SCRAPER_WAKE_SLOTS.map((slot) => ({ slot, ...scraperWakeLogSlotResult(slot, checkPriceJobZeroPricedStreak) }));
  for (const r of priceZeroPricedResults) if (r.violation) notify('m_price_job_zero_priced_streak', 'P1', r.violation, 'the post-listing price job has walked candidates with zero priced across consecutive runs', r.violation);
  {
    const agg = aggregateWakeLogSlotResults(priceZeroPricedResults);
    const unverifiableDetails = priceZeroPricedResults.filter((r) => r.unverifiable).map((r) => r.detail);
    const detail = agg.offenders.join('; ') || unverifiableDetails.join('; ') || 'no zero-priced streak on any slot';
    record('m_price_job_zero_priced_streak', `the newest ${PRICE_JOB_ZERO_PRICED_STREAK_THRESHOLD} post-listing price run-complete lines per slot are not all candidates>0 with priced=0 (${SCRAPER_WAKE_SLOTS.length} slot(s) checked)`,
      agg.status, detail);
  }
}

// ---- (i): wire-or-retire — scheduler tree reachable from the prod entrypoint --
function checkI() {
  // Enumerate the scheduler-tree entrypoints DEFINED in the repo (not a hand
  // list — every .ts file directly under scraper/src/scheduler/ that exports
  // a class/service, i.e. is a candidate "definition" someone could wire up).
  const schedulerDir = join(REPO_ROOT, 'scraper', 'src', 'scheduler');
  const defined = readdirSync(schedulerDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => `scraper/src/scheduler/${f}`);

  // A definition is REFERENCED if it is `import`-ed (a real code dependency,
  // not merely mentioned in a comment) by one of the three places that could
  // put it on the prod execution path: the scraper's own entrypoint, the pm2
  // ecosystem config, or the deploy script's pm2 start commands.
  const referencedSources = [
    join(REPO_ROOT, 'scraper', 'src', 'index.ts'),
    join(REPO_ROOT, 'ecosystem.config.js'),
    join(REPO_ROOT, 'scripts', 'deploy-linux.sh'),
  ].filter(existsSync).map((f) => readFileSync(f, 'utf8'));

  const referenced = [];
  for (const name of defined) {
    const base = name.replace('scraper/src/scheduler/', '').replace(/\.ts$/, '');
    const importRe = new RegExp(`import[^;]*from\\s+['"][^'"]*scheduler/${base}['"]`);
    const isReferenced = referencedSources.some((src) => importRe.test(src));
    if (isReferenced) referenced.push(name);
  }
  const unreferenced = findUnreferencedDefinitions(defined, referenced);
  for (const u of unreferenced) notify('i_wire_or_retire', 'P2', u, `Scheduler definition never wired to prod`, `${u} is defined but not \`import\`-ed by scraper/src/index.ts, ecosystem.config.js, or scripts/deploy-linux.sh — it is dead code in production (P2-8 class)`);
  record('i_wire_or_retire', `every scraper/src/scheduler/*.ts definition is imported by the prod entrypoint (${defined.length} enumerated)`,
    unreferenced.length === 0 ? 'PASS' : 'FAIL', unreferenced.length ? unreferenced.join(', ') + ' — never imported by prod' : 'all referenced');
}

// ---- (k): T-340 post-scrape step ledger -- every wired step must leave a row --
// The RUNTIME twin of (i) above. (i) proves a step is WIRED; (k) proves it
// actually RAN and worked. A cycle can exit 0 with statusUpdate skipped every
// time (ADMIN_API_TOKEN unset) or failing every time inside its non-fatal
// catch -- (i) sees nothing wrong, the exit code is 0, and statuses go stale
// with no alert. That is this check's entire reason to exist.
async function checkK() {
  const silenceName = `every post-scrape step in STEP_NAMES has >=1 ok row in ${STEP_LEDGER_WINDOW_HOURS}h`;
  const streakName = 'no post-scrape step has failed in 3+ consecutive cycles';

  // The expected-step list is DERIVED from the prod entrypoint, never typed
  // here -- a hand-typed copy is the i_wire_or_retire class itself.
  let stepNames;
  try {
    stepNames = parseStepNames(readFileSync(join(REPO_ROOT, 'scraper', 'src', 'index.ts'), 'utf8'));
  } catch (e) {
    record('k_step_ledger_silence', silenceName, 'UNVERIFIABLE', `cannot derive STEP_NAMES: ${e.message}`);
    record('k_step_consecutive_failures', streakName, 'UNVERIFIABLE', `cannot derive STEP_NAMES: ${e.message}`);
    return;
  }

  if (!(await tableExists('scraper_steps'))) {
    const detail = 'scraper_steps table not present (T-340 migration 0033 not applied on this DB) -- the audit is BLIND to step health, not green';
    record('k_step_ledger_silence', silenceName, 'UNVERIFIABLE', detail);
    record('k_step_consecutive_failures', streakName, 'UNVERIFIABLE', detail);
    return;
  }

  const rows = await q(
    `SELECT step, status, created_at
       FROM scraper_steps
      WHERE created_at > now() - interval '${STEP_LEDGER_WINDOW_HOURS} hours'
        AND step NOT LIKE 'job:%'
      ORDER BY created_at DESC`
  );

  // Zero rows at all is NOT 12 FAILs -- on the first night after deploy the
  // writer may not have run yet, and 12 spurious P1 pages would get the channel
  // muted (the noise lesson this file already learned). It is UNVERIFIABLE:
  // blind, still non-zero exit, still paged. A genuinely dead scraper is caught
  // by (g) freshness, which does not depend on this table.
  if (rows.length === 0) {
    const detail = `scraper_steps has zero rows in the last ${STEP_LEDGER_WINDOW_HOURS}h -- the ledger writer has not run (or the scraper is dead; (g) freshness is the independent signal for that)`;
    record('k_step_ledger_silence', silenceName, 'UNVERIFIABLE', detail);
    record('k_step_consecutive_failures', streakName, 'UNVERIFIABLE', detail);
    return;
  }

  const okCounts = new Map();
  const statusesByStep = new Map(); // newest-first, insertion order from the query
  for (const r of rows) {
    if (r.status === 'ok') okCounts.set(r.step, (okCounts.get(r.step) || 0) + 1);
    if (!statusesByStep.has(r.step)) statusesByStep.set(r.step, []);
    statusesByStep.get(r.step).push(r.status);
  }

  const silent = [];
  const streaks = [];
  for (const step of stepNames) {
    const silence = checkStepSilence(step, okCounts.get(step) || 0);
    if (silence) {
      silent.push(step);
      notify('k_step_ledger_silence', 'P1', step, 'Post-scrape step is silently dead', silence);
    }
    const streak = checkStepConsecutiveFailures(step, statusesByStep.get(step) || []);
    if (streak) {
      streaks.push(step);
      notify('k_step_consecutive_failures', 'P1', step, 'Post-scrape step failing every cycle', streak);
    }
  }

  record('k_step_ledger_silence', `${silenceName} (${stepNames.length} derived)`,
    silent.length === 0 ? 'PASS' : 'FAIL',
    silent.length ? `no ok row in ${STEP_LEDGER_WINDOW_HOURS}h: ${silent.join(', ')}` : 'all steps produced ok rows');
  record('k_step_consecutive_failures', streakName,
    streaks.length === 0 ? 'PASS' : 'FAIL',
    streaks.length ? `failing streak >=3: ${streaks.join(', ')}` : 'no failing streaks');
}

// ---- (m_cycle_overrun): cadence D-13 / cycle-overrun RCA -------------------
// Reads the SAME scraper_steps rows as (k) above -- one row per wake for
// step='primarySourceDiscovery' (the document cycle) -- and fails when a
// cycle ran longer than 25 minutes or two wakes' windows overlapped (see
// `checkCycleOverrun` in lib/document-state-checks.mjs for the arithmetic).
async function checkCycleOverrunAudit() {
  const name = 'no document cycle ran > 25min or overlapped another wake in 24h';

  if (!(await tableExists('scraper_steps'))) {
    record('m_cycle_overrun', name, 'UNVERIFIABLE', 'scraper_steps table not present (T-340 migration 0033 not applied)');
    return;
  }

  const rows = await q(
    `SELECT cycle_id AS "cycleId", created_at AS "createdAt", duration_ms AS "durationMs"
       FROM scraper_steps
      WHERE step = 'primarySourceDiscovery'
        AND created_at > now() - interval '${STEP_LEDGER_WINDOW_HOURS} hours'
      ORDER BY created_at ASC`
  );

  if (rows.length === 0) {
    record('m_cycle_overrun', name, 'UNVERIFIABLE', `no primarySourceDiscovery rows in the last ${STEP_LEDGER_WINDOW_HOURS}h`);
    return;
  }

  const violation = checkCycleOverrun(rows);
  if (violation) notify('m_cycle_overrun', 'P1', 'primarySourceDiscovery', 'Document cycle ran long or overlapped another wake', violation);
  record('m_cycle_overrun', name, violation === null ? 'PASS' : 'FAIL', violation ?? `${rows.length} cycle(s) checked, all within budget`);
}

// ---- (l): T-340 daily NSE status cross-check ---------------------------------
// Our OPEN/UPCOMING set has never been checked against anything outside our own
// pipeline. NSE's current-issue + upcoming feeds are the primary oracle for
// "is this issue actually open right now". Same header/cookie handshake as
// scraper/src/scrapers/nse-api-client.ts (NSE rejects a cold API call).
//
// NSE down => UNVERIFIABLE, never PASS. A check that silently goes green when
// its oracle is unreachable is the T-321 silent-pass class, and it is exactly
// what this audit exists to prevent.
const NSE_BASE = 'https://www.nseindia.com';
const NSE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

async function nseCookieJar() {
  const jar = new Map();
  const collect = (res) => {
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';');
      const [name] = pair.split('=');
      if (name) jar.set(name, pair);
    }
  };
  for (const url of [NSE_BASE, `${NSE_BASE}/market-data/all-upcoming-issues-ipo`]) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20000);
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': NSE_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: NSE_BASE,
        ...(jar.size ? { Cookie: [...jar.values()].join('; ') } : {}),
      },
    }).finally(() => clearTimeout(t));
    collect(res);
  }
  if (jar.size === 0) throw new Error('NSE returned no cookies — bot wall or outage');
  return [...jar.values()].join('; ');
}

async function nseJson(path, cookie) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  const res = await fetch(`${NSE_BASE}${path}`, {
    signal: ctrl.signal,
    headers: {
      'User-Agent': NSE_UA,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      Referer: `${NSE_BASE}/market-data/all-upcoming-issues-ipo`,
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin',
      Cookie: cookie,
    },
  }).finally(() => clearTimeout(t));
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

// NSE's feeds have moved field names before; accept the known aliases and
// require SOMETHING usable rather than silently mapping every row to nulls
// (an all-null feed would make every key miss and manufacture false FAILs).
function normalizeNseFeed(payload) {
  const rows = Array.isArray(payload) ? payload : (payload?.data || []);
  return rows.map((r) => ({
    symbol: r.symbol || r.Symbol || r.symbolName || null,
    companyName: r.companyName || r.company || r.issuerName || r.name || null,
  })).filter((r) => r.symbol || r.companyName);
}

async function checkL() {
  const name = 'our OPEN/UPCOMING set agrees with NSE current-issue + upcoming feeds';
  let cookie, current, upcoming;
  try {
    cookie = await nseCookieJar();
    current = normalizeNseFeed(await nseJson('/api/ipo-current-issue', cookie));
    upcoming = normalizeNseFeed(await nseJson('/api/all-upcoming-issues?category=ipo', cookie));
  } catch (e) {
    record('l_nse_status_crosscheck', name, 'UNVERIFIABLE',
      `NSE oracle unreachable (${e.message}) — the check is BLIND tonight, not green (T-321 class)`);
    return;
  }

  // Both feeds empty is indistinguishable from "no IPO is open today", which is
  // a normal state — but it is ALSO what a silently-broken feed looks like, so
  // do not manufacture FAILs from it. Report blind, page, move on.
  if (current.length === 0 && upcoming.length === 0) {
    record('l_nse_status_crosscheck', name, 'UNVERIFIABLE',
      'both NSE feeds returned zero usable rows — indistinguishable from a broken feed, so not treated as "nothing is open"');
    return;
  }

  const ourRows = await q(
    `SELECT company_name AS "companyName", symbol, status, segment,
            listing_exchanges AS "listingExchanges"
       FROM ipos
      WHERE hidden_at IS NULL AND status IN ('OPEN', 'UPCOMING')`
  );

  const mismatches = crossCheckNseStatuses({ ourRows, nseCurrent: current, nseUpcoming: upcoming });
  for (const m of mismatches) {
    notify('l_nse_status_crosscheck', 'P1', m.key, 'Our IPO status disagrees with NSE', m.message);
  }
  record('l_nse_status_crosscheck',
    `${name} (${current.length} current, ${upcoming.length} upcoming from NSE; ${ourRows.length} live rows of ours)`,
    mismatches.length === 0 ? 'PASS' : 'FAIL',
    mismatches.length
      ? mismatches.slice(0, MAX_OFFENDERS).map((m) => m.message).join(' | ')
      : 'every in-scope MAINBOARD/NSE row agrees with NSE');
}

// ---- #717 / OD-76: the closed-IPO job recorded DONE without a walk ----------
// §6.1 (OD-76): an IPO whose plan could not be generated, or whose walk asked
// nothing, is never DONE unless every plan row is settled (OD-73); OD-79 widens it to a walked
// IPO too: DONE with ANY unsettled plan row is flagged. "Walked" = at
// least one ipo_field_plan row with last_attempt_at set. The table arrives with migration 0050; a slot without
// it is UNVERIFIABLE. Reported by IPO name.
async function checkClosedIpoDoneWithoutWalk() {
  const name = 'no closed-IPO ledger row is DONE while its IPO has no plan or an unsettled plan row (OD-76, OD-79, #717)';
  const [{ present }] = await q(`SELECT to_regclass('public.closed_ipo_resourcing') IS NOT NULL AS present`);
  if (!present) {
    record('closed_ipo_done_without_walk', name, 'UNVERIFIABLE', 'closed_ipo_resourcing does not exist on this slot (migration 0050 not applied)');
    return;
  }
  const rows = await q(
    `SELECT r.ipo_id AS "ipoId", i.company_name AS "companyName", r.outcome::text AS outcome,
            (SELECT count(*)::int FROM ipo_field_plan p WHERE p.ipo_id = r.ipo_id) AS "planRows",
            (SELECT count(*)::int FROM ipo_field_plan p
              WHERE p.ipo_id = r.ipo_id AND p.last_attempt_at IS NOT NULL) AS "walkedRows",
            (SELECT count(*)::int FROM ipo_field_plan p
              WHERE p.ipo_id = r.ipo_id AND p.state::text NOT IN ('SUPPLIED', 'NOT_PRINTED', 'EXHAUSTED')) AS "unsettledRows"
       FROM closed_ipo_resourcing r JOIN ipos i ON i.id = r.ipo_id AND i.hidden_at IS NULL
      WHERE r.outcome = 'DONE'`
  );
  const bad = findClosedIpoDoneWithoutWalk(rows);
  for (const r of bad) {
    notify('closed_ipo_done_without_walk', 'P2', r.ipoId, 'closed-IPO job recorded DONE without walking the IPO',
      `${r.companyName}: DONE with ${r.planRows} plan row(s), ${r.unsettledRows} unsettled, ${r.walkedRows} ever asked`);
  }
  record('closed_ipo_done_without_walk', name, bad.length === 0 ? 'PASS' : 'FAIL',
    bad.length
      ? bad.slice(0, MAX_OFFENDERS).map((r) => `${r.companyName} (plan=${r.planRows} unsettled=${r.unsettledRows} walked=${r.walkedRows})`).join('; ')
      : `0 of ${rows.length} DONE row(s)`);
}

// ---- (i): identity — one IPO stored twice, or two offerings folded into ------
// one company. Step 1 of #903 (S1/S2/S3/S4/S7); implements
// docs/design/data-sourcing-pull-model.md §2.3.3.1's standing sweep (F-103)
// and §2.3.3.2's OD-34 name-bound reporting. Detection only — no
// matching/write-path change.
// ---- (s): OD-73 settled fields (#908) -------------------------------------------------
// docs/design/data-sourcing-pull-model.md §3.2 (OD-73, OD-65, OD-75): a settled `ipos` field is
// never re-stamped by an identical value and never rewritten by a source the WRITER would not let
// win. The rank is the writer's own (scraper/config/writer-source-ranking.json, generated from
// getSourcePriority/allowsSameSourceRefresh, under this slot's ENABLE_POLICY_WRITER) — never a
// second hand-kept order. Names every offending IPO and field.
const SETTLED_WINDOW_HOURS = 24;
async function checkSettledFieldRewrites() {
  const snapshot = JSON.parse(
    readFileSync(new URL('../scraper/config/writer-source-ranking.json', import.meta.url), 'utf8')
  );
  const policyWriterOn = policyWriterOnFromEnv(process.env);
  const name = `no settled ipos field (${snapshot.fields.join('/')}) re-stamped with an identical value or rewritten by a source the writer ranks equal/lower in ${SETTLED_WINDOW_HOURS}h (§3.2 OD-73/OD-75)`;
  let rows;
  try {
    rows = await q(
      `SELECT i.slug, i.segment::text AS segment, i.listing_exchanges AS "listingExchanges",
              fs.field_name AS "fieldName", fs.source::text AS source,
              fs.previous_source::text AS "previousSource", fs.previous_value AS "previousValue",
              fs.updated_at::text AS "updatedAt",
              ${DOCUMENT_REWRITE_COLUMNS_SQL},
              ${settledCurrentValueSql()} AS "currentValue"
         FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id AND i.hidden_at IS NULL
        WHERE fs.table_name = 'ipos' AND fs.row_key = ''
          AND fs.field_name = ANY($1)
          AND fs.updated_at > (now() AT TIME ZONE 'UTC') - make_interval(hours => $2)`,
      [snapshot.fields, SETTLED_WINDOW_HOURS]
    );
  } catch (e) {
    // #1113: field_sources.row_key ships in FIELD_SOURCES_ROW_KEY_MIGRATION — on a DB that
    // lags main (prod, measured 2026-09-25) this threw 'column fs.row_key does not exist'
    // uncaught, taking down every check after it before runCheck() isolated each call (#1055).
    // Same not-applicable-when-not-applied handling as checkC_issueSizeSourceCapability.
    if (e.code === '42703' || e.code === '42P01') {
      const applied = await isMigrationApplied(FIELD_SOURCES_ROW_KEY_MIGRATION);
      if (applied === false) {
        record('s_settled_field_rewritten', name, 'PASS',
          `not applicable — migration ${FIELD_SOURCES_ROW_KEY_MIGRATION} (field_sources.row_key) not applied on this database`);
        return;
      }
      record('s_settled_field_rewritten', name, 'UNVERIFIABLE',
        `field_sources.row_key read failed (migration applied=${applied}): ${e.message}`);
      return;
    }
    record('s_settled_field_rewritten', name, 'UNVERIFIABLE', `field_sources read failed: ${e.message}`);
    return;
  }
  const findings = findSettledFieldRewrites(rows, snapshot, policyWriterOn);
  const byIpo = new Map();
  for (const f of findings) {
    if (!byIpo.has(f.slug)) byIpo.set(f.slug, []);
    byIpo.get(f.slug).push(f);
  }
  for (const [slug, fs] of byIpo) {
    notify('s_settled_field_rewritten', 'P2', slug, 'settled field re-stamped or rewritten (OD-73)',
      fs.map((f) => `${f.fieldName} ${f.kind} ${f.previousSource}->${f.source} (${f.previousValue} -> ${f.currentValue})`).join('; '));
  }
  const flagNote = `writer ranking with ENABLE_POLICY_WRITER=${policyWriterOn ? 'on' : 'off'}`;
  record('s_settled_field_rewritten', name,
    findings.length === 0 ? 'PASS' : 'FAIL',
    (findings.length
      ? `${byIpo.size} IPO(s): ` + [...byIpo.entries()].slice(0, MAX_OFFENDERS)
        .map(([slug, fs]) => `${slug} [${fs.map((f) => `${f.fieldName}:${f.kind}`).join(',')}]`).join('; ')
      : `0 of ${rows.length} settled-field provenance write(s) in ${SETTLED_WINDOW_HOURS}h break OD-73`) + ` (${flagNote})`);
}

async function checkIdentity() {
  const identityRows = await q(
    `SELECT id, slug, company_name AS "companyName", cin, isin, symbol,
            bse_scrip_code AS "bseScripCode", offering_type AS "offeringType",
            status, open_date::text AS "openDate",
            (SELECT count(*)::int FROM documents d WHERE d.ipo_id = ipos.id) AS "documentCount"
       FROM ipos WHERE hidden_at IS NULL`
  );

  // i_same_ipo_two_rows (F-103 standing sweep + S1/S2/S7)
  const dupGroups = findSameIpoTwoRows(identityRows);
  for (const g of dupGroups) {
    const names = g.rows.map((r) => `${r.slug} ("${r.companyName}")`).join(' + ');
    notify('i_same_ipo_two_rows', 'P1', g.key, `IPO rows share ${g.keyType}`, `grouped by ${g.keyType}: ${names}`);
  }
  record('i_same_ipo_two_rows',
    'no IPO row shares an identifier (CIN/ISIN/symbol/BSE code), suffix-stripped slug, or name+open-date with another (§2.3.3.1 standing sweep)',
    dupGroups.length === 0 ? 'PASS' : 'FAIL',
    dupGroups.length
      ? dupGroups.slice(0, MAX_OFFENDERS).map((g) => `[${g.keyType}] ${g.rows.map((r) => r.slug).join('+')}`).join('; ')
      : `0 groups across ${identityRows.length} IPO row(s)`);

  // i_ipo_title_in_name (S3)
  const titleOffenders = identityRows.filter((r) => r.offeringType === 'IPO').map((r) => checkIpoTitleInName(r)).filter(Boolean);
  for (const r of identityRows) {
    const v = checkIpoTitleInName(r);
    if (v) notify('i_ipo_title_in_name', 'P2', r.id, 'Page title/status text stored in company_name or slug', v);
  }
  record('i_ipo_title_in_name', 'no IPO row carries page-title or page-status text in company_name/slug',
    titleOffenders.length === 0 ? 'PASS' : 'FAIL',
    titleOffenders.length ? titleOffenders.slice(0, MAX_OFFENDERS).join('; ') : `0 offenders across ${identityRows.length} IPO row(s)`);

  // i_company_two_live_rows (S4) — any offering_type, UPCOMING/OPEN/CLOSED
  const liveGroups = findCompanyTwoLiveRows(identityRows);
  for (const g of liveGroups) {
    const names = g.rows.map((r) => `${r.slug} [${r.offeringType}/${r.status}]`).join(' + ');
    notify('i_company_two_live_rows', 'P2', g.key, 'Same company has two live rows', names);
  }
  record('i_company_two_live_rows', 'no normalised company holds two or more live (UPCOMING/OPEN/CLOSED) rows — listed for review, never auto-merged',
    liveGroups.length === 0 ? 'PASS' : 'FAIL',
    liveGroups.length
      ? liveGroups.slice(0, MAX_OFFENDERS).map((g) => g.rows.map((r) => r.slug).join('+')).join('; ')
      : `0 groups across ${identityRows.length} row(s)`);

  // i_name_bound_live (OD-34): live IPO rows bound on nothing stronger than
  // the name — reported by name, per OD-34's own text, never as a count.
  const nameBound = findNameBoundLiveRows(identityRows);
  for (const r of nameBound) {
    notify('i_name_bound_live', r.urgent ? 'P2' : 'P3', r.urgent ? `${r.id}#urgent` : r.id,
      r.urgent ? 'Live IPO row opens within 3 days with no identifier and no document' : 'Live IPO row is name-bound (no CIN/symbol/ISIN)',
      `${r.slug} ("${r.companyName}") [${r.status}] opens ${r.openDate ?? 'unknown'}, documents ${r.documentCount ?? 'unread'}${r.urgent ? ' - find why no document was discovered' : ''}`);
  }
  record('i_name_bound_live', 'every live (UPCOMING/OPEN) IPO row with no CIN/symbol/ISIN is reported by name (OD-34 name-bound flag)',
    nameBound.length === 0 ? 'PASS' : 'FAIL',
    nameBound.length ? nameBound.map((r) => (r.urgent ? `${r.slug} (URGENT: no document, opens ${r.openDate})` : r.slug)).join(', ') : `0 name-bound live rows`);

  // i_identity_held (OD-68, PR #910 MAJOR-2): a record held for review is not
  // written anywhere else a human reads, so this is its consumer.
  const heldRows = await q(
    `SELECT action_type AS "actionType", new_value AS slug,
            details->'incoming'->>'companyName' AS "companyName",
            details->>'reason' AS reason,
            details->>'origin' AS origin,
            old_value AS candidates, "timestamp"::text AS at
       FROM audit_logs
      WHERE action_type IN ('IDENTITY_HELD_FOR_REVIEW', 'IDENTITY_HOLD_OVERRIDDEN')
        AND "timestamp" > now() - interval '30 days'`
  );
  // origin is read here and excluded inside findUndecidedIdentityHolds (#1299), so one tested function owns the exclusion
  const toIso = (r) => ({ ...r, at: `${String(r.at).replace(' ', 'T').slice(0, 19)}Z` });
  const { tracked, unreadable, missing } = await readIdentityTables({ q, tableExists });
  const open = tracked.filter((h) => h.state === 'OPEN').map((h) => ({ ...h, companyName: h.companyName || h.slug }));
  const known = new Set(tracked.map((h) => h.slug));
  // A hold the holds job has not copied yet (or cannot, if it is broken) is still listed, from the last 30 days.
  const uncopied = findUndecidedIdentityHolds(
    heldRows.filter((r) => r.actionType === 'IDENTITY_HELD_FOR_REVIEW').map(toIso),
    heldRows.filter((r) => r.actionType === 'IDENTITY_HOLD_OVERRIDDEN').map(toIso),
    new Date(), 30,
  ).filter((h) => !known.has(h.slug));
  const undecided = [...open, ...uncopied];
  for (const h of undecided) {
    notify('i_identity_held', 'P2', h.slug, 'Incoming IPO record held for review (OD-68)', `"${h.companyName}" [${h.slug}] vs ${h.candidates} - ${h.reason || 'a same-name live row has a differing known open date or price band'}; decide: fix the row, or create via /admin (override)`);
  }
  record('i_identity_held', 'no held identity claim is open without a human decision (OD-68, OD-256)',
    undecided.length === 0 ? 'PASS' : 'FAIL',
    undecided.length
      ? undecided.slice(0, MAX_OFFENDERS).map((h) => `"${h.companyName}" [${h.slug}] vs ${h.candidates}${h.age == null ? '' : ` (${h.age}d)`}`).join('; ')
      : `0 open holds (${heldRows.length} hold/override row(s) in 30 days)`);

  const unreadableName = 'every linked Chittorgarh page read in the last day could be parsed (OD-252)';
  if (unreadable === null) {
    record('i_page_link_unreadable', unreadableName, 'UNVERIFIABLE', missing);
    return;
  }
  for (const u of unreadable) {
    notify('i_page_link_unreadable', 'P3', u.slug, 'Linked Chittorgarh page could not be read', `${u.slug}: page ${u.pageId} could not be read or parsed; its last verdict stands (none = no value is written)`);
  }
  record('i_page_link_unreadable', unreadableName,
    unreadable.length === 0 ? 'PASS' : 'FAIL',
    unreadable.length ? unreadable.slice(0, MAX_OFFENDERS).map((u) => `${u.slug}#${u.pageId}`).join(', ') : '0 unreadable linked pages');
}

// Mirrors assert-migrations-applied.sh's exact decision (which is drizzle-kit migrate()'s own
// decision, node_modules/drizzle-kit/api.js): a migration counts as applied when
// MAX(created_at) in drizzle.__drizzle_migrations is >= that migration's journaled `when`. Reads
// meta/_journal.json for the named entry's `when` rather than hand-copying the literal, so a
// re-numbered journal can't silently desync this from the migration it actually names.
// Returns true/false, or null when the journal entry or the DB read failed (state unknown —
// the caller must NOT treat null as "not applied", only as "cannot tell").
// Generalised from the 0053-only isMigration0053Applied() (#945) so any check gated on a
// migration-added column/table (fs.row_key / 20260910043758_salty_shen, closed_ipo_resourcing /
// 0050, ipo_merge_log / 0051, etc — #947's class) can use the same decision by naming its tag.
const MIGRATION_APPLIED_CACHE = new Map(); // tag -> Promise<boolean|null>
async function isMigrationApplied(tag) {
  if (MIGRATION_APPLIED_CACHE.has(tag)) return MIGRATION_APPLIED_CACHE.get(tag);
  const promise = (async () => {
    let when;
    try {
      const journalPath = join(REPO_ROOT, 'web/drizzle/migrations/meta/_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
      const entry = journal.entries.find((e) => e.tag === tag);
      if (!entry) return null;
      when = entry.when;
    } catch {
      return null;
    }
    try {
      const [{ maxCreatedAt }] = await q(
        `SELECT COALESCE(MAX(created_at), 0)::bigint AS "maxCreatedAt" FROM drizzle.__drizzle_migrations`
      );
      return Number(maxCreatedAt) >= Number(when);
    } catch {
      return null;
    }
  })();
  MIGRATION_APPLIED_CACHE.set(tag, promise);
  return promise;
}
// Back-compat alias — #945's tests/callers name this; kept as a thin wrapper on the generalised fn.
const isMigration0053Applied = () => isMigrationApplied('0053_ipo_source_keys');

// i_source_key_conflict (OD-85, docs/design/data-sourcing-pull-model.md §2.3.3.2 "Source record keys"):
// one IPO holding two ACTIVE keys of the same source and type (a supersede that never happened, or a
// merge that brought two relaunch numbers together), and keys DISPUTED by the CIN/ISIN re-check in the
// last 30 days — each is a wrong or unresolved bind a human has to read. Keys hitting two rows cannot
// exist in the table (plain unique index); a record whose keys hit two rows is refused at read time.
async function checkSourceKeyConflicts() {
  const DESC = 'no IPO holds two ACTIVE source keys of one source/type, and no key was DISPUTED in the last 30 days (OD-85)';
  let keys = [];
  let tableMissing = false;
  let readError = null;
  try {
    keys = await q(
      `SELECT i.slug, k.ipo_id AS "ipoId", k.source, k.key_type::text AS "keyType", k.key_value AS "value",
              k.state::text AS state, k.state_reason AS reason, k.state_changed_at AS "changedAt"
         FROM ipo_source_keys k JOIN ipos i ON i.id = k.ipo_id AND i.hidden_at IS NULL
        WHERE k.state = 'ACTIVE' OR (k.state = 'DISPUTED' AND k.state_changed_at > now() - interval '30 days')`
    );
  } catch (e) {
    if (e.code === '42P01') tableMissing = true;
    else readError = e.message;
  }
  const migration0053Applied = tableMissing ? await isMigration0053Applied() : null;
  const res = evaluateSourceKeyConflicts({ keys, tableMissing, readError, migration0053Applied });
  for (const r of res.doubleActive) notify('i_source_key_conflict', 'P2', r.slug, 'Two ACTIVE source keys of one source (OD-85)', `${r.slug}: ${r.source} ${r.keyType} ${r.values}`);
  for (const r of res.disputed) notify('i_source_key_conflict', 'P2', r.slug, 'Source key DISPUTED by the CIN/ISIN re-check (OD-85)', `${r.slug}: ${r.source} ${r.keyType} ${r.value} - ${r.reason}`);
  const detail = res.status === 'FAIL' ? res.detail.split('; ').slice(0, MAX_OFFENDERS).join('; ') : res.detail;
  record('i_source_key_conflict', DESC, res.status, detail);
}

// ---- (j): assorted P3 gates ----------------------------------------------------
async function checkJ() {
  // sector population
  const [{ populated, total }] = await q(
    `SELECT count(*) FILTER (WHERE sector IS NOT NULL AND sector <> '')::int AS populated, count(*)::int AS total
       FROM ipos WHERE hidden_at IS NULL AND ${REAL_IPO}`
  );
  const sectorViolation = checkSectorPopulatedPct(populated, total);
  if (sectorViolation) notify('j_sector_populated', 'P2', 'aggregate', 'sector population below floor', sectorViolation);
  record('j_sector_populated', 'sector populated for a healthy fraction of real IPOs', sectorViolation ? 'FAIL' : 'PASS',
    sectorViolation || `${populated}/${total}`);

  // Named, not counted: a listed IPO with no industry, after three days for the fill to reach it.
  const noSector = await q(
    `SELECT slug FROM ipos WHERE hidden_at IS NULL AND ${REAL_IPO} AND status = 'LISTED' AND (sector IS NULL OR sector = '')
        AND listing_date BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date - 365 AND (now() AT TIME ZONE 'Asia/Kolkata')::date - 3
      ORDER BY listing_date DESC, slug`
  );
  for (const r of noSector) notify('j_listed_sector_missing', 'P2', r.slug, 'listed IPO with no industry', `"${r.slug}" has no industry, so it is missing from its industry's "Recently listed" block`);
  const noSectorDetail = checkListedSectorMissing(noSector.slice(0, MAX_OFFENDERS));
  record('j_listed_sector_missing', 'every IPO listed in the past 12 months has an industry', noSector.length ? 'FAIL' : 'PASS',
    noSector.length ? `${noSector.length} in all; ${noSectorDetail}` : 'all have one');

  // segment NOT NULL for offering_type=IPO — enumerated from the DB, not a hand list
  // Empty string counts, not just NULL — the round-7 P3-7 shape (checker finding).
  const nullSegRows = await q(`SELECT id, company_name, segment FROM ipos WHERE hidden_at IS NULL AND offering_type = 'IPO' AND (segment IS NULL OR btrim(segment::text) = '')`);
  const segOffenders = nullSegRows.map((r) => checkSegmentPopulatedForIpo({ offeringType: 'IPO', segment: r.segment, companyName: r.company_name })).filter(Boolean);
  for (const r of nullSegRows) notify('j_segment_not_null', 'P2', r.id, `IPO with a blank segment`, `"${r.company_name}" is offering_type=IPO with a ${r.segment == null ? 'NULL' : 'empty'} segment`);
  record('j_segment_not_null', 'every offering_type=IPO row has a non-blank segment', segOffenders.length === 0 ? 'PASS' : 'FAIL',
    segOffenders.length ? segOffenders.join('; ') : 'all populated');

  // cron script executable bit — enumerated from git-tracked scripts/*.sh that
  // this box's crontab actually invokes (README-documented entrypoints).
  const CRON_ENTRYPOINTS = ['scripts/vps-data-audit-cron.sh', 'scripts/vps-prod-verify-cron.sh'];
  const execEval = evaluateCronExecutable(CRON_ENTRYPOINTS, (paths) =>
    execFileSync('git', ['ls-files', '-s', ...paths], { cwd: REPO_ROOT, encoding: 'utf8' }));
  for (const o of execEval.offenders) notify('j_cron_executable', 'P2', o.path, `cron script not executable in git`, o.violation);
  record('j_cron_executable', 'every cron-invoked script has the executable bit set in git', execEval.status, execEval.detail);

  // dead-source retire-by — enumerated from scraper_logs sources, not a hand list
  if (await tableExists('scraper_logs')) {
    const sources = await q(`SELECT DISTINCT source FROM scraper_logs`);
    let retirementDoc = {};
    const retirementPath = join(REPO_ROOT, 'docs', 'reviews', 'dead-source-retirement.json');
    if (existsSync(retirementPath)) retirementDoc = JSON.parse(readFileSync(retirementPath, 'utf8'));
    const deadOffenders = [];
    for (const { source } of sources) {
      const recent = await q(`SELECT status, records_processed AS "recordsProcessed" FROM scraper_logs WHERE source = $1 ORDER BY created_at DESC LIMIT ${DEAD_SOURCE_MAX_DEGRADED_CYCLES}`, [source]);
      const allDegraded = isSourceDead(recent);
      const v = checkDeadSourceHasRetireBy(source, allDegraded ? DEAD_SOURCE_MAX_DEGRADED_CYCLES : 0, !!retirementDoc[source]);
      if (v) { deadOffenders.push(v); notify('j_dead_source_retire_by', 'P2', source, `Source dead with no retire-by decision`, v); }
    }
    record('j_dead_source_retire_by', 'every dead source (7+ degraded cycles) has a documented retire-by decision', deadOffenders.length === 0 ? 'PASS' : 'FAIL',
      deadOffenders.length ? deadOffenders.join('; ') : 'no undocumented dead sources');
  } else {
    record('j_dead_source_retire_by', 'every dead source has a documented retire-by decision', 'UNVERIFIABLE', 'scraper_logs table not present');
  }
}

// ---- (n): a merged fixes-live-bug PR that is not actually being served -------
// T-425, mechanism for registry class merged-fix-never-deployed-while-bug-live
// (#265; first occurrence T-327 — fix merged 26 Aug, not served until 28 Aug).
// The served SHA is read the SAME WAY the T-324 SHA-drift monitor reads it: a
// GET against {BASE_URL}/api/version (see .github/workflows/deploy-linux.yml
// "Verify /api/version reflects the deployed SHA"), then dated locally via
// `git log` (this checkout has full history — see actions/checkout fetch-depth
// 0 in that same workflow). gh failures and an unreachable/unknown served SHA
// are UNVERIFIABLE, never a silent PASS.
const FIX_LIVE_BUG_REPO = 'abhayla/IPODhan';

function getRepoSlug() {
  try {
    const url = execFileSync('git', ['config', '--get', 'remote.origin.url'], { encoding: 'utf8', timeout: 5000 }).trim();
    const m = url.match(/[:/]([^/]+\/[^/]+?)(\.git)?$/);
    return m ? m[1] : FIX_LIVE_BUG_REPO;
  } catch { return FIX_LIVE_BUG_REPO; }
}

function fetchMergedFixLiveBugPRs(repo) {
  try {
    const raw = execFileSync('gh', ['pr', 'list', '--repo', repo, '--state', 'merged', '--label', 'fixes-live-bug', '--json', 'number,mergedAt,mergeCommit', '--limit', '100'], { encoding: 'utf8', timeout: 15000 });
    const prs = JSON.parse(raw);
    // mergeSha powers the T-425 m2 ancestry check below; mergeCommit can be
    // null/absent on very old gh CLI versions - the predicate falls back to
    // the time compare when it is.
    return prs.map((pr) => ({ number: pr.number, mergedAt: pr.mergedAt, mergeSha: pr.mergeCommit?.oid ?? null }));
  } catch (e) {
    console.log(`[m_fix_merged_not_served] gh pr list failed: ${e.message}`);
    return null;
  }
}

// T-425 m2: ground truth over the time-compare heuristic when both SHAs are
// actually present in this checkout (actions/checkout fetch-depth 0 in
// deploy-linux.yml gives the runner full history). `git cat-file -e` first,
// so a SHA missing locally falls back to the time compare instead of a
// misleading git error; `merge-base --is-ancestor` exit 0/1 is git's own
// documented ancestry answer.
function isAncestorLocal(mergeSha, servedSha) {
  if (!mergeSha || !servedSha) return null;
  try {
    execFileSync('git', ['cat-file', '-e', mergeSha], { cwd: REPO_ROOT, timeout: 5000 });
    execFileSync('git', ['cat-file', '-e', servedSha], { cwd: REPO_ROOT, timeout: 5000 });
  } catch {
    return null; // not both in the local checkout - fall back to time compare
  }
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', mergeSha, servedSha], { cwd: REPO_ROOT, timeout: 5000 });
    return true; // exit 0: mergeSha IS an ancestor of servedSha -> served
  } catch (e) {
    if (e.status === 1) return false; // exit 1: git's documented "not an ancestor"
    return null; // any other error (e.g. unrelated histories) - fall back
  }
}

async function fetchServedSha(baseUrl) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetch(`${baseUrl}/api/version`, { signal: ctrl.signal }).finally(() => clearTimeout(t));
    if (!res.ok) return null;
    const data = await res.json();
    const sha = data?.data?.sha;
    return sha && sha !== 'unknown' ? sha : null;
  } catch (e) {
    console.log(`[m_fix_merged_not_served] served-SHA fetch failed: ${e.message}`);
    return null;
  }
}

function getCommitTime(sha) {
  if (!sha) return null;
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cI', sha], { encoding: 'utf8', timeout: 5000, cwd: REPO_ROOT }).trim();
    return out || null;
  } catch (e) {
    console.log(`[m_fix_merged_not_served] could not date commit ${sha} from local git history: ${e.message}`);
    return null;
  }
}

async function checkN() {
  const repo = getRepoSlug();
  const mergedPRs = fetchMergedFixLiveBugPRs(repo);
  const servedSha = await fetchServedSha(BASE_URL);
  const servedCommitTime = getCommitTime(servedSha);

  const result = checkFixMergedNotServed({ mergedPRs, servedSha, servedCommitTime, isAncestor: isAncestorLocal });
  if (result.status === 'FAIL') {
    for (const o of result.offenders) notify('m_fix_merged_not_served', 'P1', o.number, `Merged fixes-live-bug PR #${o.number} not served for ${o.ageHours}h`, result.reason);
  }
  record('m_fix_merged_not_served', 'every merged fixes-live-bug PR is served within 24h', result.status, result.reason);
}

// ---- (o): a deploy-failure STATUS row that was never read back -----------
// T-425 review finding: the STATUS row scripts/deploy-status.mjs writes/clears
// is otherwise write-only - nothing ever reads it back, so a row left open
// (a slot that never redeploys, or a clear that itself failed) sits invisible
// on disk forever. This is that missing read.
function readDeployStatusMapForAudit() {
  if (!existsSync(DEPLOY_STATUS_FILE)) return {}; // no deploy has ever failed - a real PASS, not unreadable
  try {
    return JSON.parse(readFileSync(DEPLOY_STATUS_FILE, 'utf8'));
  } catch (e) {
    console.log(`[m_deploy_failure_open] could not read/parse ${DEPLOY_STATUS_FILE}: ${e.message}`);
    return null; // unreadable/corrupt - UNVERIFIABLE, never a silent PASS
  }
}

function checkO() {
  const statusMap = readDeployStatusMapForAudit();
  const result = checkDeployFailureOpen({ statusMap });
  if (result.status === 'FAIL') {
    for (const o of result.offenders) notify('m_deploy_failure_open', 'P1', o.slot, `Deploy-failure STATUS row for slot ${o.slot} open for ${o.ageHours}h`, result.reason);
  }
  record('m_deploy_failure_open', 'no deploy-failure STATUS row is open for more than 24h', result.status, result.reason);
}

async function sendNotifications(payloads) {
  const key = process.env.NOTIFIER_KEY_IPODHAN;
  const url = (process.env.NOTIFIER_URL || 'http://127.0.0.1:3300') + '/notify';
  if (!key) {
    console.log(`
[NOTIFY-SKIP] NOTIFIER_KEY_IPODHAN not set — ${payloads.length} pending digest(s) not sent (expected off the box)`);
    for (const pl of payloads) console.log(`  would page ${pl.severity} ${pl.dedupeKey}: ${pl.title}`);
    return;
  }
  for (const pl of payloads) {
    const { newCount, ...body } = pl; // newCount is local bookkeeping, not wire
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': key },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      }).finally(() => clearTimeout(t));
    } catch (e) {
      console.log(`[NOTIFY-FAIL] ${pl.dedupeKey}: ${e.message}`);
    }
  }
  console.log(`
[NOTIFY] sent ${payloads.length} digest(s) to the Notifier gateway`);
}

// ---- (p): offer-document vs website provenance share (T-520) ----------------
// The site republished a website's transcription of the filing instead of the
// filing itself. T-520 round 1 measured the ALL-TIME share (557 of 6,602 rows,
// 8.4%) and gated on it — round-2 review (MAJOR 3) showed that number cannot
// fall: if the document path died tomorrow the numerator would simply freeze
// and the ratio would need the website denominator to roughly double, months
// away. This check therefore counts only rows WRITTEN IN THE LAST 14 DAYS, so a
// stall in the document path shows up within a day or two.
const DOC_PRINTED_FIELDS = [
  'issueSize', 'faceValue', 'priceRangeMin', 'priceRangeMax', 'lotSize',
  'min_investment', 'issue_price', 'fresh_issue_size', 'offer_for_sale_size',
  'registrar', 'leadManagers', 'companyName',
];
const DOC_PROVENANCE_WINDOW_DAYS = 14;
// Healthy today (staging, 2026-09-08, 14-day window): 10.2% of the writes (39 doc / 342 web)
// on these fields are document-sourced. The floor is deliberately below that so
// normal variation does not page, and only ever gets RAISED.
const DOC_PROVENANCE_MIN_PCT = 5;
// Below this many rows in the window the ratio is noise, not a signal.
const DOC_PROVENANCE_MIN_ROWS = 20;

async function checkP() {
  const name = `offer documents supply at least ${DOC_PROVENANCE_MIN_PCT}% of the provenance rows WRITTEN IN THE LAST ${DOC_PROVENANCE_WINDOW_DAYS} DAYS on the ${DOC_PRINTED_FIELDS.length} printed offer-term fields (healthy today: 10.2% measured on staging)`;
  let rows;
  try {
    rows = await q(
      `SELECT field_name AS "fieldName",
              COUNT(*) FILTER (WHERE source = 'DRHP')::int AS "doc",
              COUNT(*) FILTER (WHERE source <> 'DRHP' AND source <> 'ADMIN')::int AS "web"
         FROM field_sources
        WHERE field_name = ANY($1)
          AND updated_at >= NOW() - ($2 || ' days')::interval
        GROUP BY 1 ORDER BY 1`,
      [DOC_PRINTED_FIELDS, String(DOC_PROVENANCE_WINDOW_DAYS)]
    );
  } catch (e) {
    record('p_document_provenance_share', name, 'UNVERIFIABLE', `field_sources not readable: ${e.message}`);
    return;
  }

  const totals = rows.reduce((a, r) => ({ doc: a.doc + r.doc, web: a.web + r.web }), { doc: 0, web: 0 });
  const denom = totals.doc + totals.web;
  if (denom < DOC_PROVENANCE_MIN_ROWS) {
    record('p_document_provenance_share', name, 'UNVERIFIABLE',
      `only ${denom} provenance row(s) written on the printed offer terms in the last ${DOC_PROVENANCE_WINDOW_DAYS} days — too few to judge the share (needs ${DOC_PROVENANCE_MIN_ROWS})`);
    return;
  }
  const pct = (totals.doc * 100) / denom;
  const perField = rows.map((r) => `${r.fieldName} ${r.doc}doc/${r.web}web`).join(', ');
  if (pct < DOC_PROVENANCE_MIN_PCT) {
    notify('p_document_provenance_share', 'P1', 'overall',
      `offer documents supplied only ${pct.toFixed(1)}% of the last ${DOC_PROVENANCE_WINDOW_DAYS} days of provenance on printed offer terms`, perField);
  }
  record('p_document_provenance_share', name, pct >= DOC_PROVENANCE_MIN_PCT ? 'PASS' : 'FAIL',
    `${totals.doc} document-sourced vs ${totals.web} website-sourced rows in the last ${DOC_PROVENANCE_WINDOW_DAYS} days = ${pct.toFixed(1)}% — ${perField}`);
}

// ---- (q): per-row provenance on the multi-row child tables (item 1 slice s8)
// field_sources.row_key defaults to '' — a writer that forgets to pass it
// writes FY2023's and FY2024's provenance to the SAME key, silently naming the
// wrong row. Only an independent read can see that. The all-'' state (today's
// state: no caller keys rows yet) reports UNVERIFIABLE, never PASS — see the
// header of scripts/lib/row-key-coverage-checks.mjs for the argument.
const ROW_KEY_COVERAGE_NAME =
  `every (ipo, child table) pair with MORE THAN ONE row in ${ROW_KEYED_CHILD_TABLES.join('/')} has a field_sources row for each of its row_keys`;

async function checkQ_rowKeyCoverage() {
  let result;
  try {
    result = await collectRowKeyCoverage(q);
  } catch (e) {
    record('q_field_sources_row_key_coverage', ROW_KEY_COVERAGE_NAME, 'UNVERIFIABLE',
      `child tables or field_sources not readable: ${e.message}`);
    return;
  }
  for (const offender of result.offenders) {
    notify('q_field_sources_row_key_coverage', 'P1', offender.slice(0, 120),
      'child rows with no per-row provenance', offender);
  }
  record('q_field_sources_row_key_coverage', ROW_KEY_COVERAGE_NAME, result.status,
    result.detail + (result.offenders.length ? `: ${result.offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// #654 — a provenance row that names a field whose parent value is NULL is a
// FALSE CLAIM: it says a source supplied a value that does not exist, and an
// audit reading field_sources reports the field as sourced and healthy. Two
// IPOs OPEN/UPCOMING on 2026-09-15 got no NSE documents because their symbol
// was missing while the ledger said CHITTORGARH supplied it.
//
// The query is GENERIC OVER COLUMNS on purpose: the first measurement of this
// class counted `symbol` alone and reported 61 rows against a real 650. It
// reads the column list from information_schema and checks every field_name
// present in field_sources, so a field a future scraper starts writing is
// covered without anyone remembering to add it here.
//
// NULL only, never falsiness: 0, false and '' are values a source genuinely
// supplied, and a row naming one of them is TRUE.
const PROVENANCE_PARENT_NAME =
  'no field_sources row names a field whose value on the parent row is NULL (a source cannot have supplied a value that does not exist)';

async function checkR_provenanceParentNotNull() {
  let result;
  try {
    const mod = await import('./lib/repair-invariants/provenance-parent-not-null.mjs');
    result = await mod.default(pool);
  } catch (e) {
    record('r_provenance_parent_not_null', PROVENANCE_PARENT_NAME, 'UNVERIFIABLE',
      `field_sources or its parent tables not readable: ${e.message}`);
    return;
  }
  const offenders = result.details
    .filter((d) => !d.unmapped && d.rows > 0)
    .map((d) => `${d.table}.${d.column}=${d.rows}`);
  for (const offender of offenders) {
    notify('r_provenance_parent_not_null', 'P1', offender.slice(0, 120),
      'provenance claims a value the parent row does not have', offender);
  }
  record('r_provenance_parent_not_null', PROVENANCE_PARENT_NAME,
    result.count === 0 ? 'PASS' : 'FAIL',
    result.count === 0
      ? 'no provenance row names a null parent field'
      : `${result.count} row(s): ${offenders.slice(0, MAX_OFFENDERS).join('; ')}`);
}

// ---- (r): a PUBLISHED value with NO field_sources row at all (#454) ---------
//
// This is the mirror image of checkR_provenanceParentNotNull above: that check
// catches a field_sources row naming a NULL parent value (a false claim of
// provenance); this one catches the opposite shape — a real, non-null,
// PUBLISHED value that has NO field_sources row naming ANY source at all,
// so nothing says who vouches for it.
//
// RCA (#454): the fallback door in data-persister.ts (taken when consolidation
// throws) used to write `ipos` fields via `ipoRepository.update` with zero
// `field_sources` writes. Fixed in the same PR as this check; this check is
// the standing detector so the NEXT write path with the same gap (or a
// pre-fix row still sitting on prod/staging) is named, not silently missed.
//
// Owner-side correction on #454 (2026-09-26): the known population is 10
// LEGACY rows, none recent — so this check's population is EVERY offering_type
// IPO row (created any time), and a row created before the fix stays a known,
// named legacy finding rather than a surprise; a row created AFTER the fix
// lands is the one that means the class recurred.
const PUBLISHED_WITHOUT_PROVENANCE_FIELDS = [
  { column: 'issue_size', field: 'issueSize', positiveOnly: true },
  { column: 'price_range_min', field: 'priceRangeMin', positiveOnly: false },
  { column: 'price_range_max', field: 'priceRangeMax', positiveOnly: false },
  { column: 'lot_size', field: 'lotSize', positiveOnly: false },
  { column: 'open_date', field: 'openDate', positiveOnly: false },
  { column: 'close_date', field: 'closeDate', positiveOnly: false },
  { column: 'listing_date', field: 'listingDate', positiveOnly: false },
];
const PUBLISHED_WITHOUT_PROVENANCE_NAME =
  `every published, non-null ipos value on ${PUBLISHED_WITHOUT_PROVENANCE_FIELDS.map((f) => f.field).join('/')} (${PUBLISHED_WITHOUT_PROVENANCE_FIELDS.filter((f) => f.positiveOnly).map((f) => f.field).join('/')} > 0) carries a field_sources row naming its source (row_key '')`;

async function checkR_publishedWithoutProvenance() {
  // Population/threshold filtering (non-null, and > 0 for issueSize) stays in
  // SQL so the row volume this reads is small; the PURE decision — does this
  // row carry provenance — is `checkPublishedWithoutProvenance` (scripts/lib/
  // detection-floor-checks.mjs), same division of labour as
  // `checkD_segmentProvenance`/`checkSegmentHasProvenance` above.
  const unionSql = PUBLISHED_WITHOUT_PROVENANCE_FIELDS
    .map(
      (f) => `
        SELECT i.id, i.company_name AS "companyName", i.slug, '${f.field}' AS "fieldName",
               EXISTS (
                 SELECT 1 FROM field_sources fs
                  WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.row_key = ''
                    AND fs.field_name = '${f.field}'
               ) AS "hasProvenance"
          FROM ipos i
         WHERE i.hidden_at IS NULL AND ${REAL_IPO}
           AND i.${f.column} IS NOT NULL
           ${f.positiveOnly ? `AND i.${f.column} > 0` : ''}`
    )
    .join('\n        UNION ALL\n');

  let rows;
  try {
    rows = await q(unionSql);
  } catch (e) {
    const applied =
      e.code === '42703' || e.code === '42P01' ? await isMigrationApplied(FIELD_SOURCES_ROW_KEY_MIGRATION) : null;
    const outcome = classifyRowKeyProbeError(e, applied);
    record('r_published_without_provenance', PUBLISHED_WITHOUT_PROVENANCE_NAME, outcome.status,
      outcome.reason === 'migration-not-applied'
        ? `not applicable — migration ${FIELD_SOURCES_ROW_KEY_MIGRATION} (field_sources.row_key) not applied on this database`
        : outcome.reason);
    return;
  }

  const offenders = [];
  for (const r of rows) {
    const v = checkPublishedWithoutProvenance(r);
    if (v) {
      offenders.push(v);
      notify('r_published_without_provenance', 'P2', v.slice(0, 120),
        'a published ipos value has no field_sources row naming its source', v);
    }
  }
  record('r_published_without_provenance', PUBLISHED_WITHOUT_PROVENANCE_NAME,
    offenders.length === 0 ? 'PASS' : 'FAIL',
    offenders.length === 0
      ? 'every published value on this field list carries provenance'
      : `${offenders.length} row(s): ${offenders.slice(0, MAX_OFFENDERS).join('; ')}`);
}

// ---- (U) #1196 / OD-88: every set sourced column on EVERY ipos row has a field_sources row --------
//
// RCA (#1196): the live create door (DataConsolidationOrchestrator.consolidatedUpsertIPO) consolidated
// with ipoId 'new' (provenance is skipped for 'new') and created the row without tracking, so a column no
// later writer touched (companyName on 47 of 396 staging IPOs) never had a provenance row. Fixed in the
// same PR (the create and its provenance are one transaction). r_published_without_provenance only
// covers 7 date/price columns of offering_type=IPO rows; it could not see companyName. This check is the
// standing detector for the whole create-door column list (scripts/lib/create-provenance-checks.mjs), all
// statuses, segments and offering types. Rows created before the fix FAIL until
// a row created after the fix means the class recurred.
// DECISION 16 Dec 2026 (coordinator, row E-fl-prov): rows created before CREATE_PROVENANCE_LEGACY_CUTOFF_UTC are a
// legacy class that is never backfilled. The check FAILS for rows created on or after the cutoff, and on production
// when the legacy class grows past its ceiling (evaluateLegacyCeiling).
const CREATE_COLUMN_PROVENANCE_NAME =
  `every set column in the create door's list (${CREATE_PROVENANCE_COLUMNS.length} ipos columns) carries a field_sources row, on every ipos row`;

async function checkU_createColumnWithoutProvenance() {
  let rows;
  let legacyRows;
  try {
    rows = await q(buildUnprovenancedColumnsSql({ createdOnOrAfter: CREATE_PROVENANCE_LEGACY_CUTOFF_UTC }));
    legacyRows = await q(buildUnprovenancedColumnsSql({ createdBefore: CREATE_PROVENANCE_LEGACY_CUTOFF_UTC }));
  } catch (e) {
    const applied =
      e.code === '42703' || e.code === '42P01' ? await isMigrationApplied(FIELD_SOURCES_ROW_KEY_MIGRATION) : null;
    const outcome = classifyRowKeyProbeError(e, applied);
    record('u_create_column_without_provenance', CREATE_COLUMN_PROVENANCE_NAME, outcome.status,
      outcome.reason === 'migration-not-applied'
        ? `not applicable — migration ${FIELD_SOURCES_ROW_KEY_MIGRATION} (field_sources.row_key) not applied on this database`
        : outcome.reason);
    return;
  }
  const verdict = evaluateUnprovenancedColumns(rows, MAX_OFFENDERS);
  for (const o of verdict.offenders) {
    notify('u_create_column_without_provenance', 'P2', `${o.slug}:${o.fields.join(',')}`.slice(0, 120),
      'an ipos row holds a sourced value with no field_sources row naming its source (the create door did not track it)',
      `${o.slug} [${o.status}/${o.offeringType}] ${o.fields.join(',')}`);
  }
  const legacy = evaluateUnprovenancedColumns(legacyRows, 0);
  const dbName = (await q('SELECT current_database() AS d'))[0]?.d ?? null;
  const ceiling = evaluateLegacyCeiling(legacy, dbName);
  record('u_create_column_without_provenance', CREATE_COLUMN_PROVENANCE_NAME,
    verdict.status === 'FAIL' || ceiling.status === 'FAIL' ? 'FAIL' : 'PASS',
    `${verdict.detail} | legacy class (E-fl-prov, registry class absence-that-looks-like-a-value; rows created before ${CREATE_PROVENANCE_LEGACY_CUTOFF_UTC} UTC; never backfilled, coordinator decision 16 Dec 2026): ${legacy.ipoCount} rows, ${legacy.columnCount} columns; ${ceiling.note}`);
}

// ---- (S) item 3 slice S6: PULL-POLICY / PULL-WRITE-POLICY / PULL-PLAN-RANK --
//
// Three checks that compare what the pull-model system actually did against
// what the field-manifest policy says it should have done (docs/design/
// build-cards/item-03-s6-churn-stop-and-detection.md). Each reuses the SAME
// pure predicate the unit test exercises (scripts/lib/pull-policy-checks.mjs)
// — never a re-implementation here.

function checkS_pullPolicy() {
  let out = '';
  let exitCode = 0;
  try {
    out = execFileSync('node', [join(REPO_ROOT, 'scripts', 'generate-field-manifest.mjs'), '--check'], {
      encoding: 'utf8', cwd: REPO_ROOT,
    });
  } catch (e) {
    exitCode = typeof e.status === 'number' ? e.status : 1;
    out = (e.stdout || '') + (e.stderr || '');
  }
  const violation = checkManifestMatchesGenerator(() => ({ exitCode, output: out }));
  record('pull_policy', 'committed field-manifest.json equals what generate-field-manifest.mjs produces',
    violation ? 'FAIL' : 'PASS', violation || 'manifest matches the generator exactly');
}

async function checkS_pullWritePolicy() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'scraper', 'config', 'field-manifest.json'), 'utf8'));
  } catch (e) {
    record('pull_write_policy', "last night's field_sources rows agree with the manifest policy", 'UNVERIFIABLE',
      `field-manifest.json not readable: ${e.message}`);
    return;
  }
  let rows;
  try {
    rows = await q(
      `SELECT fs.table_name AS "tableName", fs.row_key AS "rowKey", fs.field_name AS "fieldName",
              fs.source, i.segment, i.listing_exchanges AS "listingExchanges"
         FROM field_sources fs
         JOIN ipos i ON i.id = fs.ipo_id AND i.hidden_at IS NULL
        WHERE fs.updated_at >= now() - interval '24 hours'`
    );
  } catch (e) {
    record('pull_write_policy', "last night's field_sources rows agree with the manifest policy", 'UNVERIFIABLE',
      `field_sources not readable: ${e.message}`);
    return;
  }
  const offenders = [];
  for (const row of rows) {
    const type = ipoTypeKey(row.segment, row.listingExchanges);
    const ranks = lookupManifestRanks(manifest, row.tableName, row.fieldName, type);
    if (ranks === null) continue; // field not in the manifest at all — not this check's population
    const v = checkWriteSourceInPolicy(row, ranks);
    if (v) { offenders.push(v); notify('pull_write_policy', 'P2', `${row.tableName}.${row.fieldName}`, 'field_sources write disagrees with policy', v); }
  }
  record('pull_write_policy', `${rows.length} sampled field_sources row(s) from the last 24h agree with the manifest policy`,
    offenders.length === 0 ? 'PASS' : 'FAIL',
    `0 of ${rows.length} sampled field_sources rows disagree with policy` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

async function checkS_pullPlanRank() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'scraper', 'config', 'field-manifest.json'), 'utf8'));
  } catch (e) {
    record('pull_plan_rank', 'plan rows agree with the manifest policy for their version', 'UNVERIFIABLE',
      `field-manifest.json not readable: ${e.message}`);
    return;
  }
  let rows;
  try {
    rows = await q(
      `SELECT p.table_name AS "tableName", p.row_key AS "rowKey", p.field_name AS "fieldName",
              p.rank1_source AS "rank1Source", p.rank2_source AS "rank2Source", p.rank3_source AS "rank3Source",
              p.manifest_version AS "manifestVersion", i.segment, i.listing_exchanges AS "listingExchanges"
         FROM ipo_field_plan p
         JOIN ipos i ON i.id = p.ipo_id AND i.hidden_at IS NULL
        WHERE p.state <> 'SUPPLIED' AND p.manifest_version = $1`,
      [manifest.version]
    );
  } catch (e) {
    record('pull_plan_rank', 'plan rows agree with the manifest policy for their version', 'UNVERIFIABLE',
      `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  const offenders = [];
  for (const row of rows) {
    const type = ipoTypeKey(row.segment, row.listingExchanges);
    const ranks = lookupManifestRanks(manifest, row.tableName, row.fieldName, type);
    if (ranks === null) continue;
    const v = checkPlanRankMatchesPolicy(row, ranks);
    if (v) { offenders.push(v); notify('pull_plan_rank', 'P2', `${row.tableName}.${row.fieldName}`, 'plan row disagrees with policy', v); }
  }
  record('pull_plan_rank', `${rows.length} sampled non-terminal plan row(s) at manifestVersion=${manifest.version} agree with policy`,
    offenders.length === 0 ? 'PASS' : 'FAIL',
    `0 of ${rows.length} plan rows disagree with policy for their version` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// #762 (S8): the RCA class this check closes is "the claim query stops
// reclaiming a whole non-terminal state and nothing notices" — exactly what
// happened when claimNextDueField shipped as state='PENDING' only: 12,480
// NOT_AVAILABLE_YET/CHECK_FAILED rows sat unclaimed on staging with zero
// PENDING rows anywhere, and no existing check (pull_write_policy,
// pull_plan_rank — both scoped to RANK correctness, never to whether a row
// is still being asked at all) would have caught it.
//
// review round 1 CRITICAL-1: the first cut used a flat `interval '7 hours'`
// ("~2 discovery slots") as the staleness threshold. Measured real slot
// gaps: [150, 180, 210, 900] minutes -- the 17:30 IST -> 08:30 IST overnight
// gap is 900 minutes (15h) on its own, so TWO consecutive slots can span
// 18.5h. A flat 7h threshold made every legitimately-waiting row look
// "stuck" from ~00:30 to ~08:30 IST every single night -- exactly when the
// nightly floor runs -- which is worse than useless: it cannot tell stuck
// from overnight, the one thing this check exists to do. Fixed by asking
// the SLOT question directly (the same predicate the claim query itself
// uses, via the SAME shared helper — see field-plan-slot.mjs's own header
// for why it is a second deliberate duplicate, not a copy of a copy): a row
// is "stuck" when it was ALREADY due at the slot boundary before last (two
// slot boundaries back) and is still sitting unclaimed now. One slot of lag
// is normal cadence (a cycle can run mid-slot); two slot boundaries passing
// with the row still unclaimed means the claim path did not pick it up.
//
// review round 1 F7: the first cut also filtered `last_attempt_at IS NOT
// NULL`, but the claim query (packages/shared's claimNextDueField) treats
// `last_attempt_at IS NULL` as reclaimable too (a row that reached
// NOT_AVAILABLE_YET/CHECK_FAILED with no last_attempt_at stamped -- possible
// from a hand-written repair or a future writer bug). That was the exact
// blind spot this check exists to close: a null-attempt row was reclaimable
// but invisible to the check. Fixed by treating NULL as "due since forever"
// (an unconditional match), never excluded.
//
// The SQL below is the same "stuck" definition as the pure, unit-tested
// isStuckReclaimRow predicate in field-plan-slot.mjs (F6 fix — that
// predicate is what scripts/tests/field-plan-slot.test.mjs exercises RED
// and GREEN without a database); kept as SQL here purely for performance
// (a table-wide client-side filter would defeat the point of the reclaim
// indexes this same PR adds). PULL_PLAN_STUCK_RECLAIM_MAX_ATTEMPTS is
// imported from that same module, which is the one place its value (kept
// equal to FIELD_PLAN_RECLAIM_MAX_ATTEMPTS in
// ipo-field-plan-repository.ts by hand, pinned by test) lives.
// #884: a plan row retired at the attempts cap by a CONFIGURATION cause — the
// manifest ranks a source whose adapter has no mapping for the field, a DOC rank
// with no documentType, or a source with no fetcher. recordOutcome no longer
// charges those (#884) and the repair tool gave the old ones back, so the healthy
// value is 0; a non-zero count means a new write path is charging config gaps
// again, or the repair was never applied to this slot. Named by IPO and field
// (signal-ownership R1). The cause predicate is the pinned mirror of the
// repository's own list (isConfigGapAtCapRow, field-plan-slot.mjs).
async function checkPullPlanConfigGapAtCap() {
  let rows;
  try {
    rows = await q(
      `SELECT p.id, i.slug, p.table_name AS "tableName", p.field_name AS "fieldName",
              p.state::text AS state, p.attempts, p.cause
         FROM ipo_field_plan p
         LEFT JOIN ipos i ON i.id = p.ipo_id
        WHERE p.state = 'CHECK_FAILED' AND p.attempts >= $1 AND (i.id IS NULL OR i.hidden_at IS NULL)`,
      [PULL_PLAN_STUCK_RECLAIM_MAX_ATTEMPTS]
    );
  } catch (e) {
    record('pull_plan_config_gap_at_cap', 'no plan row is retired at the attempts cap by a configuration gap', 'UNVERIFIABLE',
      `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  const offenders = rows.filter(isConfigGapAtCapRow);
  for (const row of offenders) {
    notify('pull_plan_config_gap_at_cap', 'P2', `${row.slug ?? row.id}:${row.tableName}.${row.fieldName}`,
      'plan row retired at the attempts cap by a CONFIGURATION gap, not a real failure',
      `attempts=${row.attempts} cause=${row.cause}`);
  }
  const ipos = new Set(offenders.map((r) => r.slug ?? r.id));
  record('pull_plan_config_gap_at_cap', `${offenders.length} plan row(s) retired at the attempts cap by a configuration gap`,
    offenders.length === 0 ? 'PASS' : 'FAIL',
    `0 expected; found ${offenders.length} across ${ipos.size} IPO(s)` +
      (offenders.length ? ` (sample: ${offenders.slice(0, MAX_OFFENDERS).map((r) => `${r.slug ?? r.id}:${r.tableName}.${r.fieldName}`).join('; ')})` : ''));
}

// #884 review round 2 (MINOR): a gap-stamped plan row is re-asked only when its
// field's gap key changes, so a gap nobody fixes sits unchanged indefinitely and
// no other check sees it (it is neither capped nor stuck by the slot rule).
// Named by table.field with the IPO slugs it holds (signal-ownership R1), one
// notify per FIELD so thousands of rows on one unmapped field are one line.
// WARN, not FAIL: the known gaps are listed by the shrink-only baseline in
// manifest-rank-coverage-gaps.test.ts; this says which of them have been waiting.
async function checkPullPlanGapStalled() {
  const title = `no gap-stamped plan row has waited more than ${FIELD_PLAN_GAP_STALLED_DAYS} days for its gap key to change`;
  let rows;
  try {
    rows = await q(
      `SELECT p.id, i.slug, p.table_name AS "tableName", p.field_name AS "fieldName",
              p.state::text AS state, p.cause, p.last_attempt_at AS "lastAttemptAt"
         FROM ipo_field_plan p
         LEFT JOIN ipos i ON i.id = p.ipo_id
        WHERE p.state = 'CHECK_FAILED' AND left(p.cause, 9) = '[gap-key:' AND (i.id IS NULL OR i.hidden_at IS NULL)`
    );
  } catch (e) {
    record('pull_plan_gap_stalled', title, 'UNVERIFIABLE', `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  const now = new Date();
  const stalled = rows.filter((r) => isStalledGapRow(r, now));
  const byField = new Map();
  for (const r of stalled) {
    const key = `${r.tableName}.${r.fieldName}`;
    if (!byField.has(key)) byField.set(key, []);
    byField.get(key).push(r.slug ?? r.id);
  }
  const fields = [...byField.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const [field, ipos] of fields) {
    notify('pull_plan_gap_stalled', 'P3', field, `gap-stamped plan rows waiting > ${FIELD_PLAN_GAP_STALLED_DAYS} days for a manifest/adapter/extractor/document change`,
      `${ipos.length} IPO(s): ${ipos.slice(0, MAX_OFFENDERS).join(', ')}${ipos.length > MAX_OFFENDERS ? ', ...' : ''}`);
  }
  record('pull_plan_gap_stalled', `${stalled.length} gap row(s) on ${fields.length} field(s) waiting > ${FIELD_PLAN_GAP_STALLED_DAYS} days`,
    stalled.length === 0 ? 'PASS' : 'WARN',
    `of ${rows.length} gap-stamped row(s)` +
      (fields.length ? ` (by field: ${fields.slice(0, MAX_OFFENDERS).map(([f, ipos]) => `${f}=${ipos.length} [${ipos.slice(0, 3).join(', ')}]`).join('; ')})` : ''));
}

// E-pull-plan-stuck-reclaim: ONE read, classified (scripts/lib/field-plan-slot.mjs classifyStuckReclaimRow).
// Both checks below consume it: pull_plan_stuck_reclaim counts only rows the data walk's claim query can
// offer; pull_plan_closed_ipo_unasked lists the LISTED/CLOSED rows only the closed-IPO job asks (OD-81
// events); gap-stamped rows stay with pull_plan_gap_stalled. Nothing is dropped from view.
async function readUnclaimedNonTerminalRows() {
  const cutoff = stuckReclaimCutoff(new Date());
  const rows = await q(
    `SELECT p.id, i.slug, p.table_name AS "tableName", p.row_key AS "rowKey", p.field_name AS "fieldName",
            p.state, p.attempts, p.last_attempt_at AS "lastAttemptAt", p.cause,
            i.status::text AS "ipoStatus", i.listing_date AS "listingDate",
            i.offering_type::text AS "offeringType"
       FROM ipo_field_plan p
       LEFT JOIN ipos i ON i.id = p.ipo_id
      WHERE (
        (p.state = 'NOT_AVAILABLE_YET')
        OR (p.state = 'CHECK_FAILED' AND p.attempts < $1)
      )
        AND (i.id IS NULL OR i.hidden_at IS NULL)
        AND p.claimed_at IS NULL
        AND (p.last_attempt_at IS NULL OR p.last_attempt_at < $2::timestamptz)`,
    [PULL_PLAN_STUCK_RECLAIM_MAX_ATTEMPTS, cutoff]
  );
  const now = new Date();
  return rows.map((r) => ({ ...r, kind: classifyStuckReclaimRow(r, now) }));
}

async function checkS_pullPlanStuckReclaim() {
  let all;
  try {
    all = await readUnclaimedNonTerminalRows();
  } catch (e) {
    record('pull_plan_stuck_reclaim', 'non-terminal plan rows are still being reclaimed (not stuck)', 'UNVERIFIABLE',
      `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  const rows = all.filter((r) => r.kind === 'claimable');
  const notWalked = all.filter((r) => r.kind === 'not_walked_type').length;
  const byIpo = new Map();
  for (const r of rows) byIpo.set(r.slug ?? '(no ipo)', (byIpo.get(r.slug ?? '(no ipo)') ?? 0) + 1);
  const worstIpos = [...byIpo].sort((a, b) => b[1] - a[1]).slice(0, MAX_OFFENDERS).map(([slug, n]) => `${slug}=${n}`);
  const gap = all.filter((r) => r.kind === 'gap').length;
  const closedDomain = all.filter((r) => r.kind === 'closed_job_domain').length;
  for (const row of rows) {
    notify('pull_plan_stuck_reclaim', 'P2', `${row.tableName}.${row.fieldName}:${row.id}`,
      'non-terminal plan row unclaimed for 2+ discovery slots — the claim query may have stopped reclaiming this state',
      `state=${row.state} attempts=${row.attempts} lastAttemptAt=${row.lastAttemptAt ?? 'null'}`);
  }
  record('pull_plan_stuck_reclaim', `${rows.length} non-terminal plan row(s) unclaimed for 2+ discovery slots`,
    rows.length === 0 ? 'PASS' : 'FAIL',
    `0 stuck rows expected; found ${rows.length}` + (rows.length ? ` on ${byIpo.size} IPO(s): ${worstIpos.join('; ')} (sample fields: ${rows.slice(0, MAX_OFFENDERS).map(r => `${r.tableName}.${r.fieldName}`).join('; ')})` : '') +
      `; not counted here: ${gap} gap-stamped row(s) (pull_plan_gap_stalled) and ${closedDomain} closed-job row(s) (pull_plan_closed_ipo_unasked)` +
      ` and ${notWalked} row(s) of upcoming or open non-IPO offerings (no job walks them, OD-169)`);
}

// Rows of LISTED (past live window) IPOs (past close) that are NOT_AVAILABLE_YET or retryable CHECK_FAILED and have not been
// attempted for 2+ slots. The data walk never visits these IPOs; the closed-IPO job re-picks one only on an event
// (OD-81: stage change, new document, ranks changed, reopened row), so they wait by design. This check keeps
// them VISIBLE by IPO (signal-ownership R1), WARN not FAIL; a row that waits here is a reader-visible blank
// only if the stored field is empty, which this check does not read.
async function checkPullPlanClosedIpoUnasked() {
  const title = 'rows of LISTED (past live window) IPOs still waiting for an OD-81 event to be asked again';
  let all;
  try {
    all = await readUnclaimedNonTerminalRows();
  } catch (e) {
    record('pull_plan_closed_ipo_unasked', title, 'UNVERIFIABLE', `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  const rows = all.filter((r) => r.kind === 'closed_job_domain');
  const byIpo = new Map();
  for (const r of rows) byIpo.set(r.slug ?? r.id, (byIpo.get(r.slug ?? r.id) ?? 0) + 1);
  const ipos = [...byIpo.entries()].sort((a, b) => b[1] - a[1]);
  for (const [slug, n] of ipos.slice(0, MAX_OFFENDERS)) {
    notify('pull_plan_closed_ipo_unasked', 'P3', slug, 'plan rows of a closed-job IPO (past live window, or closed non-IPO) waiting for an OD-81 re-pick event', `${n} row(s)`);
  }
  record('pull_plan_closed_ipo_unasked', `${rows.length} row(s) on ${ipos.length} closed-job IPO(s) waiting for an OD-81 event`,
    rows.length === 0 ? 'PASS' : 'WARN',
    ipos.length ? `top: ${ipos.slice(0, MAX_OFFENDERS).map(([slug, n]) => `${slug}=${n}`).join('; ')}` : 'none');
}

// ---- PULL-PLAN-PENDING-STRANDED: a due PENDING row on a live IPO whose last attempt never advances.
// The walk takes it first on every wake and puts it back unrecorded (a dropped write), so
// nothing else reports it: pull_plan_stuck_reclaim reads only NOT_AVAILABLE_YET and
// CHECK_FAILED. Predicate: isStrandedPendingRow (scripts/lib/field-plan-slot.mjs).
async function checkS_pullPlanPendingStranded() {
  const title = 'due PENDING plan rows on live IPOs are being recorded (last attempt advances)';
  const now = new Date();
  let rows;
  try {
    const candidates = await q(
      `SELECT p.id, p.ipo_id AS "ipoId", i.slug, i.status AS "ipoStatus",
              p.table_name AS "tableName", p.row_key AS "rowKey", p.field_name AS "fieldName",
              p.state, p.attempts, p.claimed_at AS "claimedAt", p.created_at AS "createdAt",
              p.next_due_at AS "nextDueAt", p.last_attempt_at AS "lastAttemptAt", p.reason_code AS "reasonCode"
         FROM ipo_field_plan p
         JOIN ipos i ON i.id = p.ipo_id AND i.hidden_at IS NULL
        WHERE p.state = 'PENDING' AND p.claimed_at IS NULL AND i.status::text = ANY($1::text[])`,
      [LIVE_IPO_STATUSES]
    );
    rows = candidates.filter((row) => isStrandedPendingRow(row, now));
  } catch (e) {
    record('pull_plan_pending_stranded', title, 'UNVERIFIABLE', `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  for (const row of rows) {
    notify('pull_plan_pending_stranded', 'P2', `${row.slug}:${row.tableName}.${row.fieldName}:${row.id}`,
      'due PENDING plan row on a live IPO whose last attempt has not advanced for 2+ slots: the walk takes it and records nothing (dropped write) or never reaches it',
      `ipoStatus=${row.ipoStatus} rowKey='${row.rowKey ?? ''}' reason=${row.reasonCode ?? 'null'} attempts=${row.attempts} lastAttemptAt=${row.lastAttemptAt ?? 'null'}`);
  }
  const byField = {};
  for (const row of rows) (byField[`${row.tableName}.${row.fieldName}`] ??= []).push(row.slug);
  record('pull_plan_pending_stranded', `${rows.length} stranded PENDING plan row(s) on live IPOs`,
    rows.length === 0 ? 'PASS' : 'FAIL',
    `0 expected; found ${rows.length}` +
      (rows.length ? ` (by field: ${Object.entries(byField).slice(0, MAX_OFFENDERS).map(([f, s]) => `${f}=${s.length} [${s.slice(0, 3).join(', ')}]`).join('; ')})` : ''));
}

// ---- item 6 / F-161: PULL-DOC-NAY-WITH-OFFER-DOC -- a DOC-ranked plan row whose rank-1 answer was
// NOT_AVAILABLE_YET ("no document yet") although the IPO already held a COMPLETED offer document
// (RHP / DRHP / PROSPECTUS / PRICE_BAND_AD) extracted BEFORE that attempt. The DOC fetcher's
// documentType family held only PRICE_BAND_AD for price-band fields, so every SME IPO (no price-band
// ad at all) answered "not yet" forever: 984 staging rows on 23 IPOs, hidden for weeks because the
// state looks like an honest wait. Keyed on the recorded cause, not the state, so a row that a
// lower rank later SUPPLIED provisionally still counts (rank 1 is meant to reclaim it).
async function checkPullDocNayWithOfferDoc() {
  const title = 'no DOC-ranked plan row says "no document yet" while its IPO holds an extracted offer document';
  let rows;
  try {
    rows = await q(
      `SELECT i.slug, p.table_name AS "tableName", p.field_name AS "fieldName", p.state::text AS state
         FROM ipo_field_plan p
         JOIN ipos i ON i.id = p.ipo_id AND i.hidden_at IS NULL
        WHERE p.rank1_source = 'DOC'
          AND left(p.cause, 27) = 'rank1:DOC:NOT_AVAILABLE_YET'
          AND EXISTS (SELECT 1 FROM documents d
                       WHERE d.ipo_id = p.ipo_id
                         AND d.extraction_status = 'COMPLETED'
                         AND d.is_active IS NOT FALSE
                         AND d.type IN ('RHP', 'DRHP', 'PROSPECTUS', 'PRICE_BAND_AD')
                         AND d.extracted_at IS NOT NULL
                         AND p.last_attempt_at > d.extracted_at)`
    );
  } catch (e) {
    record('pull_doc_nay_with_offer_doc', title, 'UNVERIFIABLE', `ipo_field_plan/documents not readable: ${e.message}`);
    return;
  }
  const byIpo = new Map();
  for (const r of rows) byIpo.set(r.slug, (byIpo.get(r.slug) ?? 0) + 1);
  const ipos = [...byIpo.entries()].sort((a, b) => b[1] - a[1]);
  for (const [slug, n] of ipos.slice(0, MAX_OFFENDERS)) {
    notify('pull_doc_nay_with_offer_doc', 'P2', slug, 'DOC rank answered "no document yet" after the offer document was extracted',
      `${n} plan row(s), e.g. ${rows.filter((r) => r.slug === slug).slice(0, 3).map((r) => `${r.tableName}.${r.fieldName}`).join(', ')}`);
  }
  record('pull_doc_nay_with_offer_doc', title, rows.length === 0 ? 'PASS' : 'FAIL',
    `0 expected; found ${rows.length} row(s) on ${ipos.length} IPO(s)` +
      (ipos.length ? ` (${ipos.slice(0, MAX_OFFENDERS).map(([s, n]) => `${s}=${n}`).join('; ')})` : ''));
}

// ---- item 37 (OD-164, spec 2.5.6): the five document-yield / every-source checks. The predicates and
// read-only SELECTs live in scripts/lib/doc-yield-checks.mjs (tested by scripts/tests/audit-detection-floor.test.mjs).
// Answer states read: SUPPLIED / NOT_PRINTED / NOT_AVAILABLE_YET / CHECK_FAILED / FAILED / no row --
// each evaluator's header says what each counts as. A read error is UNVERIFIABLE, never PASS.
function readJsonConfig(...parts) {
  return JSON.parse(readFileSync(join(REPO_ROOT, ...parts), 'utf8'));
}

// Returns { status, detail } for the caller's literal record('<id>', ...) call (the registry test greps for it).
async function runYieldCheck(id, title, severity, collect) {
  let res;
  try {
    res = await collect();
  } catch (e) {
    return { status: 'UNVERIFIABLE', detail: `source tables or config not readable: ${e.message}` };
  }
  for (const l of res.labels.slice(0, MAX_OFFENDERS)) notify(id, severity, l.split(' ')[0], title, l);
  return { status: res.status, detail: res.detail + (res.labels.length ? `: ${res.labels.slice(0, MAX_OFFENDERS).join('; ')}` : '') };
}

const FIELD_MANIFEST_PATH = ['scraper', 'config', 'field-manifest.json'];

async function checkDocYieldPerDocument() {
  const title = 'every COMPLETED offer document delivers at least its floor share of the fields its type gives';
  const r = await runYieldCheck('doc_yield_per_document', title, 'P1', () => runDocYieldPerDocument(q, readJsonConfig(...FIELD_MANIFEST_PATH)));
  record('doc_yield_per_document', title, r.status, r.detail);
}

async function checkDocRank1UnansweredWithOfferDoc() {
  const title = 'no rank-1 DOC plan row stays unanswered (CHECK_FAILED / no document provenance) while its IPO holds a COMPLETED family document';
  const r = await runYieldCheck('doc_rank1_unanswered_with_offer_doc', title, 'P2', () => runDocRank1Unanswered(q, readJsonConfig(...FIELD_MANIFEST_PATH)));
  record('doc_rank1_unanswered_with_offer_doc', title, r.status, r.detail);
}

async function checkWitnessMissingOnStoredValue() {
  const title = 'every stored value that other listed sources could answer carries its recorded witnesses';
  const r = await runYieldCheck('witness_missing_on_stored_value', title, 'P2', () => runWitnessMissing(q, readJsonConfig(...FIELD_MANIFEST_PATH)));
  record('witness_missing_on_stored_value', title, r.status, r.detail);
}

async function checkListedSourceNeverAsked() {
  const title = 'every source a field lists at rank 2 or 3 is mapped and asked (extends the #884 coverage-gap baseline)';
  const r = await runYieldCheck('listed_source_never_asked', title, 'P2',
    () => runListedSourceNeverAsked(q, readJsonConfig('scraper', 'config', 'manifest-rank-coverage-gaps.baseline.json').gaps ?? []));
  record('listed_source_never_asked', title, r.status, r.detail);
}

async function checkOcrAmountMagnitude() {
  const title = 'no OCR-read amount differs from a text or exchange value by a power of ten';
  const r = await runYieldCheck('ocr_amount_magnitude', title, 'P1', () => runOcrAmountMagnitude(q, readJsonConfig(...FIELD_MANIFEST_PATH)));
  record('ocr_amount_magnitude', title, r.status, r.detail);
}

// ---- D52 / OD-262: stored Chittorgarh values in document-only columns may only go down ----
async function checkD_documentOnlyChittorgarh() {
  const id = 'd_chittorgarh_in_document_only';
  const title = 'the count of Chittorgarh values stored in document-only columns does not grow (D52)';
  const previous = readPreviousState()[id];
  // Carried first, so an unreadable night never resets the baseline.
  if (typeof previous === 'number') extraState[id] = previous;
  try {
    const rule = readJsonConfig('scraper', 'config', 'document-only-columns.json');
    const refusalServed = isAncestorLocal(REFUSAL_COMMIT, await fetchServedSha(BASE_URL));
    const verdict = judgeDocumentOnlyChittorgarh(await q(CHITTORGARH_STORED_SQL), rule, previous, { refusalServed });
    if (verdict.lowest === undefined) delete extraState[id];
    else extraState[id] = verdict.lowest;
    if (verdict.status === 'FAIL') notify(id, 'P1', 'aggregate', 'Chittorgarh values in document-only columns grew', verdict.detail);
    record('d_chittorgarh_in_document_only', title, verdict.status, verdict.detail);
  } catch (e) {
    record('d_chittorgarh_in_document_only', title, 'UNVERIFIABLE', `read failed: ${e.message}`);
  }
}

// ---- (S) item 3 slice S4: PULL-OVERRIDES -- every active field_source_overrides row still holds
async function checkS_pullOverrides() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'scraper', 'config', 'field-manifest.json'), 'utf8'));
  } catch (e) {
    record('pull_overrides', 'every active field_source_overrides row is unexpired-and-flagged and still valid', 'UNVERIFIABLE',
      `field-manifest.json not readable: ${e.message}`);
    return;
  }
  let rows;
  try {
    rows = await q(
      `SELECT id, table_name AS "tableName", field_name AS "fieldName", ipo_id AS "ipoId",
              rank1_source AS "rank1Source", rank2_source AS "rank2Source", rank3_source AS "rank3Source",
              reason, set_by AS "setBy", expires_at AS "expiresAt"
         FROM field_source_overrides
        WHERE expired_at IS NULL`
    );
  } catch (e) {
    // S4's central safety property: a database with no field_source_overrides table (prod, before
    // this slice's migration ships there) is "layer 2 not migrated here yet" -- a benign PASS, never
    // UNVERIFIABLE/FAIL. Any OTHER read failure (a real outage) is still reported UNVERIFIABLE.
    if (e.code === '42P01') {
      record('pull_overrides', 'every active field_source_overrides row is unexpired-and-flagged and still valid', 'PASS',
        'field_source_overrides table does not exist on this database -- layer 2 not migrated here yet.');
      return;
    }
    record('pull_overrides', 'every active field_source_overrides row is unexpired-and-flagged and still valid', 'UNVERIFIABLE',
      `field_source_overrides not readable: ${e.message}`);
    return;
  }
  const now = new Date();
  const offenders = [];
  const active = [];
  for (const row of rows) {
    const { violation, stillTimeActive } = checkOverrideRow(row, now, (candidate) =>
      validateOverrideRankSet(manifest, candidate.table, candidate.column, candidate.ranks)
    );
    if (stillTimeActive) active.push(row);
    if (violation) {
      offenders.push(violation);
      notify('pull_overrides', 'P2', `${row.tableName}.${row.fieldName}`, 'field_source_overrides row invalid or unflagged-expired', violation);
    }
  }
  const activeList = active
    .map((r) => `${r.id}:${r.tableName}.${r.fieldName}:ipo=${r.ipoId ?? '(all)'}:expiresAt=${new Date(r.expiresAt).toISOString()}`)
    .join('; ');
  record('pull_overrides', `${rows.length} non-administratively-expired override row(s), ${active.length} still time-active`,
    offenders.length === 0 ? 'PASS' : 'FAIL',
    (offenders.length === 0
      ? `0 violations. Active overrides: ${activeList || '(none)'}`
      : `${offenders.length} violation(s): ${offenders.slice(0, MAX_OFFENDERS).join('; ')}`));
}

async function checkNotApplicableDocuments() {
  let result;
  try {
    result = await collectNotApplicableDocuments(q);
  } catch (e) {
    record('not_applicable_documents_named', NOT_APPLICABLE_CHECK_NAME, 'UNVERIFIABLE',
      `documents not readable: ${e.message}`);
    return;
  }
  record('not_applicable_documents_named', NOT_APPLICABLE_CHECK_NAME, result.status, result.detail);
}




async function checkS_pullPlanOrigin() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'scraper', 'config', 'field-manifest.json'), 'utf8'));
  } catch (e) {
    record('pull_plan_origin', 'current-version plan rows record which policy layer chose their ranks',
      'UNVERIFIABLE', `field-manifest.json not readable: ${e.message}`);
    return;
  }
  let rows;
  try {
    rows = await q(
      `SELECT i.slug, p.table_name AS "tableName", p.field_name AS "fieldName", p.state::text AS state
         FROM ipo_field_plan p
         JOIN ipos i ON i.id = p.ipo_id AND i.hidden_at IS NULL
        WHERE p.manifest_version = $1
          AND p.state NOT IN ('EXHAUSTED')
          AND p.policy_origin IS NULL
        ORDER BY i.slug, p.table_name, p.field_name`,
      [manifest.version]
    );
  } catch (e) {
    record('pull_plan_origin', 'current-version plan rows record which policy layer chose their ranks',
      'UNVERIFIABLE', `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  for (const r of rows.slice(0, FINDINGS_MAX_ROWS_PER_CHECK)) {
    notify('pull_plan_origin', 'P2', `${r.slug}:${r.tableName}.${r.fieldName}`,
      'plan row at the current manifest version carries no policy_origin', `state=${r.state}`);
  }
  record('pull_plan_origin', 'current-version plan rows record which policy layer chose their ranks',
    rows.length === 0 ? 'PASS' : 'FAIL',
    rows.length === 0
      ? `0 row(s) at manifestVersion=${manifest.version} lack policy_origin`
      : `${rows.length} row(s) at manifestVersion=${manifest.version} lack policy_origin: ${rows.slice(0, MAX_OFFENDERS).map((r) => `${r.slug}:${r.tableName}.${r.fieldName}`).join('; ')}`);
}

async function checkS_pullAdmin() {
  // §2.7's guard: the walk may skip a field because an admin protected it. If
  // the plan says "skipped for admin" and no live protection row exists, the
  // field is being withheld for a reason that is no longer true -- a silent
  // freeze rather than a recorded decision.
  let rows;
  try {
    rows = await q(
      `SELECT i.slug, p.table_name AS "tableName", p.field_name AS "fieldName",
              coalesce(p.reason_code, '(none)') AS "reasonCode"
         FROM ipo_field_plan p
         JOIN ipos i ON i.id = p.ipo_id
         LEFT JOIN field_protection_metadata f
                ON f.ipo_id = p.ipo_id
               AND f.table_name = p.table_name
               AND f.field_name = p.field_name
               AND f.is_protected = true
        WHERE p.reason_code = 'ADMIN_PROTECTED'
          AND f.id IS NULL
          AND i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('${LIVE_STATUSES.join("','")}')
        ORDER BY i.slug`
    );
  } catch (e) {
    record('pull_admin', 'fields skipped for admin reasons with no live protection row', 'UNVERIFIABLE',
      `ipo_field_plan/field_protection_metadata not readable: ${e.message}`);
    return;
  }
  for (const r of rows) {
    notify('pull_admin', 'P2', `${r.slug}:${r.tableName}.${r.fieldName}`,
      'field skipped as admin-protected but no live protection row exists', `reason=${r.reasonCode}`);
  }
  record('pull_admin', 'fields skipped for admin reasons with no live protection row',
    rows.length === 0 ? 'PASS' : 'FAIL',
    rows.length === 0
      ? '0 admin-skipped field(s) without a live protection row'
      : `${rows.length}: ${rows.slice(0, MAX_OFFENDERS).map((r) => `${r.slug}:${r.tableName}.${r.fieldName}`).join('; ')}`);
}


// PULL-NOOP: writes per cycle over fields re-asked per cycle. The class it
// catches is verification that REWRITES unchanged values -- a healthy-looking
// write rate that is entirely churn, and a provenance trail that buries the one
// real change in it (design §2.5.2).
//
// The threshold is stated as a RECOMMENDATION, not a measured number, per
// OD-18. The check reports the ratio and its parts every night; the first weeks
// of that output are what should replace 5% with something measured. A number
// typed here today would be a guess wearing a threshold's clothes.
const PULL_NOOP_RECOMMENDED_CEILING = 0.05;

async function checkS_pullNoop() {
  const title = 'writes per cycle over fields re-asked per cycle';
  let reasked, newDocuments, touched;
  try {
    [{ reasked, newDocuments }] = await q(
      `SELECT
         (SELECT count(*) FROM ipo_field_plan
           WHERE last_attempt_at > now() - interval '24 hours')::int AS "reasked",
         (SELECT count(*) FROM documents
           WHERE created_at > now() - interval '24 hours')::int AS "newDocuments"`
    );
    // Per-row facts, classified in JS (scripts/lib/pull-write-noop-checks.mjs) so the verdict is testable.
    // hasReceipt: a stored document of this IPO was re-read (receipts created in the window).
    // answersRound: this IPO's OD-163 answers-only round finished in the window.
    touched = await q(
      `SELECT fs.previous_value AS "previousValue", fs.previous_source::text AS "previousSource",
              fs.source::text AS "source",
              EXISTS (SELECT 1 FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
                       WHERE d.ipo_id = fs.ipo_id AND r.created_at > now() - interval '24 hours') AS "hasReceipt",
              EXISTS (SELECT 1 FROM ipos i WHERE i.id = fs.ipo_id AND i.hidden_at IS NULL
                       AND i.answers_round_at > now() - interval '24 hours') AS "answersRound"
         FROM field_sources fs
        WHERE fs.updated_at > now() - interval '24 hours'`
    );
  } catch (e) {
    record('pull_noop', title, 'UNVERIFIABLE',
      `ipo_field_plan/field_sources/documents not readable: ${e.message}`);
    return;
  }
  if (reasked === 0) {
    // No re-asks means no denominator. A 0/0 ratio is not a healthy zero.
    record('pull_noop', title, 'UNVERIFIABLE',
      'no field was re-asked in the last 24h — nothing to measure (a walk that did not run is not a quiet walk)');
    return;
  }
  const c = classifyNoopWrites(touched);
  const ratio = c.unexplained / reasked;
  const detail = `${c.unexplained} unexplained real change(s) / ${reasked} re-ask(s) = ${(ratio * 100).toFixed(1)}%`
    + ` (${c.touched} row(s) touched, ${c.realChanges} real change(s), ${c.exemptedReread} on re-read IPOs,`
    + ` ${c.exemptedAnswers} on answers-round IPOs), ${newDocuments} new document(s) in the same window`;
  // A high ratio is only suspicious WITHOUT a document arrival: new documents are exactly when
  // legitimate rewriting happens.
  if (ratio > PULL_NOOP_RECOMMENDED_CEILING && newDocuments === 0) {
    notify('pull_noop', 'P2', 'cycle', 'real changes high with no document or answers-round cause', detail);
    record('pull_noop', title, 'FAIL',
      `${detail} — above the RECOMMENDED ${(PULL_NOOP_RECOMMENDED_CEILING * 100).toFixed(0)}% ceiling with no document arrival to explain it (threshold is a recommendation per OD-18, not a measured number)`);
    return;
  }
  record('pull_noop', title, 'PASS', detail);
}


// E1-SOURCE: the nine E-1 (class T) fields are the exchange's to state -- open,
// close, listing, allotment, refund and credit dates, status, exchanges. A
// document may PRINT an intended date; only the exchange's own page says what
// it IS. So no E-1 field may ever carry a document-path source.
//
// It asserts the OUTCOME, not the declared intent: the manifest can say DOC is
// not capable for these fields, and that is a claim; this reads what actually
// landed in field_sources.
//
// field_sources.field_name is camelCase (`openDate`, not `open_date`) -- a
// snake_case filter here returns a silent empty result and passes for the
// wrong reason, which is a mistake this repository has made before.
const E1_DOCUMENT_SOURCES = ['DRHP', 'DOC'];

async function checkS_e1Source() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'scraper', 'config', 'field-manifest.json'), 'utf8'));
  } catch (e) {
    record('e1_source', 'no E-1 (exchange-stated) field is written by the document path', 'UNVERIFIABLE',
      `field-manifest.json not readable: ${e.message}`);
    return;
  }
  const toCamel = columnToCamelCase;
  const e1 = Object.entries(manifest.fields)
    .filter(([, v]) => v.class === 'T')
    .map(([k]) => {
      const [table, ...rest] = k.split('.');
      return { table, column: toCamel(rest.join('.')) };
    });
  if (e1.length === 0) {
    record('e1_source', 'no E-1 (exchange-stated) field is written by the document path', 'UNVERIFIABLE',
      'the manifest declares no class-T field — the population this check guards is empty, which is not a pass');
    return;
  }
  let rows;
  try {
    rows = await q(
      `SELECT i.slug, f.table_name AS "tableName", f.field_name AS "fieldName", f.source::text AS source
         FROM field_sources f
         JOIN ipos i ON i.id = f.ipo_id AND i.hidden_at IS NULL
        WHERE (f.table_name, f.field_name) IN (${e1.map((_, n) => `($${n * 2 + 1}, $${n * 2 + 2})`).join(', ')})
          AND f.source::text = ANY($${e1.length * 2 + 1})
        ORDER BY i.slug`,
      [...e1.flatMap((f) => [f.table, f.column]), E1_DOCUMENT_SOURCES]
    );
  } catch (e) {
    record('e1_source', 'no E-1 (exchange-stated) field is written by the document path', 'UNVERIFIABLE',
      `field_sources not readable: ${e.message}`);
    return;
  }
  for (const r of rows) {
    notify('e1_source', 'P1', `${r.slug}:${r.tableName}.${r.fieldName}`,
      'E-1 field written by the document path', `source=${r.source} — only the exchange states this field`);
  }
  record('e1_source', 'no E-1 (exchange-stated) field is written by the document path',
    rows.length === 0 ? 'PASS' : 'FAIL',
    rows.length === 0
      ? `0 of ${e1.length} E-1 field(s) carry a document source`
      : `${rows.length} E-1 write(s) from a document source: ${rows.slice(0, MAX_OFFENDERS).map((r) => `${r.slug}:${r.tableName}.${r.fieldName}=${r.source}`).join('; ')}`);
}


// PULL-PLAN: does each IPO carry the plan rows the manifest says it should?
// The class it catches is a whole IPO quietly under-planned -- fields that were
// never scheduled to be asked at all, which no per-row check can see because
// the row does not exist. Measured while writing this: plan rows per IPO on
// staging range from 4 to 190 across 78 IPOs.
//
// The expected count is NOT a constant. The manifest's `na` array lists the
// offering types each field does not apply to, so a RIGHTS issue legitimately
// carries fewer rows than a MAINBOARD IPO. Comparing against a flat 190 would
// fail every non-ordinary offering for being correct.
async function checkS_pullPlan() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'scraper', 'config', 'field-manifest.json'), 'utf8'));
  } catch (e) {
    record('pull_plan', 'each live IPO carries the plan rows its offering type calls for', 'UNVERIFIABLE',
      `field-manifest.json not readable: ${e.message}`);
    return;
  }
  const entries = Object.entries(manifest.fields);
  const expectedFor = (offeringType) =>
    entries.filter(([, v]) => !(v.na || []).includes(offeringType)).length;

  let rows;
  try {
    rows = await q(
      `SELECT i.slug, i.offering_type::text AS "offeringType", count(p.id)::int AS "planRows"
         FROM ipos i
         LEFT JOIN ipo_field_plan p ON p.ipo_id = i.id
        WHERE i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('${LIVE_STATUSES.join("','")}')
        GROUP BY i.slug, i.offering_type
        ORDER BY i.slug`
    );
  } catch (e) {
    record('pull_plan', 'each live IPO carries the plan rows its offering type calls for', 'UNVERIFIABLE',
      `ipos/ipo_field_plan not readable: ${e.message}`);
    return;
  }
  if (rows.length === 0) {
    record('pull_plan', 'each live IPO carries the plan rows its offering type calls for', 'UNVERIFIABLE',
      'no live IPO to measure — an empty population is not a clean plan');
    return;
  }
  const short = [];
  for (const r of rows) {
    const expected = expectedFor(r.offeringType);
    if (r.planRows < expected) {
      short.push(`${r.slug}(${r.offeringType}) ${r.planRows}/${expected}`);
      notify('pull_plan', 'P2', r.slug, 'IPO carries fewer plan rows than its offering type calls for',
        `${r.planRows} of ${expected} expected for ${r.offeringType}`);
    }
  }
  record('pull_plan', 'each live IPO carries the plan rows its offering type calls for',
    short.length === 0 ? 'PASS' : 'FAIL',
    short.length === 0
      ? `${rows.length} live IPO(s) all carry a full plan for their offering type`
      : `${short.length} of ${rows.length} live IPO(s) under-planned: ${short.slice(0, MAX_OFFENDERS).join('; ')}`);
}


// PULL-WRITE: a plan row marked SUPPLIED asserts that a value was written. If
// no field_sources row exists for that (ipo, table, field), the plan is
// claiming a success that never landed -- the worst shape in the loop, because
// every downstream reading treats SUPPLIED as settled and stops asking.
//
// field_sources.field_name is camelCase while ipo_field_plan.field_name is
// snake_case, so the join has to convert. A direct equality join returns zero
// rows and this check would report a clean PASS over an empty comparison.
async function checkS_pullWrite() {
  let planRows, writeRows;
  try {
    planRows = await q(
      `SELECT p.ipo_id AS "ipoId", i.slug, p.table_name AS "tableName", p.row_key AS "rowKey",
              p.field_name AS "fieldName", p.chosen_source::text AS "chosenSource", p.answers
         FROM ipo_field_plan p
         JOIN ipos i ON i.id = p.ipo_id
        WHERE p.state = 'SUPPLIED'
          AND i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('${LIVE_STATUSES.join("','")}')`
    );
    writeRows = await q(
      `SELECT ipo_id AS "ipoId", table_name AS "tableName", row_key AS "rowKey", field_name AS "fieldName" FROM field_sources`
    );
  } catch (e) {
    record('pull_write', 'every SUPPLIED plan row has a matching field_sources write', 'UNVERIFIABLE',
      `ipo_field_plan/field_sources not readable: ${e.message}`);
    return;
  }
  // Compared PER ipo + row_key + field (field_sources.field_name is camelCase, the plan's is
  // snake_case; the conversion lives in the lib where it is visible). A SUPPLIED row with no write
  // of its own passes only when the value is already stored and an answer credited it or equals it.
  const written = new Set(writeRows.map((w) => `${w.ipoId}|${w.tableName}|${w.rowKey}|${w.fieldName}`));
  const { missing, credited } = await evaluatePullWrite(planRows, written, q);

  for (const r of missing.slice(0, FINDINGS_MAX_ROWS_PER_CHECK)) {
    notify('pull_write', 'P1', `${r.slug}:${r.tableName}.${r.fieldName}`,
      'plan row says SUPPLIED but no field_sources write exists and the value is not stored',
      `chosenSource=${r.chosenSource || '(none)'}, ${r.why} — the loop will never re-ask this field`);
  }
  record('pull_write', 'every SUPPLIED plan row has a matching field_sources write',
    missing.length === 0 ? 'PASS' : 'FAIL',
    missing.length === 0
      ? `0 of ${planRows.length} SUPPLIED row(s) lack a write (${credited} credited with the value already stored)`
      : `${missing.length} of ${planRows.length} SUPPLIED row(s) with no write: ${missing.slice(0, MAX_OFFENDERS).map((r) => `${r.slug}:${r.tableName}.${r.fieldName}`).join('; ')}`);
}


// PULL-NOBLANK (item 10, OD-42, design §2.6/§4): "fields that went from a value to absent
// this slot" -- the guard on §2.6 ("A value we could not re-source is kept and marked stale,
// never blanked"). Population: field_sources rows updated in the window whose previous_value
// was non-blank -- i.e. a re-ask that HAD something to compare against -- scoped to
// row_key='' (the singleton parent tables: ipos, ipo_details, financial_data,
// anchor_investors). A row-keyed child table's blanking needs a per-row-key match this check
// does not attempt, and a blanking done with no field_sources row at all (bypassing the
// writer entirely) is likewise outside this reading -- both stated in the detail line, never
// silently folded into a clean PASS.
//
// Column resolution reads information_schema per table (GENERIC OVER COLUMNS, same shape as
// #654's provenance-parent-not-null fix): a field_sources.field_name with no matching column
// (as-is or snake_cased) is UNRESOLVABLE, counted and named, never silently dropped.
const PULL_NOBLANK_WINDOW_HOURS = 24;

// PULL-FROZEN (§4, guard on §2.5; OD-91, item 6): SUPPLIED plan rows whose chosen document is
// outranked by a COMPLETED document whose own receipt has the field. Logic + probes live in
// scripts/lib/pull-frozen-checks.mjs (one precedence definition, scraper/config/document-precedence.json).
async function checkPullFrozen() {
  const title = 'SUPPLIED rows whose chosen document is outranked by a receipted COMPLETED document';
  let res;
  try {
    res = await collectPullFrozen(q);
  } catch (e) {
    record('pull_frozen', title, 'UNVERIFIABLE', `pull_frozen query failed: ${e.message}`);
    return;
  }
  for (const o of res.offenders.slice(0, FINDINGS_MAX_ROWS_PER_CHECK)) {
    notify('pull_frozen', 'P2', o.split(':')[0], 'plan row frozen on an outranked document -- the §2.5 guard', o);
  }
  record('pull_frozen', title, res.status, res.detail);
}

async function checkS_pullNoblank() {
  const title = 'fields that went from a value to absent this slot';
  let fsRows;
  try {
    fsRows = await q(
      `SELECT fs.ipo_id AS "ipoId", i.slug, fs.table_name AS "tableName",
              fs.field_name AS "fieldName", fs.previous_value AS "previousValue"
         FROM field_sources fs
         JOIN ipos i ON i.id = fs.ipo_id AND i.hidden_at IS NULL
        WHERE fs.updated_at > now() - interval '${PULL_NOBLANK_WINDOW_HOURS} hours'
          AND fs.row_key = ''`
    );
  } catch (e) {
    record('pull_noblank', title, 'UNVERIFIABLE', `field_sources not readable: ${e.message}`);
    return;
  }
  const scopeNote = "row_key='' scope; a blanking with no field_sources row at all is outside this reading";
  const { checked, offenders, unresolvable } = await evaluatePullNoblank(fsRows, q);
  if (checked.length === 0) {
    record('pull_noblank', title, 'PASS',
      `0 field_sources row(s) in the last ${PULL_NOBLANK_WINDOW_HOURS}h carried a non-empty previous_value to check (${scopeNote})`);
    return;
  }

  for (const o of offenders.slice(0, FINDINGS_MAX_ROWS_PER_CHECK)) {
    notify('pull_noblank', 'P1', `${o.slug}:${o.table}.${o.field}`,
      'field went from a value to absent this slot -- the §2.6 guard', `previousValue=${o.previousValue}`);
  }
  const unresolvedNote = unresolvable.length
    ? `; ${unresolvable.length} unresolvable: ${[...new Set(unresolvable)].slice(0, MAX_OFFENDERS).join('; ')}`
    : '';
  const detail = `0 expected; found ${offenders.length} of ${checked.length} checked row(s)${unresolvedNote} (${scopeNote})`;
  record('pull_noblank', title, offenders.length === 0 ? 'PASS' : 'FAIL',
    (offenders.length ? `${offenders.slice(0, MAX_OFFENDERS).map((o) => `${o.slug}:${o.table}.${o.field}`).join('; ')} — ` : '') + detail);
}


// M-INCOMPLETE-PAGES-UNRETRIED (OD-55 lane B): when the 2-hour hung-process
// ceiling stops a document read part-way, the ledger row names the pages it
// never got to. Nothing watches whether those pages are ever read, and unlike
// m_extraction_stuck the document does NOT look stuck -- it looks finished.
//
// The spec insists the two outcomes are never folded together, because they
// need opposite actions:
//   PDF still retained  -> a retry can still be scheduled
//   PDF already purged  -> a permanent data gap to report, not a retry
// CORPUS-SHAPE (item 10, docs/design/data-sourcing-pull-model.md §4.5): per
// source, does the live page behind each HTML fixture still carry the LABELS
// its extractor keys on? Values are excluded on purpose — they are supposed to
// change; a label that disappears is a field about to stop extracting.
//
// Measured 2026-09-22 on origin/main: the corpus holds 11 HTML fixtures and
// ZERO of them carry a .meta.json, so none has a fetchable sourceUrl (all 11
// are grandfathered in config/fixture-provenance-baseline.json). This check
// therefore records UNVERIFIABLE today, NOT pass — it has measured nothing,
// and saying "every live page still matches" would be a claim it cannot make.
// It goes green on its own the moment a fixture is attributed through
// scripts/create-fixture-from-capture.mjs --source-url.
//
// Network: opt-in. The nightly floor runs it (CORPUS_SHAPE_FETCH unset =>
// fetch), CI does not (CORPUS_SHAPE_FETCH=0), so the PR gate never depends on
// a third-party site being up.
const CORPUS_SHAPE_FETCH = process.env.CORPUS_SHAPE_FETCH !== '0';
const CORPUS_SHAPE_TIMEOUT_MS = Number(process.env.CORPUS_SHAPE_TIMEOUT_MS ?? 20000);
// Same courtesy pacing as the ipowatch oracle above: one page at a time, with
// a gap, against sites that owe us nothing.
const CORPUS_SHAPE_DELAY_MS = Number(process.env.CORPUS_SHAPE_DELAY_MS ?? 400);
const CORPUS_SHAPE_HEADERS = {
  'User-Agent': 'IPODhan-detection-floor-audit/1.0 (+https://ipodhan.com; fixture shape check, see scripts/lib/corpus-shape-checks.mjs)',
  Accept: 'text/html',
};

async function checkS_corpusShape() {
  const CHECK_NAME = 'live page behind each fixture still carries the labels its extractor keys on';
  let entries;
  try {
    entries = loadHtmlFixtureEntries(findFixtureFiles(REPO_ROOT));
  } catch (e) {
    record('corpus_shape', CHECK_NAME, 'UNVERIFIABLE', `fixture corpus not readable: ${e.message}`);
    return;
  }

  const { checkable, unattributable } = partitionFixtures(entries);
  const results_ = [];

  if (checkable.length > 0 && CORPUS_SHAPE_FETCH) {
    for (const entry of checkable) {
      const rel = toPosixPath(relative(REPO_ROOT, entry.file));
      const sourceUrl = entry.meta.sourceUrl;
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), CORPUS_SHAPE_TIMEOUT_MS);
        const res = await fetch(sourceUrl, { signal: ctrl.signal, headers: CORPUS_SHAPE_HEADERS })
          .finally(() => clearTimeout(t));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const liveHtml = await res.text();
        const diff = compareShape(
          extractShape(readFileSync(entry.file, 'utf8')),
          extractShape(liveHtml)
        );
        results_.push({ file: rel, sourceUrl, same: diff.same, movedLabels: diff.movedLabels });
        if (!diff.same) {
          notify('corpus_shape', 'P1', rel,
            'a label this fixture depends on is gone from its live page',
            `${sourceUrl}: label(s) moved: ${diff.movedLabels.join(', ')} — the extractor that keys on them will stop finding its value`);
        }
      } catch (e) {
        results_.push({ file: rel, sourceUrl, error: e.message });
      }
      await sleep(CORPUS_SHAPE_DELAY_MS);
    }
  } else if (checkable.length > 0) {
    record('corpus_shape', CHECK_NAME, 'UNVERIFIABLE',
      `${checkable.length} fixture(s) are checkable but CORPUS_SHAPE_FETCH=0 — no live page was fetched`);
    return;
  }

  const summary = summarizeCorpusShape({ checkable, unattributable, results: results_ });
  record('corpus_shape', CHECK_NAME, summary.status, summary.detail);
}

async function checkS_incompletePagesUnretried() {
  let rows;
  try {
    rows = await q(
      `SELECT i.slug, s.step_id AS "stepId", s.last_run_at AS "lastRunAt",
              jsonb_array_length(coalesce(s.evidence->'unreadPages', '[]'::jsonb))::int AS "unreadCount",
              (s.evidence->>'sha256') AS sha256
         FROM ipo_pipeline_steps s
         JOIN ipos i ON i.id = s.ipo_id AND i.hidden_at IS NULL
        WHERE jsonb_array_length(coalesce(s.evidence->'unreadPages', '[]'::jsonb)) > 0
        ORDER BY s.last_run_at DESC`
    );
  } catch (e) {
    record('m_incomplete_pages_unretried', 'documents stopped mid-read whose unread pages were never re-read',
      'UNVERIFIABLE', `ipo_pipeline_steps not readable: ${e.message}`);
    return;
  }
  if (rows.length === 0) {
    record('m_incomplete_pages_unretried', 'documents stopped mid-read whose unread pages were never re-read',
      'PASS', 'no ledger row carries a non-empty unreadPages array — the 2-hour ceiling has not cut a read short');
    return;
  }
  // Split by whether the bytes are still there, because the two need opposite
  // actions and folding them together loses the distinction the spec asks for.
  let retryable = 0, permanent = 0;
  for (const r of rows) {
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const stillRetained = r.lastRunAt && new Date(r.lastRunAt).getTime() > sevenDaysAgo;
    if (stillRetained) retryable++; else permanent++;
    notify('m_incomplete_pages_unretried', 'P1', `${r.slug}:${r.stepId}`,
      stillRetained ? 'document stopped mid-read, PDF still retained — a retry is still possible'
                    : 'document stopped mid-read, PDF purged — permanent data gap',
      `${r.unreadCount} unread page(s), sha256=${(r.sha256 || '(none)').slice(0, 12)}`);
  }
  record('m_incomplete_pages_unretried', 'documents stopped mid-read whose unread pages were never re-read',
    'FAIL',
    `${rows.length} document(s) with unread pages: ${retryable} still retryable (PDF within the seven-day window), ${permanent} permanent gap(s) — these need opposite actions and are counted separately`);
}

async function checkS_pullWalk() {
  let rows;
  try {
    rows = await q(
      `SELECT i.slug,
              count(*)::int AS planned,
              count(*) FILTER (WHERE p.last_attempt_at > now() - interval '36 hours')::int AS "walkedRecently"
         FROM ipos i
         JOIN ipo_field_plan p ON p.ipo_id = i.id
        WHERE i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('${LIVE_STATUSES.join("','")}')
        GROUP BY i.slug
        ORDER BY i.slug`
    );
  } catch (e) {
    record('pull_walk', 'every live IPO was walked in the last 36 hours', 'UNVERIFIABLE',
      `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  // The design's own guard: "phase-1 count >= 1". A walk that reports 0 of 0
  // walked is not a healthy walk, it is an empty population, and printing PASS
  // for it is how a dead loop reads as fine.
  if (rows.length === 0) {
    record('pull_walk', 'every live IPO was walked in the last 36 hours', 'UNVERIFIABLE',
      'no live IPO carries a plan row — the population is empty, which is not the same as a clean walk');
    return;
  }
  const stale = rows.filter((r) => r.walkedRecently === 0);
  for (const r of stale) {
    notify('pull_walk', 'P2', r.slug, 'live IPO not walked in 36h', `${r.planned} planned field(s), 0 attempted recently`);
  }
  record('pull_walk', 'every live IPO was walked in the last 36 hours',
    stale.length === 0 ? 'PASS' : 'FAIL',
    stale.length === 0
      ? `${rows.length} of ${rows.length} live IPO(s) walked within 36h`
      : `${stale.length} of ${rows.length} live IPO(s) NOT walked in 36h: ${stale.slice(0, MAX_OFFENDERS).map((r) => r.slug).join(', ')}`);
}

async function checkS_pullType() {
  // The rank half of this design id is already covered by pull_plan_rank. What
  // that check cannot see is an IPO whose TYPE is unknown: `ipoTypeKey` needs a
  // segment, so a null segment means every rank it resolved was resolved for a
  // guessed type. That is the half this check owns.
  let rows;
  try {
    rows = await q(
      `SELECT i.slug, i.status::text AS status, count(p.id)::int AS "planRows"
         FROM ipos i
         LEFT JOIN ipo_field_plan p ON p.ipo_id = i.id
        WHERE i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('${LIVE_STATUSES.join("','")}')
          AND i.segment IS NULL
        GROUP BY i.slug, i.status
        ORDER BY i.slug`
    );
  } catch (e) {
    record('pull_type', 'live IPOs whose segment is null, so their plan ranks were resolved for a guessed type',
      'UNVERIFIABLE', `ipos/ipo_field_plan not readable: ${e.message}`);
    return;
  }
  for (const r of rows) {
    notify('pull_type', 'P2', r.slug, 'live IPO has a null segment', `${r.status}, ${r.planRows} plan row(s) resolved without a type`);
  }
  record('pull_type', 'live IPOs whose segment is null, so their plan ranks were resolved for a guessed type',
    rows.length === 0 ? 'PASS' : 'FAIL',
    rows.length === 0
      ? '0 live IPO(s) with a null segment'
      : `${rows.length} live IPO(s) with a null segment: ${rows.slice(0, MAX_OFFENDERS).map((r) => `${r.slug}(${r.planRows} rows)`).join('; ')}`);
}

// ---------------------------------------------------------------------------
// Item 10: PULL-YIELD / PULL-EXHAUST / PULL-EXCUSED.
//
// These three read `ipo_field_plan` directly and report what the walk is
// actually achieving. They were specified in design §4 and parked in
// `notCoveredByThisManifest` until a record() call landed; this is that call.
//
// Measured on staging 2026-09-20 while writing them, which is why the yield
// check reports a ratio AND its parts: 14,082 plan rows held 102 SUPPLIED
// (0.7%), 7,101 NOT_AVAILABLE_YET and 6,843 CHECK_FAILED. A check that printed
// only "yield is low" would have said nothing a reader could act on.

// §4 rule 1: a ratio whose denominator moved more than 5% overnight is
// UNVERIFIABLE, never PASS. The previous denominator comes from the audit's own
// state file, the same mechanism the other delta-aware checks use.
const PULL_YIELD_DENOMINATOR_DRIFT = 0.05;

async function checkS_pullYield() {
  let rows;
  try {
    rows = await q(
      `SELECT p.state::text AS state, count(*)::int AS n
         FROM ipo_field_plan p
         JOIN ipos i ON i.id = p.ipo_id
        WHERE i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('${LIVE_STATUSES.join("','")}')
        GROUP BY 1`
    );
  } catch (e) {
    record('pull_yield', 'share of planned fields the walk has supplied', 'UNVERIFIABLE',
      `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  const by = Object.fromEntries(rows.map((r) => [r.state, r.n]));
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (total === 0) {
    // A zero denominator is not a pass. Nothing was planned, so nothing can be
    // measured -- exactly the shape §4 rule 1 exists to stop reading as green.
    record('pull_yield', 'share of planned fields the walk has supplied', 'UNVERIFIABLE',
      'no plan rows for live IPOs — nothing to measure (a zero yield from an empty plan is not a failing yield)');
    return;
  }

  const prev = readPreviousState()['pull_yield_denominator'];
  if (typeof prev === 'number' && prev > 0) {
    const drift = Math.abs(total - prev) / prev;
    if (drift > PULL_YIELD_DENOMINATOR_DRIFT) {
      record('pull_yield', 'share of planned fields the walk has supplied', 'UNVERIFIABLE',
        `denominator moved ${(drift * 100).toFixed(1)}% overnight (${prev} -> ${total}); a ratio over a moving denominator is not evidence (§4 rule 1)`);
      return;
    }
  }

  extraState['pull_yield_denominator'] = total;
  const supplied = by.SUPPLIED || 0;
  const pct = ((supplied / total) * 100).toFixed(1);
  const parts = ['SUPPLIED', 'NOT_AVAILABLE_YET', 'CHECK_FAILED', 'EXHAUSTED', 'PENDING', 'NOT_PRINTED']
    .filter((k) => by[k]).map((k) => `${k}=${by[k]}`).join(' ');
  record('pull_yield', 'share of planned fields the walk has supplied',
    supplied > 0 ? 'PASS' : 'FAIL',
    `${supplied}/${total} supplied (${pct}%) — ${parts}`);
}

async function checkS_pullExhaust() {
  let rows;
  try {
    rows = await q(
      `SELECT i.slug, p.table_name AS "tableName", p.field_name AS "fieldName",
              coalesce(p.reason_code, '(none)') AS "reasonCode"
         FROM ipo_field_plan p
         JOIN ipos i ON i.id = p.ipo_id
        WHERE p.state = 'EXHAUSTED'
          AND i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('${LIVE_STATUSES.join("','")}')
        ORDER BY i.slug, p.table_name, p.field_name`
    );
  } catch (e) {
    record('pull_exhaust', 'EXHAUSTED rows on live IPOs, by identity', 'UNVERIFIABLE',
      `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  // signal-ownership R1: a count is not a reading. Every EXHAUSTED row is named.
  for (const r of rows.slice(0, FINDINGS_MAX_ROWS_PER_CHECK)) {
    notify('pull_exhaust', 'P2', `${r.slug}:${r.tableName}.${r.fieldName}`,
      'field retired as EXHAUSTED on a live IPO', `reason=${r.reasonCode}`);
  }
  const ids = rows.slice(0, MAX_OFFENDERS).map((r) => `${r.slug}:${r.tableName}.${r.fieldName}(${r.reasonCode})`);
  record('pull_exhaust', 'EXHAUSTED rows on live IPOs, by identity',
    rows.length === 0 ? 'PASS' : 'FAIL',
    rows.length === 0 ? '0 EXHAUSTED rows on live IPOs'
      : `${rows.length} EXHAUSTED row(s) on live IPOs: ${ids.join('; ')}${rows.length > MAX_OFFENDERS ? ` (+${rows.length - MAX_OFFENDERS} more)` : ''}`);
}

async function checkS_pullExcused() {
  let rows;
  try {
    rows = await q(
      `SELECT coalesce(p.chosen_document_type, '(none)') AS "docType",
              p.table_name AS "tableName", count(*)::int AS n
         FROM ipo_field_plan p
         JOIN ipos i ON i.id = p.ipo_id
        WHERE p.state = 'NOT_PRINTED'
          AND i.hidden_at IS NULL AND i.${REAL_IPO} AND i.status IN ('${LIVE_STATUSES.join("','")}')
        GROUP BY 1, 2
        ORDER BY n DESC`
    );
  } catch (e) {
    record('pull_excused', 'NOT_PRINTED set per document type, NEW vs yesterday', 'UNVERIFIABLE',
      `ipo_field_plan not readable: ${e.message}`);
    return;
  }
  // The design's point: a mis-resolved document type shows up as a GROWING
  // excused set, so the reading is the delta, not the level.
  const current = Object.fromEntries(rows.map((r) => [`${r.docType}:${r.tableName}`, r.n]));
  const previous = readPreviousState()['pull_excused_by_type'] || {};
  const grew = Object.entries(current)
    .filter(([k, n]) => n > (previous[k] || 0))
    .map(([k, n]) => `${k} ${previous[k] || 0}->${n}`);
  for (const g of grew) notify('pull_excused', 'P2', g.split(' ')[0], 'excused (NOT_PRINTED) set grew', g);
  extraState['pull_excused_by_type'] = current;
  const total = rows.reduce((a, r) => a + r.n, 0);
  record('pull_excused', 'NOT_PRINTED set per document type, NEW vs yesterday',
    grew.length === 0 ? 'PASS' : 'FAIL',
    grew.length === 0
      ? `${total} NOT_PRINTED row(s) across ${rows.length} (type, table) pair(s); none grew since the previous run`
      : `${grew.length} pair(s) grew: ${grew.slice(0, MAX_OFFENDERS).join('; ')}`);
}

// zip_member_rows (item 10; OD-36, F-154, failure class container-unwrapped-to-one-member).
// Re-reads each stored exchange zip's central directory by HTTP Range (never the
// archive), classifies its members the runner's way (scripts/lib/zip-member-rows.mjs
// mirrors the runner) and FAILs per member that should have a row and has none.
// Only zips the runner examined after item 22 (zip_members_checked_at set) are in
// the population; the rest are UNVERIFIABLE by the manifest's own rule and counted.
const ZIP_MEMBER_ROWS_TIMEOUT_MS = Number(process.env.ZIP_MEMBER_ROWS_TIMEOUT_MS) || 15000;
const ZIP_MEMBER_ROWS_BUDGET_MS = Number(process.env.ZIP_MEMBER_ROWS_BUDGET_MS) || 120000;
const ZIP_MEMBER_ROWS_MAX_ZIPS = Number(process.env.ZIP_MEMBER_ROWS_MAX_ZIPS) || 80;
async function checkZipMemberRows() {
  const id = 'zip_member_rows';
  const name = 'every typed member of a stored exchange zip has its own document row (central directory read by Range)';
  let zips, memberRows, sizes, logged, unchecked;
  try {
    zips = await q(`
      SELECT d.id, d.ipo_id, d.url, d.type, d.part_number, i.slug
        FROM documents d JOIN ipos i ON i.id = d.ipo_id AND i.hidden_at IS NULL
       WHERE d.url NOT LIKE '%#member=%' AND d.url ILIKE '%.zip'
         AND d.is_active = true AND d.zip_members_checked_at IS NOT NULL
       ORDER BY d.zip_members_checked_at DESC
       LIMIT $1`, [ZIP_MEMBER_ROWS_MAX_ZIPS]);
    [{ n: unchecked }] = await q(`
      SELECT count(*)::int AS n FROM documents d
       WHERE d.url NOT LIKE '%#member=%' AND d.url ILIKE '%.zip'
         AND d.is_active = true AND d.zip_members_checked_at IS NULL`);
    const ipoIds = [...new Set(zips.map((z) => z.ipo_id))];
    memberRows = ipoIds.length ? await q(`SELECT ipo_id, url FROM documents WHERE ipo_id = ANY($1) AND url LIKE '%#member=%'`, [ipoIds]) : [];
    sizes = ipoIds.length ? await q(`SELECT ipo_id, url, type, file_size FROM documents WHERE ipo_id = ANY($1) AND file_size IS NOT NULL`, [ipoIds]) : [];
    logged = ipoIds.length ? await q(`
      SELECT s.ipo_id, e->>'outcome' AS outcome
        FROM document_fetch_state s,
             jsonb_array_elements(CASE WHEN jsonb_typeof(s.last_attempt) = 'array' THEN s.last_attempt ELSE '[]'::jsonb END) e
       WHERE s.ipo_id = ANY($1) AND e->>'outcome' ~ '^zip_member_(skipped|deduped)'`, [ipoIds]) : [];
  } catch (e) {
    record('zip_member_rows', name, 'UNVERIFIABLE', `query failed: ${e.message}`);
    return;
  }
  if (zips.length === 0) {
    record('zip_member_rows', name, 'UNVERIFIABLE', `no zip row examined since item 22 (zip_members_checked_at set); ${unchecked} zip row(s) never re-examined`);
    return;
  }
  const deadline = Date.now() + ZIP_MEMBER_ROWS_BUDGET_MS;
  const missingLines = [];
  const unreadable = [];
  let checked = 0, expectedTotal = 0, presentTotal = 0, dedupedTotal = 0;
  for (const z of zips) {
    if (Date.now() > deadline) { unreadable.push(`${z.slug} ${z.url.split('/').pop()}: overall budget ${ZIP_MEMBER_ROWS_BUDGET_MS}ms spent`); continue; }
    let entries;
    try {
      ({ entries } = await fetchZipCentralDirectory(z.url, { timeoutMs: ZIP_MEMBER_ROWS_TIMEOUT_MS }));
    } catch (e) {
      unreadable.push(`${z.slug} ${z.url.split('/').pop()}: ${e.message}`);
      continue;
    }
    checked++;
    const members = pdfMembers(entries);
    const main = selectMainMember(members, z.type, z.part_number);
    const others = classifyOtherMembers(members, main, { mainType: z.type });
    const prefix = `${z.url}#member=`;
    const memberRowNames = new Set(
      memberRows.filter((r) => r.ipo_id === z.ipo_id && r.url.startsWith(prefix)).map((r) => zipMemberNameFromUrl(r.url))
    );
    const otherDocSizes = new Map(
      sizes.filter((s) => s.ipo_id === z.ipo_id && s.url !== z.url && !s.url.startsWith(prefix)).map((s) => [Number(s.file_size), s.type])
    );
    const loggedMembers = new Set(
      logged.filter((l) => l.ipo_id === z.ipo_id).map((l) => /\(member:(.*?); part:/.exec(l.outcome)?.[1]).filter(Boolean)
    );
    const r = compareZipToRows({ others, memberRowNames, otherDocSizes, loggedMembers });
    expectedTotal += r.expected.length; presentTotal += r.present.length; dedupedTotal += r.deduped.length + r.logged.length;
    for (const m of r.missing) {
      const line = formatZipMissing(z.slug, z.url, m);
      missingLines.push(line);
      notify(id, 'P2', `${z.slug}|${z.url}|${m.name}`, 'zip member has no document row', line);
    }
  }
  const tail = `${checked} zip(s) read of ${zips.length} examined since item 22 (${expectedTotal} member row(s) expected, ${presentTotal} present, ${dedupedTotal} deduped/logged); ${unchecked} zip row(s) not yet re-examined (UNVERIFIABLE by rule)`
    + (unreadable.length ? `; ${unreadable.length} unreadable: ${unreadable.slice(0, MAX_OFFENDERS).join('; ')}` : '');
  if (missingLines.length) {
    record('zip_member_rows', name, 'FAIL', `${missingLines.length} member(s) with no row: ${missingLines.slice(0, MAX_OFFENDERS).join('; ')} | ${tail}`);
  } else if (checked === 0) {
    record('zip_member_rows', name, 'UNVERIFIABLE', `no zip answered a Range request | ${tail}`);
  } else {
    record('zip_member_rows', name, 'PASS', tail);
  }
}

// #1055: main() used to be a flat sequence of `await checkX()` calls with no isolation, so one
// check's uncaught error (e.g. checkC_issueSizeSourceCapability's 'column fs.row_key does not
// exist' on a DB whose migrations lag main) aborted every check after it — 59 of 63 checks never
// ran, and floor-delta.mjs then reported the missing ones as GONE (fixed). runCheck() gives every
// call its own try/catch: a throw becomes ONE '[UNVERIFIABLE] <fnName> ... — <error message>' line
// (same record()/console.log shape as every other line) and main() moves on to the next check.
// This does not replace fixing individual checks to gate on isMigrationApplied() (done for the
// #1055 crash site; #947 tracks the rest) — it is the floor under all of them: a check that still
// throws for an unrelated reason no longer takes the other 62 down with it. check_roster (below)
// separately flags any check id this run's fallback line didn't cover.
//
// #1113: a thrown check used to be recorded under its JS FUNCTION NAME (e.g.
// "checkSettledFieldRewrites"), not the registered check id(s) it owns (e.g.
// "s_settled_field_rewritten") — so floor-delta.mjs, which diffs by registered
// id, never saw the real id as NEW/GONE/SAME, and a fake unregistered id
// appeared instead. Every call site below now names the ids the function
// actually calls record() with (read from its record('<id>' ... ) calls, not
// guessed); on a throw, EVERY owned id not already recorded this run is
// logged UNVERIFIABLE with the cause. The id-attribution logic itself lives
// in ./lib/run-check.mjs so it can be unit-tested without a DB connection.
// #1233 (OD-129, spec row 23): the offer document's listing sentence decides the board. The
// deciding document is picked by the write gate's own order (listing-sentence-precedence.mjs) among the active ones whose receipt read ipos.segment (receipts exist
// for documents extracted after #1233; older ones never re-read, OD-65/OD-91, so they are simply
// not candidates). A stored segment that differs, with no ADMIN hold, FAILS.
async function checkD_segmentDocumentBoard() {
  const rows = await q(
    `SELECT i.id, i.company_name AS "companyName", i.segment,
            (SELECT fs.source::text FROM field_sources fs
              WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'segment' AND fs.row_key = ''
              LIMIT 1) AS "segmentSource",
            json_agg(json_build_object('docType', d.type::text, 'value', r.value, 'filingDate', d.filing_date::text, 'extractedAt', d.extracted_at::text)) AS receipts
       FROM document_field_receipts r
       JOIN documents d ON d.id = r.document_id AND d.is_active IS NOT FALSE
       JOIN ipos i ON i.id = d.ipo_id AND i.hidden_at IS NULL
      WHERE r.table_name = 'ipos' AND r.field_name = 'segment' AND r.row_key = ''
      GROUP BY i.id, i.company_name, i.segment`
  );
  const offenders = [];
  const unordered = [];
  for (const r of rows) {
    if (pickDecidingBoardReceipt(r.receipts).unordered) unordered.push(r.companyName);
    const v = checkSegmentMatchesDocumentBoard(r);
    if (v) { offenders.push(v); notify('d_segment_document_board', 'P2', r.id, `ipos.segment disagrees with its offer document's board: ${r.companyName}`, v); }
  }
  record('d_segment_document_board', `ipos.segment equals the board its best-ranked offer document reads (${rows.length} IPO(s) with a document board receipt)`,
    offenders.length === 0 ? 'PASS' : 'FAIL',
    `${offenders.length} row(s) disagreeing` + (offenders.length ? `: ${offenders.slice(0, MAX_OFFENDERS).join('; ')}` : '')
      + (unordered.length ? `; ${unordered.length} IPO(s) whose best documents cannot be ordered (same type, missing filing date), not judged: ${unordered.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// OD-157 (#1166 item 3): no live source record points at a deleted child row. A replacing source
// set that deletes a peer row moves that row's field_sources records to field_sources_retired;
// a record still in field_sources whose row key names no stored peer row reads a deleted row as
// live. Reported per IPO by name with each orphan row key (signal-ownership.md R1). First case
// peer_companies (row key = normalized_name); other keyed child tables are not covered yet.
async function checkR_childProvenanceOrphan() {
  const id = 'r_child_provenance_orphan';
  const name = 'no live field_sources record points at a deleted peer_companies row (OD-157)';
  const { status, rows, lines } = await evaluateChildProvenanceOrphans((sql) => q(sql));
  for (const r of rows) notify(id, 'P2', `${r.slug}|${r.rowKey}`, `live source records for a deleted peer row: ${r.companyName}`, `'${r.rowKey}'`);
  record('r_child_provenance_orphan', name, status,
    `${rows.length} orphan peer row key(s)` + (rows.length ? `: ${lines.slice(0, MAX_OFFENDERS).join('; ')}` : '')
      + (rows.length ? '; repair: scraper/scripts/repair-retire-orphan-peer-sources.ts' : ''));
}

// #1380 / F-220: an exchange-specific TRADING holiday row that is a one-day-early copy of the other
// exchange's (or BOTH) row. NSE and BSE trading holidays are one set; a copy whose writer shifted an IST
// midnight through UTC makes real trading weekdays read as holidays (13 on staging 2025). The rule is
// shared with the repair tool (scripts/lib/shifted-holiday-copies.mjs); each offender is listed by id.
async function checkH_marketHolidayShiftedCopy() {
  const id = 'h_market_holiday_shifted_copy';
  const { status, rows, lines, scanned } = await evaluateShiftedHolidayCopies((sql) => q(sql));
  for (const s of rows) notify(id, 'P2', s.row.id, `market_holidays row is one day before another exchange's row: ${s.row.exchange} ${s.row.date}`, lines[rows.indexOf(s)]);
  record('h_market_holiday_shifted_copy', `no exchange-specific TRADING holiday is a one-day-early copy of another exchange's row (${scanned} market_holidays row(s) read)`,
    status,
    `${rows.length} shifted row(s)` + (rows.length ? `: ${lines.slice(0, MAX_OFFENDERS).join('; ')}; repair: scraper/scripts/repair-shifted-market-holidays.ts` : ''));
}

// #1246 item 3 / #1420 (OD-158): no plan row is settled NOT_PRINTED while the document read of the
// same key recorded EXTRACTION_FAILED. A reader miss is never "the document does not print it".
async function checkP_planNotPrintedOverFailedRead() {
  const id = 'p_plan_not_printed_over_failed_read';
  const name = 'no ipo_field_plan row is NOT_PRINTED while its document read recorded EXTRACTION_FAILED (OD-158, #1246)';
  const { status, rows, lines } = await evaluatePlanNotPrintedOverFailedRead((sql) => q(sql));
  for (const r of rows) {
    notify(id, 'P2', `${r.slug}|${r.tableName}.${r.fieldName}|${r.rowKey}`, `NOT_PRINTED over a failed document read: ${r.companyName} ${r.tableName}.${r.fieldName}`, `'${r.rowKey}'`);
  }
  record('p_plan_not_printed_over_failed_read', name, status,
    `${rows.length} plan row(s)` + (rows.length ? `: ${lines.slice(0, MAX_OFFENDERS).join('; ')}` : ''));
}

// E-W10-orphan-admin-detect (PR 1909 warn W3): an ADMIN row filed for an admin override that has no
// ADMIN_WINS decision pointing at it is a stale claim the ranking could still pick. Listed by IPO and link.
async function checkO_orphanAdminOverrideRow() {
  const id = 'o_orphan_admin_override_row';
  const name = 'every ADMIN override source row has an ADMIN_WINS decision that points at it (W10, PR 1909)';
  const { status, rows, lines, note } = await evaluateOrphanAdminOverrideRows((sql) => q(sql));
  for (const r of rows) notify(id, 'P2', r.id, `ADMIN override row with no ADMIN_WINS decision: ${r.slug}`, r.link);
  record('o_orphan_admin_override_row', name, status,
    note ?? (`${rows.length} orphan ADMIN override row(s)` + (rows.length ? `: ${lines.slice(0, MAX_OFFENDERS).join('; ')}; repair: delete the row, or save the override again from /admin` : '')));
}

// E-wf-reconcile-stale-check: the once-a-day closed-row reconcile must have a successful run in the last 26 h.
async function checkR_closedRowReconcileStale() {
  const { status, detail } = await evaluateClosedRowReconcileFreshness((sql) => q(sql), tableExists);
  if (status === 'FAIL') notify('r_closed_row_reconcile_stale', 'P2', 'closedRowReconcile', 'Closed-row reconcile has not succeeded in 26 h', detail);
  record('r_closed_row_reconcile_stale', 'the closed-row reconcile succeeded within the last 26 h (scraper_steps closedRowReconcile)', status, detail);
}

async function runCheck(fn, ids = []) {
  return runCheckAgainstIds(fn, ids, { record, results });
}

// F-220 / F-221 (#1380 follow-up): market_holidays is the exchange holiday calendar OD-21's
// working-day rules count against (spec §4.6, §5.3). This check reads NSE's OWN list live (the same
// non-ingested cross-check pattern as the ipowatch/chittorgarh oracles above, one polite request
// after a cookie warm-up) and compares, by date, the distinct TRADING dates stored for the current
// IST year (every exchange label) with NSE's CM list for that year. Any missing or extra date FAILs.
// NSE unreachable / malformed / no rows for the year = UNVERIFIABLE (blind, never PASS). Repair:
// scraper/scripts/repair-market-holidays-from-nse.ts --year <Y>.
async function checkMarketHolidaysMatchNse() {
  const id = 'market_holidays_match_nse';
  const name = "market_holidays for the current year equals NSE's own CM trading-holiday list (by date, every exchange label)";
  const year = Number(istDayIso().slice(0, 4));
  const fetched = await fetchNseHolidayMaster();
  // Stored dates are read only when NSE answered; the verdict itself is the tested pure function.
  const rows = fetched.ok
    ? await q(
        `SELECT DISTINCT to_char(date, 'YYYY-MM-DD') AS d FROM market_holidays
          WHERE type = 'TRADING' AND date >= $1::date AND date <= $2::date`,
        [`${year}-01-01`, `${year}-12-31`]
      )
    : [];
  const v = judgeMarketHolidaysAgainstNse(fetched, year, rows.map((r) => r.d));
  for (const d of v.missing) notify(id, 'P1', `${year}|missing|${d}`, `NSE trading holiday missing from market_holidays: ${d}`, `${d} ${v.holidays?.find((h) => h.date === d)?.description ?? ''}`);
  for (const d of v.extra) notify(id, 'P1', `${year}|extra|${d}`, `market_holidays holds a date NSE trades on: ${d}`, d);
  if (v.status === 'FAIL') {
    record('market_holidays_match_nse', name, 'FAIL', `missing ${v.missing.length} [${v.missing.slice(0, MAX_OFFENDERS).join(', ')}]; extra ${v.extra.length} [${v.extra.slice(0, MAX_OFFENDERS).join(', ')}] | ${v.detail} | repair: scraper/scripts/repair-market-holidays-from-nse.ts --year ${year}`);
  } else {
    record('market_holidays_match_nse', name, v.status, v.detail);
  }
}

// E-holiday-api-check: the API's cached lists against the table (the NSE check above reads the table only).
async function checkMarketHolidaysServed() {
  const id = 'market_holidays_served_matches_table';
  const today = istDayIso();
  const year = Number(today.slice(0, 4));
  const answers = await fetchServedHolidays(BASE_URL, year);
  const rows = await q(
    `SELECT to_char(date, 'YYYY-MM-DD') AS date, description, exchange::text AS exchange, type::text AS type, year FROM market_holidays`
  );
  const v = judgeServedHolidays(rows, answers, year, today);
  for (const o of v.offenders) notify(id, 'P1', o.slice(0, o.indexOf(': ')), 'the holiday list the API serves differs from market_holidays', o);
  record('market_holidays_served_matches_table', 'GET /api/market-holidays serves the rows market_holidays holds (no query, current year, upcoming)', v.status, v.detail);
}

async function main() {
  await assertSessionTimezoneUtc();
  // Item 9: probe data_conflicts.document_id ONCE, before any check builds a predicate that
  // depends on it — the audited DB (prod) can lag main's migrations.
  await ensureDocumentIdProbe(q);
  console.log(`
=== DETECTION-FLOOR AUDIT (T-335) — ${new Date().toISOString()} ===`);
  await runCheck(checkA_B, ['a_b_live_conflict', 'a_b_min_application']);
  await runCheck(checkC, ['c_issue_size_floor', 'c_issue_size_consistency']);
  await runCheck(checkC_issueSizeSourceCapability, ['c_issue_size_noncapable_source']);
  await runCheck(checkC_freshOfsReconciliation, ['c_fresh_ofs_reconciliation']);
  await runCheck(checkC_timelineDatesBlank, ['c_timeline_dates_blank']);
  await runCheck(checkUpcomingSourceDrift, ['c_upcoming_source_drift']);
  await runCheck(checkD, ['d_lot_band_window', 'd_corporate_action_shape']);
  await runCheck(checkD_statusClosedBeforeCloseDate, ['d_status_closed_before_close_date']);
  await runCheck(checkD_lockGuardInstalled, ['d_lock_guard_installed']);
  await runCheck(checkD_closedWithoutListingDate, ['d_closed_without_listing_date']);
  await runCheck(checkD_closedPastListingDate, ['d_closed_past_listing_date']);
  await runCheck(checkD_livePastListingDate, ['d_live_past_listing_date']);
  await runCheck(checkD_liveListingBeforeOpen, ['d_live_listing_before_open']);
  await runCheck(checkD_closedWithoutCloseDate, ['d_closed_without_close_date']);
  await runCheck(checkD_ocrValueOverWebsite, ['d_ocr_value_over_website']);
  await runCheck(checkD_bandEqualsFaceValue, ['d_band_equals_face_value']);
  await runCheck(checkD_faceValueContradictsPage, ['d_face_value_contradicts_page']);
  await runCheck(checkD_listedByAgedRuleOnly, ['d_listed_by_aged_rule_only']);
  await runCheck(checkD_listedButNotOnExchange, ['d_listed_but_not_on_exchange']);
  await runCheck(checkD_toolAdminStamps, ['d_tool_admin_stamps']);
  await runCheck(checkD_documentOnlyChittorgarh, ['d_chittorgarh_in_document_only']);
  await runCheck(checkD_intermediaryBankNames, ['d_intermediary_bank_names']);
  await runCheck(checkD_typoTwinPair, ['d_typo_twin_pair']);
  await runCheck(checkD_bookBuiltBandCollapsed, ['d_book_built_band_collapsed']);
  await runCheck(checkD_chittorgarhClosedOnCloseDay, ['d_chittorgarh_closed_on_close_day']);
  await runCheck(checkD_listingPriceVsReport25, ['d_listing_price_vs_report25']);
  await runCheck(checkD_statusRowOlderThanDrivingDate, ['d_status_row_older_than_driving_date']);
  await runCheck(checkD_strandedReadmit, ['d_stranded_readmit']);
  await runCheck(checkD_documentOfAnotherIpo, ['d_document_of_another_ipo']);
  await runCheck(checkD_coverNameRefusals, ['d_cover_name_refusals']);
  await runCheck(checkD_cinRefusals, ['d_cin_refusals']);
  await runCheck(checkD_neverSettledKeyedListed, ['d_never_settled_keyed_listed']);
  await runCheck(checkD_bseOnlyWithoutBseNumber, ['d_bse_only_without_bse_number']);
  await runCheck(checkD_extractionStatusDeclared, ['d_extraction_status_declared']);
  await runCheck(checkD_delistedReads, ['d_delisted_reads']);
  await runCheck(checkD_hiddenIpoChildWrites, ['d_hidden_ipo_child_writes']);
  await runCheck(checkD_postponedAtUnknown, ['d_postponed_at_unknown']);
  await runCheck(checkD_segmentProvenance, ['d_segment_provenance']);
  await runCheck(checkD_segmentDocumentBoard, ['d_segment_document_board']);
  await runCheck(checkE, ['e_route_sweep', 'e_verdict_leak_sweep']);
  await runCheck(checkE_unknownSlug404, ['e_unknown_slug_404']);
  await runCheck(checkF, ['f_conflict_noise_ratio']);
  await runCheck(checkF_conflictWriterNoise, ['f_conflict_writer_noise']);
  await runCheck(checkG1_repeatedWarn, ['g_repeated_warn']);
  await runCheck(checkG3_inertDetector, ['g_inert_detector']);
  await runCheck(checkG, ['g_freshness_per_type']);
  await runCheck(checkH, ['h_pm2_env_tz', 'h_pm2_log_size']);
  await runCheck(checkScraperWake, ['m_scraper_wake_crontab', 'm_scraper_wake_freshness', 'm_scraper_wake_skipped_run', 'm_provenance_marker_write_failed', 'm_price_job_zero_priced_streak', 'issuer_page_vs_document_mismatch']);
  await runCheck(checkI, ['i_wire_or_retire']);
  await runCheck(checkIdentity, ['i_same_ipo_two_rows', 'i_ipo_title_in_name', 'i_company_two_live_rows', 'i_name_bound_live', 'i_identity_held', 'i_page_link_unreadable']);
  await runCheck(checkSourceKeyConflicts, ['i_source_key_conflict']);
  await runCheck(checkSettledFieldRewrites, ['s_settled_field_rewritten']);
  await runCheck(checkClosedIpoDoneWithoutWalk, ['closed_ipo_done_without_walk']);
  await runCheck(checkK, ['k_step_ledger_silence', 'k_step_consecutive_failures']);
  await runCheck(checkCycleOverrunAudit, ['m_cycle_overrun']);
  await runCheck(checkL, ['l_nse_status_crosscheck']);
  await runCheck(checkJ, ['j_sector_populated', 'j_listed_sector_missing', 'j_segment_not_null', 'j_cron_executable', 'j_dead_source_retire_by']);
  await runCheck(checkM, ['m_document_state', 'm_blocked_all_age', 'm_outage_stamped_early', 'm_bse_number_never_asked', 'm_found_not_extracted', 'm_not_yet_filed_age', 'm_upcoming_missing_price_band_tracking', 'm_absence_without_evidence', 'm_extract_failed', 'm_extraction_stuck', 'm_live_ipo_has_state', 'j_live_row_without_provenance', 'listed_rotation_stall', 'issuer_ratio_yield', 'prospectus_promoters_peers_yield', 'm_brlm_count', 'm_brlm_nse_provenance', 'm_brlm_children_have_column', 'm_document_type_classifier']);
  await runCheck(checkN, ['m_fix_merged_not_served']);
  await runCheck(checkO, ['m_deploy_failure_open']);
  await runCheck(checkP, ['p_document_provenance_share']);
  await runCheck(checkQ_rowKeyCoverage, ['q_field_sources_row_key_coverage']);
  await runCheck(checkR_provenanceParentNotNull, ['r_provenance_parent_not_null']);
  await runCheck(checkR_publishedWithoutProvenance, ['r_published_without_provenance']);
  await runCheck(checkU_createColumnWithoutProvenance, ['u_create_column_without_provenance']);
  await runCheck(checkNotApplicableDocuments, ['not_applicable_documents_named']);
  await runCheck(checkS_pullPolicy, ['pull_policy']);
  await runCheck(checkS_pullWritePolicy, ['pull_write_policy']);
  await runCheck(checkS_pullPlanRank, ['pull_plan_rank']);
  await runCheck(checkD_ocrLoneLegBelowTotal, ['d_ocr_lone_leg_below_total']);
  await runCheck(checkS_pullPlanStuckReclaim, ['pull_plan_stuck_reclaim']);
  await runCheck(checkPullPlanClosedIpoUnasked, ['pull_plan_closed_ipo_unasked']);
  await runCheck(checkS_pullPlanPendingStranded, ['pull_plan_pending_stranded']);
  await runCheck(checkPullDocNayWithOfferDoc, ['pull_doc_nay_with_offer_doc']);
  await runCheck(checkDocYieldPerDocument, ['doc_yield_per_document']);
  await runCheck(checkDocRank1UnansweredWithOfferDoc, ['doc_rank1_unanswered_with_offer_doc']);
  await runCheck(checkWitnessMissingOnStoredValue, ['witness_missing_on_stored_value']);
  await runCheck(checkListedSourceNeverAsked, ['listed_source_never_asked']);
  await runCheck(checkOcrAmountMagnitude, ['ocr_amount_magnitude']);
  await runCheck(checkPullFrozen, ['pull_frozen']);
  await runCheck(checkPullPlanConfigGapAtCap, ['pull_plan_config_gap_at_cap']);
  await runCheck(checkPullPlanGapStalled, ['pull_plan_gap_stalled']);
  await runCheck(checkS_pullOverrides, ['pull_overrides']);
  await runCheck(checkS_pullYield, ['pull_yield']);
  await runCheck(checkS_pullExhaust, ['pull_exhaust']);
  await runCheck(checkS_pullExcused, ['pull_excused']);
  await runCheck(checkS_pullWalk, ['pull_walk']);
  await runCheck(checkS_pullType, ['pull_type']);
  await runCheck(checkS_pullPlanOrigin, ['pull_plan_origin']);
  await runCheck(checkS_pullAdmin, ['pull_admin']);
  await runCheck(checkS_pullNoop, ['pull_noop']);
  await runCheck(checkS_e1Source, ['e1_source']);
  await runCheck(checkS_pullPlan, ['pull_plan']);
  await runCheck(checkS_pullWrite, ['pull_write']);
  await runCheck(checkS_pullNoblank, ['pull_noblank']);
  await runCheck(checkS_incompletePagesUnretried, ['m_incomplete_pages_unretried']);
  await runCheck(checkS_corpusShape, ['corpus_shape']);
  await runCheck(checkT_bseSubscriptionIstShift, ['t_source_local_time_shift']);
  await runCheck(checkF_finalSubExchangeMoved, ['f_final_sub_exchange_moved']);
  await runCheck(checkD_iposDocLineageDocumentId, ['d_ipos_doc_lineage_document_id']);
  await runCheck(checkD_loneLegExceedsTotal, ['d_lone_leg_exceeds_total']);
  await runCheck(checkD_loneLegBelowTotal, ['d_lone_leg_below_total']);
  await runCheck(checkD_sourceOrderExceptions, ['d_source_order_exceptions']);
  await runCheck(checkR_provenanceWithoutValue, ['r_provenance_without_value']);
  await runCheck(checkZipMemberRows, ['zip_member_rows']);
  await runCheck(checkR_childProvenanceOrphan, ['r_child_provenance_orphan']);
  await runCheck(checkH_marketHolidayShiftedCopy, ['h_market_holiday_shifted_copy']);
  await runCheck(checkP_planNotPrintedOverFailedRead, ['p_plan_not_printed_over_failed_read']);
  await runCheck(checkO_orphanAdminOverrideRow, ['o_orphan_admin_override_row']);
  await runCheck(checkR_closedRowReconcileStale, ['r_closed_row_reconcile_stale']);
  await runCheck(checkMarketHolidaysMatchNse, ['market_holidays_match_nse']);
  await runCheck(checkMarketHolidaysServed, ['market_holidays_served_matches_table']);

  // item 35: the admin queue's open size, resolved to IPOs (signal-ownership.md R1), printed
  // where floor-delta.mjs (the existing same-day diffing consumer) already reads this
  // output — a growth in the queue then surfaces as a NEW line rather than a number someone
  // has to compare by hand. Read-only; never gates the audit's own PASS/FAIL/exit code.
  try {
    const queue = await adminQueueSize(pool);
    console.log('\n' + formatAdminQueueBlock(queue));
  } catch (err) {
    console.error(`ADMIN-QUEUE: could not read (${err.message}) — not fatal to the audit`);
  }

  // CHECK-ROSTER (item 10) runs LAST, on purpose: it asks whether every check
  // the manifest claims to run actually reported tonight. The class it closes is
  // the nastiest one in this file -- a check that THREW leaves no line, and the
  // delta consumer parses only PASS and FAIL, so a crashed check reads exactly
  // like a check with no findings. Silence is not success.
  try {
    const rosterManifest = JSON.parse(readFileSync(join(REPO_ROOT, 'docs', 'reviews', 'detection-checks.json'), 'utf8'));
    const declared = rosterManifest.checks
      .filter((c) => !c.auditScript || c.auditScript === rosterManifest.auditScript)
      .map((c) => c.id);
    // 'check_roster' itself has not recorded yet at this point -- it is the line
    // being built. Counting itself as missing would make this check permanently
    // FAIL for a reason that says nothing about the roster.
    const reported = new Set(results.map((r) => r.id)).add('check_roster');
    const missing = declared.filter((id) => !reported.has(id));
    for (const id of missing) {
      notify('check_roster', 'P1', id, 'declared check produced no line tonight',
        'it crashed, or it was never called — either way its silence is not a pass');
    }
    record('check_roster', 'every check this manifest declares reported tonight',
      missing.length === 0 ? 'PASS' : 'FAIL',
      missing.length === 0
        ? `${declared.length} declared check(s) all reported`
        : `${missing.length} of ${declared.length} declared check(s) produced NO line: ${missing.slice(0, MAX_OFFENDERS).join(', ')}`);
  } catch (e) {
    record('check_roster', 'every check this manifest declares reported tonight', 'UNVERIFIABLE',
      `detection-checks.json not readable: ${e.message}`);
  }

  const failed = results.filter((r) => r.status === 'FAIL');
  const unverifiable = results.filter((r) => r.status === 'UNVERIFIABLE');
  const summary = computeSummaryCounts(results);
  console.log(`
=== SUMMARY: ${summary.pass} PASS, ${summary.fail} FAIL, ${summary.unverifiable} UNVERIFIABLE, ${summary.skip} SKIP ===`);

  const previousState = readPreviousState();
  const payloads = buildRunPayloads({
    results, findingsByCheck, previousState, date: RUN_DATE, reportPath: REPORT_PATH,
  });

  // Persist tonight's failing row keys so tomorrow's digest can say what is NEW.
  const nextState = {};
  for (const [checkId, rows] of findingsByCheck) nextState[checkId] = rows.map((r) => r.rowKey);
  Object.assign(nextState, extraState);

  // NOT gated on failed.length any more: an all-UNVERIFIABLE night (data_conflicts
  // gone, pm2 gone, site down) used to exit 0 with nobody paged — the T-321
  // silent-pass class this whole mechanism exists to prevent (blocker 1).
  if (payloads.length && GATE) await sendNotifications(payloads);
  if (GATE) writeCurrentState(nextState);
  writeFindingsLatest({ results, findingsByCheck, runDate: RUN_DATE });
  await pool.end();

  if (!GATE) { console.log('(report mode; pass --gate to exit non-zero on FAIL or UNVERIFIABLE)'); process.exit(0); }
  const code = computeExitCode({ failCount: failed.length, unverifiableCount: unverifiable.length });
  if (code === EXIT_UNVERIFIABLE) console.log(`(exit ${code}: no FAIL, but ${unverifiable.length} check(s) UNVERIFIABLE — the audit was blind, not green)`);
  process.exit(code);
}

main().catch((e) => { console.error(e); process.exit(2); });
