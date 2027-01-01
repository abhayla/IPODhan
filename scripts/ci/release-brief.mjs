#!/usr/bin/env node
// The release brief: every check a release needs, run for one candidate sha, written as one short page that ends
// in GO-READY or names the exact failing check. The release review (REL) reads this and nothing else.
// It runs the existing gates and audits; it judges nothing they do not, and it never deploys.
//
//   GH_TOKEN=... node scripts/ci/release-brief.mjs --candidate <sha> [--ref <branch at that sha>] [--prod-sha <sha>]
//       [--shadow] [--since <iso>] [--out dir] [--known-red <file>] --reviews <file> [--reviews <file> ...]
//       --tests-prod <file> --tests-candidate <file> [--last-old-tests <file>|none] [--repeat-runs <file>]
//       --state-current <file>
// --state-current tracker document state/current, exported just now (release-state.mjs): red when it names another
//           live version than /api/version.
// --tests-* the two test result lists, one per sha (D178, release-d178.mjs): {sha, listed, declared_skipped,
//           results: [{size: desktop|phone, name, status: passed|failed|flaky|skipped|not-run}]}.
// A check that lacks a file or name only the caller has reads INPUT MISSING and names the flag; it is still NOT-READY.
// A release branch built by `git cherry-pick -x` is read through each commit's "cherry picked from" line
// (release-picks.mjs); a pick that is not the reviewed change fails until a record on this candidate names its PR.
// --last-old-tests old-tests.json from the last release's --out folder; `none` only for the first list.
// --values-before the value snapshot of the test site, taken while it served the live version, before the version
//           went on it (audit-release-values.mjs --snapshot). The value check judges the test site against it (14.9).
// --repeat-runs repeat-run logs for a test that failed only on the new version in the single run (release-repeat-runs.mjs).
// --known-red the exported tracker row that lists the accepted red items (D175, release-known-red.mjs). Without it
//           a red comparison or a worse audit is a FAIL, as before.
// --reviews the tracker's review records, exported by the thread that runs the release (release-reviews.mjs).
//           Without them, or with an export older than a day, the review check fails.
// --shadow  runs beside a release and changes nothing: it starts no workflow. The pre-flight, comparison and audit
//           checks read the runs already made since --since (default: the candidate's commit time); audit:prod and
//           the value check only read the public sites. Its verdict says "would be", for comparison with the release.
// Exit 0 = GO-READY, 1 = NOT-READY, 2 = the brief could not be built.
//
// Two stages (D289, requirement 14.3): the test site is held only for what needs it.
//   --stage 1 [--live-values <report of live-value-check.py>]   before taking the test site, also while another release
//             holds it: CI on the version, live values, pre-flight and every git and record check. Asks the test site
//             for nothing. Writes <out>/stage1.json. Exit 0 = passed.
// Run by release-brief.yml (requirement 14.5) it has no tracker file and the repository is public, so none is sent:
// those checks read INPUT MISSING there. The thread finishes that run here, where the files stay:
//   --complete <run id> --reviews ... [--known-red ...] [--tests-prod ...] [--live-values ...]
// A cloud thread cannot download a run's artifact, so the run also prints its result into its job log
// (--pack <out dir>, size-limited and checksummed) and the run id reads it back; a folder of the artifact works too.
// It judges again only what the run could not, and keeps every other result as the run wrote it.
//   --stage 2 --stage1 <out>/stage1.json   once the version is on the test site. Refuses unless stage 1 passed for
//             this version within 24 h. Its brief carries stage 1's results and is the one the release review reads.
// Without --stage every check runs in one go, for a release that began before the stages existed.
//   --after-live <--out folder of the stage 2 run>   once the version is live (14.12): runs the browser page check
//             (a failure says go back, and names the version) and writes five values the release changed on live
//             pages, each with its stored document page or exchange, to <folder>/after-live.md. Deploys nothing.
//             Values that went blank are listed to look at. Before a live data run has finished since the deploy it
//             gives no values. Exit 0 = passed, 1 = go back, 2 = no result (run again), 3 = values went blank.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { findPassingPreflight } from '../deploy/preflight-gate.mjs';
import { assertUnitsListed, attributeFiles, closedPullsSince, isAncestor, isExemptBody, isReverted, overlaps, pullsInRelease, readCommits, releaseShas, releaseSinceIso } from './release-overlap.mjs';
import { comparisonRed, judge, readKnownRed } from './release-known-red.mjs';
import { handEditedFrom, inRereadScope, judgeReread, judgeReleaseGo, parseReadings, versionSteps } from './release-gaps.mjs';
import { judgeAuditFailures, judgeRollback, judgeSecretScan, judgeSiteFailures, judgeTests } from './release-d178.mjs';
import { freeHold, recordStage1 } from '../deploy/staging-due.mjs';
import { cancelledByRevert, findPicks, judgePick, pickReviewRecord, resolvePicks } from './release-picks.mjs';
import { judgeLiveState } from './release-state.mjs';
import { afterLive, firstDataRunAfter, parseStoredSources } from '../lib/release-sample.mjs';
import { exportProblem, groupMembers, latestFor, newestRecord, readReviews, reviewOf, staleExportWarning } from './release-reviews.mjs';

const REPO = process.env.GITHUB_REPOSITORY || 'abhayla/IPODhan';
const PROD = 'https://ipodhan.com';
const STAGING = 'https://staging.ipodhan.com';

// ---- pure parts ----

export const check = (name, status, lines = []) => ({ name, status, lines });

export function verdict(checks) {
  const failed = checks.filter((c) => ['FAIL', 'NOT RUN', 'INPUT MISSING'].includes(c.status));
  return { ready: failed.length === 0 && checks.length > 0, failed: failed.map((c) => c.name) };
}

export const inputMissing = (name, lines) => check(name, 'INPUT MISSING', lines);

const KNOWN_RED_MISSING = 'input missing: --known-red <file> (the exported row of accepted red items); without it no red item can be matched';

/** A red run without the accepted list cannot be judged. An audit failure new or larger on staging is a fault either way. */
export function knownRedStatus(ok, { knownRedGiven, worse = 0 }) {
  if (ok) return 'PASS';
  return !knownRedGiven && !worse ? 'INPUT MISSING' : 'FAIL';
}

export const isDocPath = (f) => f.endsWith('.md') || f.startsWith('docs/');
export const isTestPath = (f) => /(^|\/)(tests?|__tests__|fixtures)\//.test(f) || /\.test\.[cm]?[jt]sx?$/.test(f) || /(^|\/)test_[^/]+\.py$/.test(f);

/** Failed check name -> detail, from audit-prod output. */
export function auditProdFailures(text) {
  const out = new Map();
  for (const m of text.matchAll(/^\[FAIL\] (.+?)(?: — (.*))?$/gm)) out.set(m[1], m[2] ?? '');
  return out;
}

/** How big a failure is: the first count its detail states, so 3 rows and 90 rows are not the same failure. */
export const failureSize = (value) => (typeof value === 'number' ? value : Number(/\d+/.exec(value ?? '')?.[0] ?? 0));

/**
 * The two audits of an audit-readings job log, each with its exit code and failed checks (name -> violations).
 * null = the run did not finish that audit.
 */
export function auditReadings(log) {
  const clean = log.replace(/\u001b\[[0-9;]*m/g, '');
  const out = { coverage: null, substance: null };
  let from = 0;
  for (const [key, marker] of [['coverage', /AUDIT_COVERAGE_EXIT=(\d+)/], ['substance', /AUDIT_SUBSTANCE_EXIT=(\d+)/]]) {
    const end = marker.exec(clean.slice(from));
    if (!end) return out;
    const failures = new Map();
    for (const line of clean.slice(from, from + end.index).split('\n')) {
      const m = /\[FAIL\] (.+?)(?:\s+violations: (\d+)|\s+\((?!db=)(.*)\))?\s*$/.exec(line);
      if (!m) continue;
      // What follows a dash is this run's numbers, not the check's name: the two slots must match on the name.
      const [head, ...detail] = m[1].split(' \u2014 ');
      const name = head.replace(/\s*\(db=[^)]*\)/, '').trim();
      // A "9 group(s)" count sits where the pattern above reads it as part of the bracket, so it is read first.
      const groups = /(\d+) group\(s\)/.exec(line)?.[1];
      failures.set(name, Math.max(failures.get(name) ?? 0, Number(groups ?? m[2] ?? failureSize(detail.join(' ') || m[3])) || 1));
    }
    out[key] = { code: Number(end[1]), failures };
    from += end.index + end[0].length;
  }
  return out;
}

/**
 * An audit's exit code is trusted only when its failures explain it: 0 with none, or 1 with some named.
 * Anything else is a crash or an unreadable report, never a pass.
 */
export function auditBroken(code, failures) {
  if (code === 0 && failures.size === 0) return null;
  if (code === 1 && failures.size > 0) return null;
  return `exit ${code} with ${failures.size} failed check(s) read`;
}

/**
 * Staging against production: a failure production also has, no larger, does not come from this release
 * (OD-186 condition 1). A failure new on staging, or larger than on production, does.
 */
export function compareFailures(staging, prod, size = () => 0) {
  const worse = [];
  const shared = [];
  for (const [name, value] of staging) {
    if (!prod.has(name) || size(value) > size(prod.get(name))) worse.push(name);
    else shared.push(name);
  }
  return { worse, shared };
}

/**
 * Whether a comparison or audit log is the run to read: it printed this slot (the step's own output line, not the
 * echoed script text), the staging run judged against production, and, for staging, served the candidate.
 */
export function runMatches(log, { slot, candidate, releaseGate, prodSha }) {
  const printed = new RegExp(`slot=${slot} (?:base=https:\\S+ )?release=(\\S+)`).exec(log);
  if (!printed) return false;
  if (releaseGate && !/RELEASE_GATE: true/.test(log)) return false;
  // The release folder ends in `git rev-parse --short`, whose length varies, so the folder's sha is the prefix.
  const served = /-([0-9a-f]{7,40})$/.exec(printed[1])?.[1];
  if (slot === 'staging') return Boolean(served) && candidate.startsWith(served);
  return !prodSha || (Boolean(served) && prodSha.startsWith(served));
}

export function guardLines(log) {
  return log
    .split('\n')
    .map((l) => l.replace(/^\S+Z /, ''))
    .filter((l) => /^(SITE VALUES|Against |  (NEW|NEW-IPO|CHANGED|WORSE|NOT-COMPARED|COUNT) |COVERAGE FAIL|BASELINE FAIL|NO-WORSE FAIL|GUARD ERROR|REFUSED)/.test(l));
}

// D180 (owner, 27 Dec 2026): at most 10 fixes per release, and document reader changes ship in their own release.
export const MAX_FIXES = 10;
// The reader that turns a filing into values, and the version step that makes every document be read again.
export const isReaderPath = (f) => /^scraper\/scripts\/(?!test_)[^/]+\.py$|^scraper\/scripts\/requirements[\w-]*\.txt$|^scraper\/src\/services\/extractor-version-floors\.ts$/.test(f);
// Read only by `lhci autorun` in ci.yml and the perf:* npm scripts, never by the build, the start command or a
// deploy. Full names on purpose: any other file under web/ reaches the site.
const CI_ONLY_WEB = new Set(['web/lighthouserc.js', 'web/lighthouserc.json']);
const isShipped = (f) => !(CI_ONLY_WEB.has(f) || isDocPath(f) || isTestPath(f) || /^(\.github|\.claude|\.husky|scripts\/ci|scripts\/tests)\//.test(f));

/**
 * A fix = a pull request (or a commit without one) that changes running code which still differs from production.
 * A group PR is read through its members. A pull request whose files cannot be told is counted, never skipped.
 */
export function judgeReleaseSize({ pulls, parts, changed, gone = new Set() }) {
  const differs = new Set(changed);
  const inRelease = new Set(pulls.map((p) => p.number));
  const groups = pulls.filter((p) => groupMembers(p.body).length);
  const groupNumbers = new Set(groups.map((p) => p.number));
  const files = new Map(pulls.filter((p) => !groupNumbers.has(p.number)).map((p) => [`#${p.number}`, []]));
  for (const n of groups.flatMap((p) => groupMembers(p.body))) if (!inRelease.has(n) && !gone.has(n)) files.set(`#${n}`, []);
  for (const e of parts) {
    // A merge's own conflict fix is not a fix; a commit that no pull request brought is.
    if (groupNumbers.has(e.pr) || gone.has(e.pr) || (e.pr === null && !e.commits?.length)) continue;
    const id = e.pr === null ? `commit ${e.sha.slice(0, 12)}` : `#${e.pr}`;
    files.set(id, [...(files.get(id) ?? []), ...e.files]);
  }
  const reader = [];
  const other = [];
  for (const [id, all] of files) {
    const shipped = all.filter((f) => isShipped(f) && differs.has(f));
    if (all.length && !shipped.length) continue;
    (shipped.some(isReaderPath) ? reader : other).push(id);
  }
  const count = reader.length + other.length;
  const problems = [];
  if (count > MAX_FIXES) problems.push(`${count} fixes, at most ${MAX_FIXES} per release: ${capped([...reader, ...other], 40).join(' ')}`);
  if (reader.length && other.length) problems.push(`document reader changes ${reader.join(' ')} ship with other fixes ${capped(other).join(' ')}: reader changes need their own release`);
  return { ok: !problems.length, lines: problems.length ? problems : [`${count} fixes (at most ${MAX_FIXES}), ${reader.length} of them document reader changes`] };
}

/** The size check of a release, read from git: every unit on the line counts, with or without a PR number. */
export function sizeOfRelease({ prodSha, candidate, pulls, gone = new Set(), units, cwd = process.cwd() }) {
  const parts = attributeFiles(units ?? readCommits(prodSha, candidate, cwd), pulls, cwd);
  const diff = execFileSync('git', ['diff', '--name-only', '--no-renames', prodSha, candidate], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return judgeReleaseSize({ pulls: pulls.filter((p) => !gone.has(p.number)), parts, changed: diff.split('\n').filter(Boolean), gone });
}

export const reviewLine = (body) => /^\s*Review:\s*(.+)$/im.exec(body ?? '')?.[1]?.trim() ?? null;

export function renderBrief({ candidate, prodSha, stagingSha, shadow, startedIst, finishedIst, checks, prLines, warnings = [], stage }) {
  const v = verdict(checks);
  const full = v.ready ? 'GO-READY' : `NOT-READY: ${v.failed.join('; ')}`;
  // Stage 1 alone is never the release verdict, so it never says GO.
  const early = v.ready ? 'STAGE 1 PASS (no test site used; not the release verdict)' : `STAGE 1 NOT PASSED: ${v.failed.join('; ')}`;
  const result = stage === '1' ? early : full;
  const head = shadow ? `SHADOW (deploys nothing, not the release verdict): would be ${result}` : result;
  const out = [
    `# Release brief ${candidate.slice(0, 12)}`,
    '',
    `**${head}**`,
    '',
    ...warnings.flatMap((w) => [`**WARNING: ${w}**`, '']),
    `Candidate ${candidate}`,
    `Production serves ${prodSha} (rollback sha).${stagingSha ? ` Staging serves ${stagingSha}.` : ''}`,
    `Started ${startedIst}, finished ${finishedIst}.`,
    '',
    '| Check | Result |',
    '|---|---|',
    ...checks.map((c) => `| ${c.name} | ${c.status} |`),
  ];
  for (const c of checks) if (c.lines.length) out.push('', `## ${c.name}: ${c.status}`, ...c.lines.map((l) => `- ${l}`));
  out.push('', `## Pull requests in the release (${prLines.length})`, ...prLines.map((l) => `- ${l}`));
  return `${out.join('\n')}\n`;
}

export function capped(list, n = 25) {
  return list.length > n ? [...list.slice(0, n), `... and ${list.length - n} more (see the run log)`] : list;
}

// ---- the two stages ----

const DAY_MS = 24 * 3_600_000;
const tooOld = (iso, now) => !(now - Date.parse(iso) <= DAY_MS);
const sameSha = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));

/** Why stage 2 may not start, or null. `contains(older, newer)` = older is an ancestor of newer. */
export function stageRefusal({ record, candidate, prodSha, now, contains }) {
  if (!record) return 'stage 1 has not run (no stage 1 record): run --stage 1 on this version first';
  if (record.candidate !== candidate) return `stage 1 ran on the other version ${String(record.candidate).slice(0, 12)}, not ${candidate.slice(0, 12)}`;
  if (record.passed !== true) return `stage 1 did not pass on this version: ${(record.failed ?? []).join('; ')}`;
  if (tooOld(record.finishedAt, now)) return `stage 1 finished ${record.finishedAt}, older than 24 h: run it again`;
  // The release holding the test site usually goes live in between. Stage 1 still covers the change only when live
  // moved toward this version: what is left to release is then part of what stage 1 read.
  if (prodSha !== record.prodSha && !(contains(record.prodSha, prodSha) && contains(prodSha, candidate))) {
    return `production moved from ${String(record.prodSha).slice(0, 12)} to ${prodSha.slice(0, 12)}, which is not on the way to this version: run stage 1 again`;
  }
  return null;
}

const CI_CHECK = 'CI on the version';
const BROWSER_STEP = 'Run E2E tests';
// Each must have run and passed: a green or browser-only-red run that skipped one proves nothing about it.
const REQUIRED_STEPS = ['Build', 'Run Lighthouse CI Performance Tests'];

/** Only the browser step may be red: old browser failures are judged by the two test lists (D178). */
export function judgeCi({ run, jobs, candidate }) {
  if (!run) return check(CI_CHECK, 'NOT RUN', ['no ci.yml run of this version']);
  if (run.head_sha !== candidate) return check(CI_CHECK, 'FAIL', [`the run is of ${run.head_sha.slice(0, 12)}, not of this version: ${run.html_url}`]);
  if (run.status !== 'completed') return check(CI_CHECK, 'NOT RUN', [`still ${run.status}: ${run.html_url}`]);
  const steps = jobs.flatMap((j) => j.steps ?? []);
  const unproven = REQUIRED_STEPS.filter((n) => !steps.some((s) => s.name === n && s.conclusion === 'success'))
    .map((n) => `${n} (${steps.find((s) => s.name === n)?.conclusion ?? 'not in the run'})`);
  const red = steps.filter((s) => s.conclusion === 'failure').map((s) => s.name);
  if (unproven.length) return check(CI_CHECK, 'FAIL', [`required step(s) not passed: ${unproven.join(', ')}${red.length ? `; red: ${red.join(', ')}` : ''}: ${run.html_url}`]);
  if (run.conclusion === 'success') return check(CI_CHECK, 'PASS', [run.html_url]);
  if (run.conclusion === 'failure' && red.length && red.every((n) => n === BROWSER_STEP)) {
    return check(CI_CHECK, 'PASS', [`only "${BROWSER_STEP}" is red; browser tests are judged by the two test lists (D178): ${run.html_url}`]);
  }
  return check(CI_CHECK, 'FAIL', [`${run.conclusion}: ${red.join(', ') || 'no failed step named'}: ${run.html_url}`]);
}

const LIVE_CHECK = 'Live values: this version against live (D179)';

/**
 * The report of live-value-check.py. A value it cannot pass is listed for the release review, as before; it is
 * not a new stop. A report of another version, another live version or another day does not count.
 */
export function judgeLiveValues({ report, candidate, prodSha, now }) {
  if (!report) return inputMissing(LIVE_CHECK, [`input missing: --live-values <file> (live-value-check.py run --base ${prodSha.slice(0, 12)} --head ${candidate.slice(0, 12)} --report <file>)`]);
  const wrong = [];
  if (!sameSha(report.head, candidate)) wrong.push(`the report is of version ${String(report.head).slice(0, 12)}`);
  if (!sameSha(report.base, prodSha)) wrong.push(`the report is against ${String(report.base).slice(0, 12)}, live is ${prodSha.slice(0, 12)}`);
  if (tooOld(report.takenAt, now)) wrong.push(`the live values were read ${report.takenAt}, older than 24 h`);
  if (wrong.length) return check(LIVE_CHECK, 'FAIL', wrong);
  if (report.verdict === 'PASS' && !report.partial && !report.unexercised?.length) return check(LIVE_CHECK, 'PASS', ['verdict PASS']);
  const values = (report.findings ?? []).filter((f) => ['FAIL', 'CANNOT'].includes(f.verdict));
  return check(LIVE_CHECK, 'LISTED', [
    `verdict ${report.verdict}: the release review judges each line below`,
    // A release compares against live with --base, which the report marks the same way as a narrowed --slugs run.
    ...(report.partial ? [`marked partial (--base or --slugs): ${report.slugs?.length ?? 0} IPOs read (${capped(report.slugs ?? [], 30).join(', ')}); the review checks that is every current IPO`] : []),
    ...capped(values.map((f) => `${f.verdict} ${f.at}: ${f.why}`), 40),
    ...Object.entries(report.unjudged ?? {}).map(([slug, why]) => `not judged ${slug}: ${why}`),
    ...(report.unexercised ?? []).map((f) => `not run by the check, needs its tester line: ${f}`),
  ]);
}

// GitHub drops the older waiting run of a queue when a new one arrives, so a waiting run means: wait.
export const queueBusy = (runs) => runs.some((r) => ['queued', 'pending', 'waiting', 'requested'].includes(r.status));

// ---- finishing a run made on GitHub ----

/** An earlier pre-flight pass stands only while live is what stage 1 read; without that record nobody can tell. */
export const needsFreshPreflight = ({ offGithub, record, prodSha }) => Boolean(offGithub) || (Boolean(record) && record.prodSha !== prodSha);

const STAGE_1 = 'Stage 1 passed on this version';
const TESTS_CHECK = 'Code tests on production and the candidate (D178)';
const COMPARISON = 'Chittorgarh list comparison (staging against production)';
const AUDITS = 'Coverage and substance audits';
const SITE_AUDIT = 'Public-site audit (audit:prod)';
const STATE_CHECK = 'Tracker state names the live version';
const PICKS = 'Cherry-picked changes are the reviewed ones';
const UNREVIEWED = 'Changes without a review record';

/** Why the saved run may not be finished, or null. Its results hold only for what it read. */
export function completeRefusal({ saved, candidate, prodSha, stagingSha, shadow, now }) {
  if (saved.candidate !== candidate) return `it checked the other version ${String(saved.candidate).slice(0, 12)}`;
  if (saved.prodSha !== prodSha) return `production moved from ${String(saved.prodSha).slice(0, 12)} to ${prodSha.slice(0, 12)}: run it again`;
  if (saved.stagingSha !== stagingSha) return `the test site moved from ${String(saved.stagingSha).slice(0, 12)} to ${String(stagingSha).slice(0, 12)}: run it again`;
  if (saved.shadow && !shadow) return 'it was a shadow run, which is never a release verdict';
  if (tooOld(saved.finishedAt, now)) return `it finished ${saved.finishedAt}, older than 24 h: run it again`;
  return null;
}

/** Every saved result stays, except one that lacked a file, failed only on items the missing list may hold, or is named in `rejudge`. */
export async function finishChecks(saved, again, rejudge = []) {
  const out = [];
  for (const c of saved) {
    const redo = c.status === 'INPUT MISSING' || c.listCouldClear === true || rejudge.includes(c.name);
    out.push(redo && again[c.name] ? await again[c.name](c) : c);
  }
  return out;
}

// ---- the result in the job log ----

const RESULT = 'RELEASE-RESULT';
export const RESULT_LIMIT = 1_000_000; // characters in the log
// Each scheme is bounded: an unbounded one is quadratic on a long run of letters.
const SECRETS = [
  ['GitHub token', /gh[pousr]_[\w.-]{30,}|github_pat_\w{40,}/],
  ['URL with a password', /[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:"'@]*:[^\s/"'@]+@/i],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY/],
];
const digest = (text) => createHash('sha256').update(text).digest('hex');

// The kind and the place of the first secret, never its text: the refusal is printed into the same public log.
function findSecret(value, token, at = '') {
  const kindOf = (text) => (token && text.includes(token) ? 'the run token' : SECRETS.find(([, re]) => re.test(text))?.[0]);
  if (typeof value === 'string') {
    const kind = kindOf(value);
    return kind ? `${kind} at ${at}` : null;
  }
  for (const [key, child] of Object.entries(value ?? {})) {
    const keyKind = kindOf(key);
    if (keyKind) return `${keyKind} at a key of ${at || 'the top level'}`;
    const found = findSecret(child, token, Array.isArray(value) ? `${at}[${key}]` : at ? `${at}.${key}` : key);
    if (found) return found;
  }
  return null;
}

/** checks.json as log lines. The log is public, so a value that looks like a secret stops it. */
export function packResult(json, env = process.env) {
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('the result is not JSON: not printed'); // a parse error quotes the text
  }
  const found = findSecret(parsed, env.GH_TOKEN);
  if (found) throw new Error(`the result looks like it holds a secret (${found}): not printed`);
  const body = gzipSync(json).toString('base64');
  if (body.length > RESULT_LIMIT) throw new Error(`the result is ${body.length} characters, over the size limit ${RESULT_LIMIT}: not printed`);
  return [`${RESULT} BEGIN ${body.length}`, ...body.match(/.{1,200}/g).map((b) => `${RESULT} ${b}`), `${RESULT} END ${digest(json)}`].join('\n');
}

export function unpackResult(log) {
  const lines = [...log.matchAll(/^\uFEFF?(?:\d{4}-\d\d-\d\dT[\d:.]+Z )?RELEASE-RESULT (.+?)\r?$/gm)].map((m) => m[1]);
  if (!lines.length) throw new Error('the job log holds no result');
  const size = /^BEGIN (\d+)$/.exec(lines[0])?.[1];
  const sum = /^END ([0-9a-f]{64})$/.exec(lines.at(-1))?.[1];
  const body = lines.slice(1, -1).join('');
  const refused = () => new Error('the result in the job log is cut or altered');
  if (!size || !sum || body.length !== Number(size) || body.length > RESULT_LIMIT) throw refused();
  let json;
  try {
    json = gunzipSync(Buffer.from(body, 'base64'), { maxOutputLength: 50 * RESULT_LIMIT }).toString('utf8');
  } catch {
    throw refused();
  }
  if (digest(json) !== sum) throw refused();
  return json;
}

// A run of other code could print any verdict: only main's runs, or a run of the very commit doing the reading.
function runRefusal(run, head) {
  if (run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO) return 'it is from another repository';
  if (run.path !== '.github/workflows/release-brief.yml') return `it is a run of another workflow (${run.path})`;
  if (run.event !== 'workflow_dispatch') return `it was not started by hand (${run.event})`;
  if (run.status !== 'completed') return `it has not ended (${run.status})`;
  if (run.head_branch !== 'main' && run.head_sha !== head) return `it was not started on main (${run.head_branch})`;
  return null;
}

export async function fetchResult(runId, { get = api, head }) {
  const why = runRefusal(await get(`actions/runs/${runId}`), head);
  if (why) throw new Error(`run ${runId} is refused: ${why}`);
  const { jobs } = await get(`actions/runs/${runId}/jobs?per_page=50`);
  const job = jobs.find((j) => j.name === 'Release brief');
  if (!job) throw new Error(`run ${runId} has no Release brief job`);
  const saved = JSON.parse(unpackResult(await get(`actions/jobs/${job.id}/logs`, { text: true })));
  if (saved.run !== String(runId)) throw new Error(`run ${runId} printed the result of run ${saved.run}`);
  return saved;
}

// ---- collectors ----

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ist = (d = new Date()) => `${new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ')} IST`;
const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();

const DROPPED = ['EPIPE', 'ECONNRESET', 'UND_ERR_SOCKET'];

/** A read whose pooled connection the server had already closed is sent once more; a write never is. */
export async function getWithRetry(url, options = {}, send = fetch) {
  try {
    return await send(url, options);
  } catch (err) {
    if ((options.method ?? 'GET') !== 'GET' || !DROPPED.includes(err.cause?.code)) throw err;
    return send(url, options);
  }
}

export async function api(path, { method = 'GET', body, text = false } = {}, send = fetch) {
  const res = await getWithRetry(`https://api.github.com/repos/${REPO}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120_000),
  }, send);
  if (!res.ok) throw new Error(`GitHub ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  if (res.status === 204) return null;
  return text ? res.text() : res.json();
}

const runsOf = async (workflow, query = '') => (await api(`actions/workflows/${workflow}/runs?per_page=50${query}`)).workflow_runs;

async function waitFor(runId, minutes) {
  const until = Date.now() + minutes * 60_000;
  for (;;) {
    const run = await api(`actions/runs/${runId}`);
    if (run.status === 'completed') return run;
    if (Date.now() > until) throw new Error(`run ${run.html_url} still ${run.status} after ${minutes} min`);
    await sleep(30_000);
  }
}

// Dispatches and returns the finished run. A new run is one whose id was not listed before the dispatch.
async function dispatch(workflow, ref, inputs, minutes = 40) {
  const before = new Set((await runsOf(workflow, '&event=workflow_dispatch')).map((r) => r.id));
  await api(`actions/workflows/${workflow}/dispatches`, { method: 'POST', body: { ref, inputs } });
  for (let i = 0; i < 40; i += 1) {
    await sleep(6000);
    const fresh = (await runsOf(workflow, '&event=workflow_dispatch')).filter((r) => !before.has(r.id));
    if (fresh.length) return waitFor(fresh[fresh.length - 1].id, minutes);
  }
  throw new Error(`${workflow}: the dispatched run never appeared`);
}

// Job by job, never joined: one scheduled comparison run holds a production job and a staging job, and a joined log
// would answer for both slots with the same lines. A job that never ran has no log.
async function jobLogs(runId) {
  const { jobs } = await api(`actions/runs/${runId}/jobs?per_page=50`);
  const out = [];
  for (const j of jobs.filter((x) => !['cancelled', 'skipped'].includes(x.conclusion))) {
    out.push({ conclusion: j.conclusion, log: await api(`actions/jobs/${j.id}/logs`, { text: true }) });
  }
  return out;
}

async function servedSha(base) {
  const res = await getWithRetry(`${base}/api/version?cb=${Date.now()}`, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${base}/api/version: HTTP ${res.status}`);
  const j = await res.json();
  const sha = j?.data?.sha ?? j?.sha;
  if (!/^[0-9a-f]{7,40}$/.test(sha ?? '')) throw new Error(`${base}/api/version names no sha`);
  return sha;
}

// Not execFileSync: a blocked event loop leaves connections the server has closed looking open, and the next
// request dies with EPIPE (run 52281087479, the rollback check after the public-site audits).
export function runNode(script, args = [], env = {}) {
  return new Promise((resolve) => {
    execFile('node', [script, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024, timeout: 45 * 60_000 }, (err, stdout, stderr) => { // install-order-ok: every script passed here imports node builtins and scripts/lib only
      if (!err) return resolve({ code: 0, out: stdout });
      return resolve({ code: typeof err.code === 'number' ? err.code : 2, out: `${stdout ?? ''}\n${stderr ?? ''}` });
    });
  });
}

function stagingCheck(candidate, stagingSha) {
  const full = git(['rev-parse', `${stagingSha}^{commit}`]);
  if (full === candidate) return check('Candidate is on staging', 'PASS');
  const diff = git(['diff', '--name-only', candidate, full]).split('\n').filter(Boolean);
  const code = diff.filter((f) => !isDocPath(f));
  if (code.length === 0) return check('Candidate is on staging', 'PASS', [`staging serves ${full.slice(0, 12)}, which differs from the candidate in documents only`]);
  return check('Candidate is on staging', 'FAIL', [`staging serves ${full.slice(0, 12)}, which differs from the candidate in ${code.length} code file(s): ${capped(code, 5).join(', ')}`]);
}

/** Every overlapping file by name; documents and tests are marked, never only counted. */
export function overlapLines(ov) {
  const other = (f) => (isDocPath(f) ? ' (document)' : isTestPath(f) ? ' (test)' : '');
  const source = ov.filter((o) => !other(o.file));
  const rest = ov.filter((o) => other(o.file));
  return [
    `${source.length} source files changed by 2+ PRs; ${rest.length} more are documents or tests`,
    ...[...source, ...rest].map((o) => `${o.file}${other(o.file)}: ${o.prs.map((n) => `#${n}`).join(' ')}`),
  ];
}

/** none = no record proves the final head was reviewed. An exempt or script-only PR needs the gate run instead. */
export function reviewGaps(pulls, records, gatePassed, contains, all = pulls, handEdited = null) {
  const exempt = (p) => gatePassed.get(p.number) && (isExemptBody(p.body) || /^\s*Review:\s*SCRIPT\s*@/im.test(p.body ?? ''));
  const passedSha = (n) => {
    const last = latestFor(records, n);
    return last && String(last.verdict).startsWith('PASS') ? last.sha : null;
  };
  // A group or merge-only head: each member (or the PR itself) passed, and nothing since was changed by hand.
  const covered = (p, seen = new Set()) => {
    if (exempt(p)) return true;
    const direct = reviewOf(p, records, all, contains);
    if (direct.ok) return true;
    // A record that refuses this head is final, whatever an older PASS covered.
    if (direct.refused || !handEdited || seen.has(p.number)) return false;
    seen.add(p.number);
    const members = groupMembers(p.body);
    const own = passedSha(p.number);
    if (latestFor(records, p.number) && !own) return false;
    let heads;
    if (members.length) {
      const found = members.map((n) => all.find((q) => q.number === n));
      if (!found.every((q) => q && covered(q, seen))) return false;
      heads = found.map((q) => q.head.sha);
    } else {
      if (!own) return false;
      heads = [own];
    }
    return handEdited(p, [...heads, ...(own ? [own] : [])]).length === 0;
  };
  const none = [];
  for (const p of pulls) if (!covered(p)) none.push(`#${p.number}: ${reviewOf(p, records, all, contains).why}`);
  return none;
}

async function changes(candidate, prodSha, reviewFiles) {
  const read = readCommits(prodSha, candidate);
  const page = (n) => api(`pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${n}`);
  const closed = await closedPullsSince(page, releaseSinceIso(prodSha, candidate));
  const inRange = pullsInRelease(closed, releaseShas(prodSha, candidate));
  const found = findPicks(read, inRange);
  if (found.length) git(['fetch', '-q', 'origin', 'main']);
  const resolved = await resolvePicks(read, found, {
    pulls: inRange,
    closed,
    pullsOfCommit: (sha) => api(`commits/${sha}/pulls`),
    pullOf: (n) => api(`pulls/${n}`),
  });
  const { pulls, picks } = resolved;
  assertUnitsListed(resolved.units, pulls);
  // A commit and its exact revert are both out of the release, whoever wrote them.
  const cancelled = cancelledByRevert(resolved.units);
  const units = resolved.units.filter((u) => !cancelled.has(u.sha));
  const takenOut = new Set(resolved.units.filter((u) => cancelled.has(u.sha) && u.pr !== null).map((u) => u.pr));
  for (const u of units) takenOut.delete(u.pr);

  const parts = attributeFiles(units.filter((c) => c.pr !== null), pulls);
  // A group PR's content is its members, so it is judged through them and never called reverted itself.
  const reverted = pulls.filter((p) => !groupMembers(p.body).length && (takenOut.has(p.number) || isReverted(p.number, parts.filter((e) => e.pr === p.number).flatMap((e) => e.commits), prodSha, candidate)));
  const gone = new Set(reverted.map((p) => p.number));
  const live = pulls.filter((p) => !gone.has(p.number));
  const revertedCheck = check('Reverted: in the history, not in the release', reverted.length ? 'LISTED' : 'PASS', reverted.map((p) => `#${p.number} ${p.title}: a commit in the range takes it out and none of its added lines is left`));
  const overlapCheck = check('Overlapping files', 'LISTED', overlapLines(overlaps(parts.filter((e) => !gone.has(e.pr)))));

  const sized = sizeOfRelease({ prodSha, candidate, pulls, gone, units });
  const sizeCheck = check('Release size and reader split (D180)', sized.ok ? 'PASS' : 'FAIL', sized.lines);

  const trunk = git(['log', '--first-parent', '--format=%H', `${prodSha}..${candidate}`]).split('\n').filter(Boolean).reverse();
  const prLines = [];
  const gatePassed = new Map();
  for (const p of pulls) {
    const runs = await runsOf('review-gate.yml', `&head_sha=${p.head.sha}`);
    gatePassed.set(p.number, runs.some((r) => r.conclusion === 'success'));
    prLines.push(`#${p.number} ${p.head.sha.slice(0, 12)}${gone.has(p.number) ? ' REVERTED' : ''} review gate ${gatePassed.get(p.number) ? 'passed' : 'DID NOT PASS'}; review line: ${reviewLine(p.body) ?? 'none'}; ${p.title}`);
  }

  const differs = [];
  const picksCheck = await guarded('Cherry-picked changes are the reviewed ones', () => {
    const name = 'Cherry-picked changes are the reviewed ones';
    const picked = picks.filter((p) => !cancelled.has(p.sha));
    if (!picked.length) return check(name, 'PASS', ['no commit of this release is a cherry-pick']);
    const records = reviewFiles.length ? readReviews(reviewFiles) : [];
    const lines = [];
    let status = 'PASS';
    for (const p of picked) {
      const id = `${p.pr === null ? 'no pull request' : `#${p.pr}`} (${p.sha.slice(0, 12)} from ${p.from.slice(0, 12)})`;
      if (p.pull) fetchHead(p.pull);
      const judged = judgePick(p, p.pull);
      if (judged.ok && p.pr !== null) continue;
      differs.push(p);
      const why = judged.ok ? 'no merged pull request has this source commit' : `${judged.why}${judged.files.length ? `: ${capped(judged.files, 10).join(', ')}` : ''}`;
      const record = p.pr !== null && !exportProblem(records) ? pickReviewRecord(records, { pr: p.pr, shas: [candidate, p.sha] }) : null;
      lines.push(`${id}: ${why}${record ? ` (read by ${record.id}, ${record.verdict})` : ''}`);
      if (record) continue;
      if (!reviewFiles.length) status = status === 'FAIL' ? status : 'INPUT MISSING';
      else status = 'FAIL';
    }
    if (status === 'INPUT MISSING') lines.unshift('input missing: --reviews <file> (whether a review on this candidate read these cannot be told)');
    return check(name, status, [`${picked.length} cherry-picked commit(s); ${picked.length - differs.length} are exactly the reviewed change`, ...lines]);
  });

  const reviewCheck = await guarded('Changes without a review record', () => {
    const name = 'Changes without a review record';
    const noPr = units.filter((u) => u.pr === null).map((c) => `commit ${c.sha.slice(0, 12)} has no PR: ${c.subject}`);
    const missing = 'input missing: --reviews <file> (the tracker review records, exported by the release thread)';
    if (!reviewFiles.length) return noPr.length ? check(name, 'FAIL', [missing, ...noPr]) : inputMissing(name, [missing]);
    const records = readReviews(reviewFiles);
    const problem = exportProblem(records);
    const read = `${records.length} review records read; newest ${records.length ? ist(new Date(newestRecord(records))) : 'none'}`;
    if (problem) return noPr.length ? check(name, 'FAIL', [problem, read, ...noPr]) : inputMissing(name, [`input missing: ${problem}`, read]);
    const handEdited = handEditedFrom({
      before: beforeLanding(trunk),
      // A member's head must be in the clone too, or its commits would read as hand-made.
      fetched: (p) => {
        for (const n of groupMembers(p.body)) {
          const member = pulls.find((q) => q.number === n);
          if (member) fetchHead(member);
        }
        return fetchHead(p);
      },
      present,
    });
    const none = reviewGaps(live, records, gatePassed, (head, sha) => isAncestor(head, sha), pulls, handEdited);
    none.push(...noPr);
    return check('Changes without a review record', none.length ? 'FAIL' : 'PASS', [read, ...none]);
  });

  const secretCheck = await guarded('Secret scan', async () => {
    const read = [];
    for (const p of live) read.push({ number: p.number, head: p.head, base: p.base, runs: await runsOf('secret-scan.yml', `&head_sha=${p.head.sha}`) });
    const judged = judgeSecretScan(read, ownScan(beforeLanding(trunk)));
    // What a pick added beyond its reviewed change was scanned by no PR run.
    const picked = picks.filter((p) => !cancelled.has(p.sha));
    const byHand = units.filter((u) => u.pr === null && !picked.some((p) => p.sha === u.sha));
    const dirty = [...picked, ...byHand].filter((p) => !scanRange(`${p.sha}^...${p.sha}`));
    const ok = judged.ok && !dirty.length;
    return check('Secret scan', ok ? 'PASS' : 'FAIL', [...judged.lines, ...dirty.map((p) => `the scan of commit ${p.sha.slice(0, 12)} did not pass`)]);
  });

  const migrations = git(['diff', '--name-only', '--diff-filter=A', prodSha, candidate, '--', 'web/drizzle']).split('\n').filter((f) => f.endsWith('.sql'));
  const migrationCheck = check('Migrations, in file order', 'LISTED', migrations.length ? migrations : ['none']);
  return { checks: [sizeCheck, secretCheck, picksCheck, reviewCheck, revertedCheck, overlapCheck, migrationCheck], prLines };
}

// What main already held before the PR landed.
const beforeLanding = (trunk) => (p) => `${trunk.find((t) => isAncestor(p.head.sha, t)) ?? p.merge_commit_sha}^1`;

const fetchHead = (p) => {
  if (!present(p.head.sha)) git(['fetch', '-q', 'origin', `pull/${p.number}/head`]);
  return p.head.sha;
};

/** Scans the added lines of a PR that CI never scanned; throws when they cannot be read or hold a credential. */
const ownScan = (before) => (p) => {
  const head = fetchHead(p);
  const base = before(p);
  if (!git(['rev-list', head, '--not', base]).trim()) throw new Error('no commit of its own was found to scan');
  execFileSync('node', [SECRET_SCRIPT, '--range', `${base}...${head}`], { stdio: 'ignore' }); // install-order-ok: node builtins only
};

const SECRET_SCRIPT = fileURLToPath(new URL('../check-staged-secrets.js', import.meta.url));

function scanRange(range) {
  try {
    execFileSync('node', [SECRET_SCRIPT, '--range', range], { stdio: 'ignore' }); // install-order-ok: node builtins only
    return true;
  } catch {
    return false;
  }
}

const present = (sha) => {
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const REVIEW_GO = 'Release review GO after the last proof and audit';

function reviewGo(candidate, args) {
  if (!args.reviews.length) return inputMissing(REVIEW_GO, ['input missing: --reviews <file> (the exported review records)']);
  const got = judgeReleaseGo({ records: readReviews(args.reviews), candidate });
  return check(REVIEW_GO, got.ok ? 'PASS' : 'FAIL', [got.why]);
}

async function currentIpos(now) {
  const slugs = [];
  for (let page = 1; page <= 50; page += 1) {
    const res = await fetch(`${STAGING}/api/ipos?limit=100&page=${page}`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`${STAGING}/api/ipos page ${page}: HTTP ${res.status}`);
    const body = await res.json();
    slugs.push(...body.data.filter((i) => inRereadScope(i, now)).map((i) => i.slug));
    if (!body.pagination.hasMore) return slugs;
  }
  throw new Error('the IPO list did not end after 50 pages');
}

async function rereads(candidate, prodSha, mode) {
  const name = 'Current IPO documents read by the new reader (D177)';
  const floors = 'scraper/src/services/extractor-version-floors.ts';
  const required = versionSteps(git(['show', `${prodSha}:${floors}`]), git(['show', `${candidate}:${floors}`]));
  if (!Object.keys(required).length) return check(name, 'PASS', judgeReread({ required, scope: [], readings: new Map() }).lines);
  const scope = await currentIpos(Date.now());
  const logs = [];
  if (!mode.shadow) {
    // The reading is SELECT only and runs main's copy, which prints the reader version per document.
    for (let i = 0; i < scope.length; i += 8) {
      const run = await dispatch('provenance-readings.yml', 'main', { slot: 'staging', slugs: scope.slice(i, i + 8).join(','), tables: 'core' });
      logs.push(...(await jobLogs(run.id)).map((j) => j.log));
    }
  } else {
    const done = (await runsOf('provenance-readings.yml')).filter((r) => r.status === 'completed' && r.conclusion !== 'cancelled' && r.created_at >= mode.since);
    for (const run of done.slice(0, 12).reverse()) {
      logs.push(...(await jobLogs(run.id)).filter((j) => /SLOT: staging\b/.test(j.log)).map((j) => j.log));
    }
  }
  const got = judgeReread({ required, scope, readings: parseReadings(logs) });
  return check(name, got.status, got.lines);
}

// The pre-flight shares the live deploy queue with the release that holds the test site.
async function liveQueueFree(minutes = 20) {
  const until = Date.now() + minutes * 60_000;
  for (;;) {
    let busy = false;
    for (const w of ['deploy-linux.yml', 'release-preflight.yml', 'audit-readings.yml', 'provenance-readings.yml']) busy ||= queueBusy(await runsOf(w));
    if (!busy) return;
    if (Date.now() > until) throw new Error(`another run is still waiting in a server queue after ${minutes} min: run again later`);
    await sleep(60_000);
  }
}

async function ciCheck(candidate, ref, shadow) {
  let run = (await runsOf('ci.yml', `&head_sha=${candidate}`)).find((r) => r.conclusion !== 'cancelled') ?? null;
  if (!shadow && !run) run = await dispatch('ci.yml', ref, {});
  else if (!shadow && run.status !== 'completed') run = await waitFor(run.id, 40);
  const jobs = run?.status === 'completed' ? ((await api(`actions/runs/${run.id}/jobs?per_page=50`)).jobs ?? []) : [];
  return judgeCi({ run, jobs, candidate });
}

const PREFLIGHT = 'Pre-flight (production settings and migration replay)';
const PREFLIGHT_TITLE = 'Release pre-flight slot=prod';

// The newest finished pre-flight of this version decides: an older pass never covers a later failure.
function judgePreflight(runs, candidate) {
  const finished = runs.filter((r) => r.head_sha === candidate && r.display_title === PREFLIGHT_TITLE && r.status === 'completed' && r.conclusion !== 'cancelled');
  const newest = finished.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
  if (newest && newest.conclusion !== 'success') return { ok: false, reason: `the newest pre-flight of this version did not pass (${newest.conclusion}): ${newest.html_url}` };
  return findPassingPreflight(runs, candidate, 24, Date.now());
}

/** `fresh` = live moved since stage 1, so an earlier pass judged another live state. */
export async function preflightCheck({ candidate, list, start, shadow, fresh = false }) {
  let found = judgePreflight(await list(), candidate);
  if ((fresh || !found.ok) && !shadow) {
    const run = await start();
    if (run.conclusion !== 'success') return check(PREFLIGHT, 'FAIL', [`the pre-flight started now ended ${run.conclusion}: ${run.html_url}`]);
    found = judgePreflight(await list(), candidate);
  }
  return found.ok ? check(PREFLIGHT, 'PASS', [`${found.url} (${found.ageH.toFixed(1)} h old)`]) : check(PREFLIGHT, 'FAIL', [found.reason]);
}

function preflight(candidate, ref, shadow, { fresh = false, waitForQueue = false } = {}) {
  return preflightCheck({
    candidate, shadow, fresh,
    list: () => runsOf('release-preflight.yml', `&head_sha=${candidate}`),
    start: async () => {
      if (waitForQueue) await liveQueueFree();
      return dispatch('release-preflight.yml', ref, { slot: 'prod' });
    },
  });
}

// The run of one slot to judge, with its log. A live brief starts it; a shadow takes the newest finished one the
// release already made. Either way the log must name the slot, so another slot's run is never read in its place.
export async function slotRun(workflow, ref, slot, inputs, { shadow, since, candidate, prodSha, pinned }) {
  // The comparison guard prints its code folder, not what production serves, so only the audit run is tied to it.
  const tied = workflow === 'audit-readings.yml' ? prodSha : undefined;
  const names = (log) => runMatches(log, { slot, candidate, releaseGate: inputs.release_gate === 'true', prodSha: tied });
  const jobOf = async (run) => {
    const job = (await jobLogs(run.id)).find((j) => names(j.log));
    return job ? { run, log: job.log, conclusion: job.conclusion } : null;
  };
  // Finishing a saved run reads that run's own runs: a later one may pass where they did not.
  if (pinned) return pinned[slot] ? jobOf(await api(`actions/runs/${pinned[slot]}`)) : null;
  if (!shadow) return jobOf(await dispatch(workflow, ref, inputs));
  const done = (await runsOf(workflow)).filter((r) => r.status === 'completed' && !['cancelled', 'skipped'].includes(r.conclusion) && r.created_at >= since);
  for (const run of done.slice(0, 8)) {
    const got = await jobOf(run);
    if (got) return got;
  }
  return null;
}

const noRun = (slot, since) => `no finished ${slot} run of this candidate since ${ist(new Date(since))}`;

async function comparison(ref, mode) {
  const name = COMPARISON;
  const lines = [];
  let status = 'PASS';
  const runs = {};
  // Production first: the staging run is judged against the stored production run.
  for (const inputs of [{ slot: 'prod' }, { slot: 'staging', release_gate: 'true' }]) {
    if (inputs.slot === 'prod' && mode.prodIsCandidate) {
      status = 'NOT RUN';
      lines.push('production already serves the candidate: a production run now would compare the candidate with itself');
      continue;
    }
    const got = await slotRun('reference-diff-guard.yml', ref, inputs.slot, inputs, mode);
    if (!got) {
      if (!mode.shadow) return check(name, 'FAIL', [...lines, `the ${inputs.slot} run is not of this slot and candidate`]);
      status = status === 'FAIL' ? status : 'NOT RUN';
      lines.push(noRun(inputs.slot, mode.since));
      continue;
    }
    runs[inputs.slot] = got.run.id;
    const log = guardLines(got.log);
    lines.push(`${inputs.slot}: ${got.conclusion} ${got.run.html_url}`, ...capped(log.map((l) => `${inputs.slot} ${l.trim()}`), 30));
    if (inputs.slot === 'staging' && got.conclusion !== 'success') {
      const judged = judge('comparison', comparisonRed(log), got.conclusion === 'failure' ? mode.knownRed : []);
      lines.push(...judged.lines);
      if (got.conclusion !== 'failure') status = 'FAIL';
      else if (!judged.ok && status !== 'FAIL') {
        status = knownRedStatus(false, mode);
        if (status === 'INPUT MISSING') lines.push(KNOWN_RED_MISSING);
      }
    }
    if (inputs.slot === 'prod' && !log.some((l) => l.startsWith('Against '))) status = 'FAIL';
  }
  return { ...check(name, status, lines), runs };
}

async function auditRuns(ref, mode) {
  const name = AUDITS;
  const read = {};
  const links = [];
  let stagingLog = '';
  const runs = {};
  for (const slot of ['prod', 'staging']) {
    const got = await slotRun('audit-readings.yml', ref, slot, { slot }, mode);
    if (!got && slot === 'prod') mode.warnings.push(`no production audit run matched this cut since ${ist(new Date(mode.since))}: staging cannot be judged against production`);
    if (!got) return check(name, mode.shadow ? 'NOT RUN' : 'FAIL', [mode.shadow ? noRun(slot, mode.since) : `the ${slot} run is not of this slot and candidate`]);
    runs[slot] = got.run.id;
    read[slot] = auditReadings(got.log);
    if (slot === 'staging') stagingLog = got.log;
    links.push(`${slot}: ${got.run.html_url}`);
    for (const audit of ['coverage', 'substance']) {
      const one = read[slot][audit];
      const broken = one ? auditBroken(one.code, one.failures) : 'did not finish';
      if (broken) return check(name, 'FAIL', [...links, `${slot} ${audit} audit: ${broken}`]);
    }
  }
  const merged = (r) => new Map(['coverage', 'substance'].flatMap((a) => [...r[a].failures].map(([n, v]) => [`${a}: ${n}`, v])));
  const staging = merged(read.staging);
  const prod = merged(read.prod);
  const { worse, shared } = compareFailures(staging, prod, failureSize);
  const judged = judgeAuditFailures(staging, prod, stagingLog, mode.knownRed);
  const status = knownRedStatus(judged.ok, { knownRedGiven: mode.knownRedGiven, worse: worse.length });
  const listCouldClear = status === 'FAIL' && !mode.knownRedGiven;
  return { runs, listCouldClear, ...check(name, status, [
    ...(status === 'INPUT MISSING' ? [KNOWN_RED_MISSING] : []),
    ...links,
    ...judged.lines,
    ...worse.map((n) => `new or larger on staging: ${n} (staging ${staging.get(n)}, production ${prod.get(n) ?? 0})`),
    ...shared.map((n) => `failing on production too: ${n} (staging ${staging.get(n)}, production ${prod.get(n)})`),
  ]) };
}

const auditFinished = (out) => /^=== \d+\/\d+ passed, \d+ failed ===$/m.test(out);
const auditTail = (out) => out.trim().slice(-200);

/**
 * A run that did not finish is run once more (release 5: it died on one request, then passed by hand). A run that
 * finished is never repeated, and a check the dead run already failed stays failed on staging. On production such a
 * failure is only noted: production's failures excuse staging's, and a run that died may not excuse anything.
 */
export async function auditProd(known, knownRedGiven, run = runNode) {
  const name = SITE_AUDIT;
  const failures = { notes: [] };
  for (const [slot, base] of [['prod', PROD], ['staging', STAGING]]) {
    const audit = () => run('scripts/audit-prod.mjs', [], { BASE_URL: base });
    let got = await audit();
    let early = new Map();
    if (!auditFinished(got.out)) {
      const dead = got;
      early = auditProdFailures(dead.out);
      got = await audit();
      if (!auditFinished(got.out)) return check(name, 'FAIL', [`${slot}: did not finish twice (exit ${dead.code}, then ${got.code}): ${auditTail(dead.out)}`, `second run: ${auditTail(got.out)}`]);
      failures.notes.push(`${slot}: the first run did not finish (exit ${dead.code}): ${auditTail(dead.out)}`, `${slot}: run once more and it finished`);
    }
    const read = auditProdFailures(got.out);
    const broken = auditBroken(got.code, read);
    if (broken) return check(name, 'FAIL', [`${slot}: ${broken}: ${auditTail(got.out)}`]);
    for (const [failed, detail] of early) {
      if (read.has(failed) && failureSize(read.get(failed)) >= failureSize(detail)) continue;
      if (slot === 'prod') {
        failures.notes.push(`prod: failed in the run that did not finish, not counted as failing on production: ${failed} (${detail})`);
        continue;
      }
      read.set(failed, detail);
      failures.notes.push(`${slot}: failed in the run that did not finish, kept: ${failed} (${detail})`);
    }
    failures[slot] = read;
  }
  return judgeSaved({ staging: [...failures.staging], prod: [...failures.prod], notes: failures.notes }, known, knownRedGiven);
}

/** The public-site audit's verdict from the failures a run read, so finishing it never reads the sites again. */
export function judgeSaved(failures, known, knownRedGiven) {
  const staging = new Map(failures.staging);
  const prod = new Map(failures.prod);
  const judged = judgeSiteFailures(staging, prod, known, failureSize);
  const worse = [...staging].filter(([n, v]) => !prod.has(n) || failureSize(v) > failureSize(prod.get(n))).length;
  const status = knownRedStatus(judged.ok, { knownRedGiven, worse });
  const lines = [...(status === 'INPUT MISSING' ? [KNOWN_RED_MISSING] : []), ...judged.lines, ...(failures.notes ?? [])];
  return { ...check(SITE_AUDIT, status, lines), failures, listCouldClear: status === 'FAIL' && !knownRedGiven };
}

const readJson = (file) => (file ? JSON.parse(readFileSync(file, 'utf8')) : null);

export function codeTests(args, { prodSha, candidate, knownRed }) {
  const name = TESTS_CHECK;
  const absent = [['tests-prod', 'the test result list of what production serves'], ['tests-candidate', 'the test result list of the candidate']].filter(([flag]) => !args[flag]);
  if (absent.length) return inputMissing(name, absent.map(([flag, what]) => `input missing: --${flag} <file> (${what})`));
  const last = args['last-old-tests'];
  const lists = { prod: readJson(args['tests-prod']), cand: readJson(args['tests-candidate']), prodSha, candidate, known: knownRed };
  const repeatFile = args['repeat-runs'];
  if (repeatFile) lists.repeat = { input: readJson(repeatFile), read: (f) => readFileSync(resolve(dirname(repeatFile), f), 'utf8') };
  const judged = judgeTests({ ...lists, lastOld: last === undefined || last === 'none' ? last : readJson(last) });
  writeFileSync(`${args.out}/old-tests.json`, `${JSON.stringify({ candidate, items: judged.old }, null, 1)}\n`);
  if (!judged.ok && last === undefined && judgeTests({ ...lists, lastOld: 'none' }).ok) {
    return inputMissing(name, ['input missing: --last-old-tests <file, or none for the first list>', ...judged.lines]);
  }
  return check(name, judged.ok ? 'PASS' : 'FAIL', judged.lines);
}

async function rollback(candidate, prodSha) {
  const refs = await api('git/matching-refs/heads/release/prod-');
  const added = git(['diff', '--name-only', '--diff-filter=AM', prodSha, candidate, '--', 'web/drizzle']).split('\n').filter((f) => f.endsWith('.sql'));
  const judged = judgeRollback({
    ancestor: isAncestor(prodSha, candidate),
    branches: refs.filter((r) => r.object.sha === prodSha).map((r) => r.ref.replace('refs/heads/', '')),
    migrations: added.map((file) => ({ file, sql: git(['show', `${candidate}:${file}`]) })),
  });
  return check('Rollback', judged.ok ? 'PASS' : 'FAIL', judged.lines);
}

const VALUES_CHECK = 'Value check of every value the release changes (D143)';

// Requirement 14.9: the test site's values before the deploy against after its data run decide; live is only listed.
export async function valuesCheck({ before, candidate, liveSha, outDir, run = runNode }) {
  if (!before) {
    return inputMissing(VALUES_CHECK, [`input missing: --values-before <file> (node scripts/audit-release-values.mjs --snapshot <file> --prod ${STAGING}, while the test site serves the live version ${liveSha.slice(0, 12)}, before the version goes on it)`]);
  }
  const dir = `${outDir}/values`;
  const { code, out } = await run('scripts/audit-release-values.mjs', ['--prod', PROD, '--staging', STAGING, '--test-before', before, '--candidate', candidate, '--out', dir, '--gate']);
  const all = out.trim().split('\n');
  // Each kind has its own cap, so a long list of one never hides another.
  const kinds = ['NOT A PASS:', 'DEPLOY FAIL ', 'TO JUDGE ', 'LIVE DIFFERENCE '];
  const named = kinds.flatMap((p) => capped(all.filter((l) => l.startsWith(p)), 40));
  const lines = [...named, ...all.slice(-8).filter((l) => !kinds.some((p) => l.startsWith(p)))];
  const report = existsSync(`${dir}/release-values.md`) ? ['full list: release-values.md in the run artifact'] : [];
  if (code === 0) return check(VALUES_CHECK, 'PASS', [...lines, ...report]);
  return check(VALUES_CHECK, 'FAIL', [code === 1 ? 'the deploy or its data run turned a value blank or wrong' : `the run is not trusted (exit ${code})`, ...lines, ...report]);
}

const PAGE_STEP = 'Run production verification';

/** What afterLive reads from the live site and GitHub. Only the browser step judges the pages: a run that died before it says nothing. */
export function afterLiveDeps(dir, { run = runNode, start = dispatch, free = liveQueueFree } = {}) {
  return {
    served: () => servedSha(PROD),
    pageCheck: async () => {
      const done = await start('prod-verify.yml', 'main', { base_url: PROD });
      const { jobs } = await api(`actions/runs/${done.id}/jobs?per_page=50`);
      const step = jobs.flatMap((j) => j.steps ?? []).find((s) => s.name === PAGE_STEP);
      return { conclusion: ['success', 'failure'].includes(step?.conclusion) ? step.conclusion : null, url: done.html_url };
    },
    dataRun: async () => {
      let deployedAt = null;
      for (const r of await runsOf('deploy-linux.yml', '&status=success')) {
        const { jobs } = await api(`actions/runs/${r.id}/jobs`);
        deployedAt = jobs.find((j) => j.name === 'Deploy (prod)' && j.conclusion === 'success')?.completed_at ?? null;
        if (deployedAt) break;
      }
      if (!deployedAt) throw new Error('no successful live deploy run found');
      await free();
      const done = await start('run-records-readings.yml', 'main', { slot: 'prod', part: 'db', days: '2' });
      if (done.conclusion !== 'success') throw new Error(`the run records were not read: ${done.html_url}`);
      const logs = (await jobLogs(done.id)).map((j) => j.log).join('\n');
      return { deployedAt, finished: firstDataRunAfter(logs, deployedAt) };
    },
    snapshot: async () => {
      const file = `${dir}/live-after.json`;
      const { code, out } = await run('scripts/audit-release-values.mjs', ['--snapshot', file, '--prod', PROD]);
      if (code !== 0) throw new Error(`the live values were not read whole: ${out.trim().split('\n').slice(-2).join(' ')}`);
      return readJson(file);
    },
    readSources: async (slugs) => {
      const stored = {};
      // provenance-readings.yml takes 8 IPOs a run.
      for (let i = 0; i < slugs.length; i += 8) {
        await free();
        const done = await start('provenance-readings.yml', 'main', { slot: 'prod', slugs: slugs.slice(i, i + 8).join(','), tables: 'all' });
        for (const { log } of await jobLogs(done.id)) Object.assign(stored, parseStoredSources(log));
      }
      return stored;
    },
  };
}

// ---- the data run of this version (requirement 14.7) ----

const DATA_RUN = 'Data run of this version on the test site (14.7)';
const RECORDS = 'run-records-readings.yml';

/** Only a whole reading of the test site's own database counts. */
const readableRecords = (log) => /slot=staging release=/.test(log ?? '') && /connected database: ipodhan_staging\b/.test(log) && !/READING FAILED/.test(log);

/**
 * The scraper's run records carry no version, so a run belongs to the version the test site served throughout it:
 * it started after a deploy of exactly this version finished and ended before the next test-site deploy started.
 * `deploys` = every test-site deploy job since the version exists: {sha, startedAt, completedAt, ok, url}.
 */
export function judgeDataRun({ candidate, deploys, records }) {
  const fail = (...lines) => check(DATA_RUN, 'FAIL', lines);
  if (!readableRecords(records)) return fail('the record of data runs on the test site cannot be read, so no data run is proven');
  const short = candidate.slice(0, 12);
  const own = deploys.filter((d) => d.ok && d.sha && candidate.startsWith(d.sha));
  if (!own.length) return fail(`${short} never finished a deploy to the test site since it was committed: deploy it, then run the data job`);
  for (const d of own) {
    const next = Math.min(...deploys.filter((x) => x !== d && Date.parse(x.startedAt) > Date.parse(d.startedAt)).map((x) => Date.parse(x.startedAt)), Infinity);
    const at = firstDataRunAfter(records, d.completedAt);
    if (!at) continue;
    const ms = Number(new RegExp(`RUN ${at} job:data ok (\\d+)`).exec(records)[1]);
    if (Date.parse(`${at.replace(' ', 'T')}+05:30`) + ms > next) continue;
    return check(DATA_RUN, 'PASS', [`the data run started ${at} IST finished on the test site serving ${short} (deploy ${d.url})`]);
  }
  const newest = Math.max(...own.map((d) => Date.parse(d.completedAt)));
  const seen = [...records.matchAll(/RUN (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) job:data (\S+)/g)]
    .filter(([, at]) => Date.parse(`${at.replace(' ', 'T')}+05:30`) > newest)
    .map(([, at, status]) => `job:data ${status} at ${at} IST`);
  return fail(
    `no finished data run of ${short} on the test site: none started after its deploy finished, read the sources and ended before another deploy`,
    ...(seen.length ? capped(seen, 10) : ['no data job has run since its newest deploy']),
    'run scraper-run-now.yml (job=data) while the test site serves this version, wait for it to finish, then run this stage again',
  );
}

/** Every test-site deploy job since `since`, with the version each finished one put there. */
async function stagingDeploys(since, get) {
  const runs = [];
  for (let page = 1; ; page += 1) {
    if (page > 5) throw new Error(`the deploy runs since ${since} do not fit in 5 pages`);
    const got = (await get(`actions/workflows/deploy-linux.yml/runs?per_page=100&page=${page}`)).workflow_runs;
    runs.push(...got.filter((r) => Date.parse(r.updated_at) >= Date.parse(since)));
    if (got.length < 100 || got.some((r) => Date.parse(r.created_at) < Date.parse(since))) break;
  }
  const out = [];
  for (const run of runs.filter((r) => r.conclusion !== 'skipped')) {
    const { jobs } = await get(`actions/runs/${run.id}/jobs?filter=all&per_page=50`);
    // A queued or skipped job has put nothing on the test site; a failed or running one leaves it unknown.
    for (const j of jobs.filter((x) => x.name === 'Deploy (staging)' && x.conclusion !== 'skipped' && ['in_progress', 'completed'].includes(x.status))) {
      const ok = j.conclusion === 'success';
      const sha = ok ? (/Deploying ([0-9a-f]{7,40}) to slot 'staging'/.exec(await get(`actions/jobs/${j.id}/logs`, { text: true }))?.[1] ?? null) : null;
      out.push({ sha, startedAt: j.started_at, completedAt: j.completed_at, ok, url: j.html_url });
    }
  }
  return out;
}

/** The newest reading of the test site's run records: started now, or, for a shadow, one made since `since`. */
async function runRecords({ shadow, since, get, start, free }) {
  const readingJob = async (run) => (await get(`actions/runs/${run.id}/jobs?per_page=50`)).jobs.find((j) => j.name === 'Run records (staging, db)' && j.conclusion === 'success');
  const logOf = (job) => get(`actions/jobs/${job.id}/logs`, { text: true });
  if (!shadow) {
    await free();
    const run = await start(RECORDS, 'main', { slot: 'staging', part: 'db', days: '7' });
    const job = run.conclusion === 'success' ? await readingJob(run) : null;
    return job ? logOf(job) : null;
  }
  // The run list does not name the slot, so production readings are passed over by their job name.
  const done = (await get(`actions/workflows/${RECORDS}/runs?per_page=50`)).workflow_runs
    .filter((r) => r.status === 'completed' && r.conclusion === 'success' && r.created_at >= since);
  for (const run of done) {
    const job = await readingJob(run);
    if (job) return logOf(job);
  }
  return undefined;
}

export async function dataRunCheck({ candidate, since, shadow = false, get = api, start = dispatch, free = liveQueueFree }) {
  const deploys = await stagingDeploys(since, get);
  const records = await runRecords({ shadow, since, get, start, free });
  // A shadow starts nothing, so no reading at all is "not run", not a verdict on the version.
  if (records === undefined) return check(DATA_RUN, 'NOT RUN', [`no reading of the test site's run records since ${ist(new Date(since))}`]);
  return judgeDataRun({ candidate, deploys, records });
}

async function noGmp() {
  const { code, out } = await runNode('scripts/ci/check-no-public-gmp.mjs');
  return check('No GMP on public surfaces', code === 0 ? 'PASS' : 'FAIL', code === 0 ? [] : out.trim().split('\n').slice(-10));
}

// One collector that throws is a failed check with its cause, never a missing line.
async function guarded(name, fn) {
  try {
    return await fn();
  } catch (err) {
    return check(name, 'FAIL', [`could not run: ${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`]);
  }
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      pack: { type: 'string' },
      candidate: { type: 'string' }, ref: { type: 'string', default: 'main' }, 'prod-sha': { type: 'string' },
      shadow: { type: 'boolean', default: false }, since: { type: 'string' }, out: { type: 'string', default: 'release-brief' },
      reviews: { type: 'string', multiple: true, default: [] }, 'known-red': { type: 'string' },
      'tests-prod': { type: 'string' }, 'tests-candidate': { type: 'string' }, 'last-old-tests': { type: 'string' },
      'repeat-runs': { type: 'string' },
      'planned-cut': { type: 'string' }, // unused since D260; still accepted so a running release's command does not fail
      stage: { type: 'string' }, stage1: { type: 'string' }, 'live-values': { type: 'string' },
      'after-live': { type: 'string' }, complete: { type: 'string' }, 'values-before': { type: 'string' }, 'stage1-off-github': { type: 'boolean', default: false }, 'state-current': { type: 'string' },
    },
  });
  if (args.pack) {
    console.log(packResult(readFileSync(`${args.pack}/checks.json`, 'utf8')));
    return;
  }
  const { stage } = args;
  if (stage !== undefined && !['1', '2'].includes(stage)) {
    console.error('--stage is 1 or 2');
    process.exit(2);
  }
  if (args['after-live']) {
    if (!process.env.GH_TOKEN) throw new Error('--after-live needs GH_TOKEN');
    const got = await afterLive(args['after-live'], afterLiveDeps(args['after-live']));
    console.log(got.text);
    process.exit(got.exit);
  }
  if (!args.candidate || !process.env.GH_TOKEN) {
    console.error('usage: GH_TOKEN=... node scripts/ci/release-brief.mjs --candidate <sha> [--ref branch] [--prod-sha sha] [--shadow] [--since iso] --reviews file...');
    process.exit(2);
  }
  const { shadow } = args;
  const runId = /^\d+$/.test(args.complete ?? '') && !existsSync(args.complete) ? args.complete : null;
  let saved = null;
  if (runId) saved = await fetchResult(runId, { head: git(['rev-parse', 'HEAD']) });
  else if (args.complete) saved = readJson(`${args.complete}/checks.json`);
  // A completion is the stage of the run it finishes, whatever was typed.
  const runStage = saved ? saved.stage : stage;
  const started = new Date();
  mkdirSync(args.out, { recursive: true });
  const candidate = git(['rev-parse', `${args.candidate}^{commit}`]);
  const prodSha = git(['rev-parse', `${args['prod-sha'] ?? (await servedSha(PROD))}^{commit}`]);
  let record = null;
  if (runStage === '2' && !args['stage1-off-github']) {
    record = args.stage1 && existsSync(args.stage1) ? readJson(args.stage1) : null;
    const refusal = stageRefusal({ record, candidate, prodSha, now: Date.now(), contains: isAncestor });
    if (refusal) throw new Error(`stage 2 refused: ${refusal}`);
  }
  // Stage 1 asks the test site nothing: another release may hold it.
  const stagingSha = runStage === '1' ? null : await servedSha(STAGING);
  const mode = { shadow, candidate, prodSha, prodIsCandidate: candidate.startsWith(await servedSha(PROD)), since: new Date(args.since ?? git(['show', '-s', '--format=%cI', candidate])).toISOString().slice(0, 19) + 'Z' };
  mode.knownRed = readKnownRed(args['known-red']);
  mode.knownRedGiven = Boolean(args['known-red']);
  mode.warnings = [];
  if (saved) {
    const refusal = completeRefusal({ saved, candidate, prodSha, stagingSha, shadow, now: Date.now() });
    if (refusal) throw new Error(`cannot finish that run: ${refusal}`);
    // Finishing starts nothing: it reads the runs that run made.
    mode.shadow = true;
  }
  if (args.reviews.length) {
    const stale = staleExportWarning(newestRecord(readReviews(args.reviews)), git(['show', '-s', '--format=%cI', candidate]));
    if (stale) mode.warnings.push(stale);
  }
  if (!mode.shadow) {
    const head = (await api(`commits/${encodeURIComponent(args.ref)}`)).sha;
    if (head !== candidate) throw new Error(`--ref ${args.ref} is at ${head.slice(0, 12)}, not at the candidate: the runs it starts would check other code`);
  }

  const change = await changes(candidate, prodSha, args.reviews);
  // A finished run is only as fresh as the run it finishes: its 24 h never start again.
  const ranAt = () => ({
    startedAt: saved ? (saved.startedAt ?? saved.finishedAt) : started.toISOString(),
    finishedAt: saved ? saved.finishedAt : new Date().toISOString(),
    run: saved ? saved.run : (process.env.GITHUB_RUN_ID ?? null),
  });
  const finish = (checks) => {
    const state = { candidate, prodSha, stagingSha, stage: runStage ?? null, shadow, ...ranAt(), checks };
    writeFileSync(`${args.out}/checks.json`, `${JSON.stringify(state, null, 1)}\n`);
    const warnings = saved ? [...mode.warnings, `finished ${ist()} from run ${saved.run ?? '(made in a thread)'}; the times below are that run's`] : mode.warnings;
    const brief = renderBrief({ candidate, prodSha, stagingSha, shadow, stage: runStage, startedIst: ist(new Date(state.startedAt)), finishedIst: ist(new Date(state.finishedAt)), checks, prLines: change.prLines, warnings });
    writeFileSync(`${args.out}/brief.md`, brief);
    console.log('-----BEGIN RELEASE BRIEF-----');
    console.log(brief);
    console.log('-----END RELEASE BRIEF-----');
    return verdict(checks);
  };

  const liveState = () => guarded(STATE_CHECK, async () => {
    if (!args['state-current']) return inputMissing(STATE_CHECK, ['input missing: --state-current <file> (tracker document state/current, db_get with as_file, read just now)']);
    const got = judgeLiveState(readFileSync(args['state-current'], 'utf8'), await servedSha(PROD));
    return check(STATE_CHECK, got.status, got.lines);
  });
  const liveValues = () => guarded(LIVE_CHECK, () => judgeLiveValues({ report: readJson(args['live-values']), candidate, prodSha, now: Date.now() }));
  const values = () => valuesCheck({ before: args['values-before'], candidate, liveSha: prodSha, outDir: args.out });
  const dataRun = () => guarded(DATA_RUN, () => dataRunCheck({ candidate, since: mode.since, shadow: mode.shadow }));
  const writeStage1 = (checks, v) => {
    const early = checks.filter((c) => [CI_CHECK, LIVE_CHECK].includes(c.name));
    const out = { candidate, prodSha, passed: v.ready, failed: v.failed, finishedAt: ranAt().finishedAt, checks: early };
    writeFileSync(`${args.out}/stage1.json`, `${JSON.stringify(out, null, 1)}\n`);
  };

  // What GitHub may know of a release (row E-testsite-hold-enforced): the stage 1 pass lets the version onto the test
  // site; GO with every check passed frees it. A shadow run writes nothing.
  const tellGitHub = async (checks, v) => {
    if (shadow || !v.ready) return;
    const go = runStage !== '1' && checks.some((c) => c.name === REVIEW_GO && c.status === 'PASS');
    if (runStage !== '1' && !go) return;
    try {
      console.log(await (runStage === '1' ? recordStage1(api, candidate) : freeHold(api, candidate)));
    } catch (err) {
      console.error(`GITHUB NOT TOLD (${err.message.split('\n')[0]}): ${runStage === '1' ? 'the test-site deploy will refuse this version, run this again' : 'close the staging-hold issue by hand'}`);
    }
  };

  if (saved) {
    const tests = () => guarded(TESTS_CHECK, () => codeTests(args, mode));
    const again = {
      [LIVE_CHECK]: liveValues,
      [STATE_CHECK]: liveState,
      [TESTS_CHECK]: tests,
      [VALUES_CHECK]: () => guarded(VALUES_CHECK, values),
      [REVIEW_GO]: () => guarded(REVIEW_GO, () => reviewGo(candidate, args)),
      [COMPARISON]: (c) => guarded(COMPARISON, () => comparison(args.ref, { ...mode, pinned: c.runs ?? {} })),
      [AUDITS]: (c) => guarded(AUDITS, () => auditRuns(args.ref, { ...mode, pinned: c.runs ?? {} })),
      [SITE_AUDIT]: (c) => (c.failures ? judgeSaved(c.failures, mode.knownRed, mode.knownRedGiven) : c),
      [STAGE_1]: async () => {
        const got = args.stage1 && existsSync(args.stage1) ? readJson(args.stage1) : null;
        const refusal = stageRefusal({ record: got, candidate, prodSha, now: Date.now(), contains: isAncestor });
        record = refusal ? null : got;
        return refusal ? inputMissing(STAGE_1, [refusal]) : check(STAGE_1, 'PASS', [`finished ${got.finishedAt}`]);
      },
    };
    for (const c of change.checks) if (c.name === PICKS || c.name === UNREVIEWED) again[c.name] = async () => c;
    // The state check's own message says to correct the tracker and export again, so a fresh export is read again.
    const checks = await finishChecks(saved.checks, again, args['state-current'] ? [STATE_CHECK] : []);
    // A run made before the check existed does not hold it.
    if (!checks.some((c) => c.name === STATE_CHECK)) checks.push(await liveState());
    if (runStage !== '1' && !checks.some((c) => c.name === DATA_RUN)) checks.push(await dataRun());
    // Stage 1's own results travel with its pass, as in a stage 2 run that was given the record.
    if (record) checks.unshift(...record.checks.filter((c) => !checks.some((have) => have.name === c.name)));
    const v = finish(checks);
    if (runStage === '1') writeStage1(checks, v);
    await tellGitHub(checks, v);
    process.exit(v.ready ? 0 : 1);
  }

  if (stage === '1') {
    const early = [
      await guarded(CI_CHECK, () => ciCheck(candidate, args.ref, shadow)),
      await liveValues(),
    ];
    const rest = [
      await guarded(PREFLIGHT, () => preflight(candidate, args.ref, shadow, { waitForQueue: true })),
      await guarded(TESTS_CHECK, () => codeTests(args, mode)),
      await guarded('Rollback', () => rollback(candidate, prodSha)),
      await noGmp(),
      await liveState(),
      ...change.checks,
    ];
    const v = finish([...early, ...rest]);
    writeStage1(early, v);
    await tellGitHub([], v);
    process.exit(v.ready ? 0 : 1);
  }

  // Stage 2 carries what stage 1 ran and cannot cheaply run again; git and record checks are read again, since
  // live and the review records may have changed while the test site was held by another release.
  const checks = [...(record?.checks ?? [])];
  if (args['stage1-off-github']) checks.push(inputMissing(STAGE_1, ['stage 1 is finished by the release thread, which holds its files: --complete with --stage1']));
  checks.push(await guarded('Candidate is on staging', () => stagingCheck(candidate, stagingSha)));
  checks.push(await dataRun());
  checks.push(await guarded(PREFLIGHT, () => preflight(candidate, args.ref, shadow, { fresh: needsFreshPreflight({ offGithub: args['stage1-off-github'], record, prodSha }) })));
  checks.push(await guarded(COMPARISON, () => comparison(args.ref, mode)));
  checks.push(await guarded(AUDITS, () => auditRuns(args.ref, mode)));
  checks.push(await guarded(SITE_AUDIT, () => auditProd(mode.knownRed, mode.knownRedGiven)));
  checks.push(await guarded(TESTS_CHECK, () => codeTests(args, mode)));
  checks.push(await guarded('Rollback', () => rollback(candidate, prodSha)));
  checks.push(await guarded(REVIEW_GO, () => reviewGo(candidate, args)));
  checks.push(await guarded('Current IPO documents read by the new reader (D177)', () => rereads(candidate, prodSha, mode)));
  checks.push(await guarded(VALUES_CHECK, values));
  checks.push(await noGmp());
  checks.push(await liveState());
  checks.push(...change.checks);
  // Staging may move while the checks run: what they read must still be what they were asked about.
  {
    const after = await guarded('Staging did not change during the checks', async () => {
      const now = await servedSha(STAGING);
      return check('Staging did not change during the checks', now === stagingSha ? 'PASS' : 'FAIL', now === stagingSha ? [] : [`was ${stagingSha}, now ${now}`]);
    });
    checks.push(after);
  }

  const v = finish(checks);
  await tellGitHub(checks, v);
  process.exit(v.ready ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(`release brief not built: ${err.message}`);
    process.exit(2);
  });
}
