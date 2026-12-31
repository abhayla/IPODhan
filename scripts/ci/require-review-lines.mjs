// Review gate (.claude/rules/independent-review.md, OD-200): checks that a ready PR's body carries the review
// lines the rule requires for the tier computed from its real file list. It checks the author's CLAIM
// (a line is present and consistent); it cannot read the tracker, so whether the record is real and a PASS stays
// with the morning red-team (line 5). Flags only, unless Abhay makes the check required.
// Builtins only. Runs from main's copy (pull_request_target), never from the PR's own code.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { isReaderPath } from './release-brief.mjs';
import { RANK, TIER_OF_RANK, classifyFiles, safePath } from './review-tiers.mjs';

export const RULE_CUTOFF = '2026-12-14T03:45:00Z'; // merge of PR 1661, R6: older PRs pass with a note

// Row E-paperwork-before-review (D150). The merge gate asks for these only from PRs opened from this moment, so no PR
// already queued for the 26 or 27 Dec release is blocked. The pre-review script asks for them at once.
export const PAPERWORK_FROM = '2026-12-28T00:00:00+05:30';

const KEYS = ['review tier', 'tracker row', 'design review', 'diff review', 'review', 'hotfix', 'live values', 'reader release'];

// Strips CR, HTML comments and fenced code. Returns {text} or {error} when a comment or fence is left open.
export function cleanBody(body) {
  let text = String(body ?? '').replace(/\r/g, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  if (text.includes('<!--')) return { error: 'unclosed HTML comment hides the lines after it' };
  const kept = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (m) {
      if (fence === null) fence = m[1][0]; else if (m[1][0] === fence) fence = null;
      continue;
    }
    if (fence === null) kept.push(line);
  }
  if (fence !== null) return { error: 'unclosed code fence hides the lines after it' };
  return { text: kept.join('\n') };
}

// A "Self-check" heading or "Self-check:" line with something under or after it (rule R9).
export function hasSelfCheck(body) {
  const lines = (cleanBody(body).text ?? '').split('\n');
  const start = lines.findIndex((l) => /^\s{0,3}(#{1,6}\s*)?(\*\*)?self-check\b/i.test(l));
  if (start < 0) return false;
  if (/self-check(\*\*)?\s*:(\*\*)?\s*[^\s*]/i.test(lines[start])) return true;
  const level = /^\s{0,3}(#{1,6})/.exec(lines[start])?.[1].length ?? 6;
  for (const line of lines.slice(start + 1)) {
    const heading = /^\s{0,3}(#{1,6})\s/.exec(line);
    if (heading && heading[1].length <= level) return false;
    if (!heading && line.trim()) return true;
  }
  return false;
}

// A data fix states how it fixes (root-cause-first.md): a "fix" title that changes scraper or shared non-test code.
export function needsFixKind(title, filenames = []) {
  return /^fix(\(|!|:)/i.test(title ?? '')
    && filenames.some((f) => /^(scraper\/(src|scripts)|packages\/shared\/src)\//.test(f) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
}

// A data fault once fixed must not return unnoticed (D164, row E-findings-into-specs): a PR that changes the scraper,
// the write path or a document reader records the case in its module spec, or says why not. The specs are pages
// (D214), which a diff cannot show, so the PR body names the page it was recorded on.
export const SPEC_CASE_SINCE = '2026-12-26T12:00:00Z';
const SPEC_CASE_CODE = /^(scraper\/src\/|scraper\/scripts\/(?:.*\/)?(?!test_)[^/]+\.py$|packages\/shared\/src\/(write-path|repositories)\/)/;

export function needsSpecCase({ body, filenames = [], createdAt }) {
  const code = filenames.some((f) => SPEC_CASE_CODE.test(f) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
  if (!code) return false;
  const text = cleanBody(body).text ?? '';
  if (/^\s{0,3}spec case[ \t]*:[ \t]*(?:none|module [123] page)\b[ \t.,:;\u2013\u2014-]+[A-Za-z0-9]/im.test(text)) return false;
  // A group PR carries members that each passed this check or were exempt from it.
  if (/^\s{0,3}group members\s*:/im.test(text)) return false;
  // PRs already open with a review PASS when the rule arrived are not held back.
  return !(createdAt && Date.parse(createdAt) < Date.parse(SPEC_CASE_SINCE) && /^\s{0,3}review\s*:\s*PASS\b/im.test(text));
}

export function paperworkErrors({ body, title, filenames, createdAt }, computed) {
  const errors = [];
  if (computed.rank === 2 && !hasSelfCheck(body)) errors.push("tier 1 needs a 'Self-check' section in the PR body (rule R9)");
  if (needsFixKind(title, filenames) && !/^\s{0,3}fix kind\s*:\s*(LIVE-PATH|REPAIR|BOTH)\b/im.test(cleanBody(body).text ?? '')) {
    errors.push("a data fix needs the line 'Fix kind: LIVE-PATH | REPAIR | BOTH'");
  }
  if (needsSpecCase({ body, filenames, createdAt })) {
    errors.push("record the case under 'Faults found' on the module's spec page and add 'Spec case: module <1|2|3> page - <case>', or 'Spec case: none - <why>'");
  }
  return errors;
}

// Key must start a line (up to 3 spaces); trailing text after the value is allowed.
export function parseBody(body) {
  const cleaned = cleanBody(body);
  if (cleaned.error) return { error: cleaned.error, lines: {} };
  const found = {};
  const re = new RegExp(`^\\s{0,3}(${KEYS.join('|')})\\s*:\\s*(.*)$`, 'i');
  for (const line of cleaned.text.split('\n')) {
    const m = re.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    (found[key] ||= []).push(m[2].trim());
  }
  const lines = {};
  const errors = [];
  for (const [key, vals] of Object.entries(found)) {
    const parsed = vals.map((v) => parseValue(key, v));
    const norm = new Set(parsed.map((p) => JSON.stringify(p)));
    if (norm.size > 1) errors.push(`conflicting '${key}' lines`);
    lines[key] = parsed[0];
  }
  return { lines, errors };
}

// The script's count for a head, and one waiver line per value and per IPO it did not judge on that head:
// 'Live values run: @ <sha> <N> values need a waiver; IPOs not judged: <slug, slug | none>[; cannot judge][; try-out only]'
// 'Live value waived @ <sha>: <as the script printed it> :: <evidence> coordinator (owner) HH:MM IST'
// 'Live IPO not judged @ <sha>: <slug> :: <reason> coordinator (owner) HH:MM IST'
const RUN_SCOPE = /^\s*(\d+) values? need a waiver\s*;\s*IPOs not judged\s*:\s*([a-z0-9-]+(?:\s*,\s*[a-z0-9-]+)*)(\s*;\s*cannot judge)?(\s*;\s*try-out only)?\s*$/i;

export function waivedValues(body, headSha) {
  const text = cleanBody(body).text ?? '';
  const onHead = (sha) => headSha.toLowerCase().startsWith(sha.toLowerCase());
  // Every run line for this head counts. One that does not read in full makes the scope unknown, so a second line
  // cannot drop what the first one says. A line whose sha cannot be read is treated as this head's.
  const runs = [...text.matchAll(/^\s{0,3}live values run\s*:(.*)$/gim)]
    .map((m) => /^\s*@\s*([0-9a-f]{7,40})\b(.*)$/i.exec(m[1]) ?? [null, null, m[1]])
    .filter((m) => m[1] === null || onHead(m[1]))
    .map((m) => ({ count: /^\s*(\d+) values? need a waiver\b/i.exec(m[2]), scope: m[1] === null ? null : RUN_SCOPE.exec(m[2]), rest: m[2] }));
  const lines = [...text.matchAll(/^\s{0,3}live value waived\s*@\s*([0-9a-f]{7,40})\s*:\s*(.+?)\s+::\s+\S.{18,}coordinator \(owner\)\s+\d{1,2}:\d{2}\s*IST\b/gim)];
  const reasons = [...text.matchAll(/^\s{0,3}live IPO not judged\s*@\s*([0-9a-f]{7,40})\s*:\s*([a-z0-9-]+)\s+::\s+(?!<)\S.{18,}coordinator \(owner\)\s+\d{1,2}:\d{2}\s*IST\b/gim)];
  const explained = new Set(reasons.filter((m) => onHead(m[1])).map((m) => m[2].toLowerCase()));
  const named = runs.flatMap((r) => (r.scope ? r.scope[2].toLowerCase().split(',').map((s) => s.trim()) : [])).filter((s) => s !== 'none');
  const counts = runs.filter((r) => r.count).map((r) => Number(r.count[1]));
  return {
    // null: no run line on this head, or one that does not say which IPOs were judged.
    unexplained: runs.length && runs.every((r) => r.scope) ? [...new Set(named)].filter((s) => !explained.has(s)) : null,
    tryOut: runs.some((r) => /try-out only/i.test(r.rest)),
    cannotJudge: runs.some((r) => /cannot judge/i.test(r.rest)),
    needed: counts.length ? Math.max(...counts) : null,
    given: new Set(lines.filter((m) => onHead(m[1])).map((m) => m[2].toLowerCase().replace(/\s+/g, ' '))).size,
  };
}

// Rows E-live-values-before-review and W13-01 (D179, requirement 13.7): a change that reads or saves values shows
// scripts/ci/live-value-check.py passed on this exact head. PR 2290 wrote 200.00 cr over Travelstack's right 198.71 cr and only the release proof saw it.
const READ_SAVE_PATH = /^(scraper\/src\/|scraper\/scripts\/persist-filing\.ts$|scraper\/scripts\/(?:.*\/)?(?!test_)[^/]+\.py$|packages\/shared\/src\/)/;

export function liveValueErrors({ lines, filenames, headSha, body }) {
  if (!filenames.some((f) => READ_SAVE_PATH.test(f) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f))) return [];
  const l = lines['live values'];
  if (!l || l.bad !== undefined) {
    return ["this PR touches the read or save path: run scripts/ci/live-value-check.py and carry its line 'Live values: PASS @ <head sha>' (or 'WAIVED @ <sha> - <N> values, <reason> coordinator (owner) <IST time>')"];
  }
  if (!headSha.toLowerCase().startsWith(l.sha)) return [`Live values sha ${l.sha} is not the head ${headSha.slice(0, 12)}: run the check again`];
  const { needed, given, unexplained, tryOut, cannotJudge } = waivedValues(body, headSha);
  if (!l.waived) {
    return needed > 0 || tryOut || cannotJudge
      ? ["Live values: PASS does not match the 'Live values run:' line for this head (values need a waiver, IPOs could not be judged, or a try-out): run the check again"]
      : [];
  }
  if (needed === null || unexplained === null) return ["a Live values waiver needs the script's line 'Live values run: @ <head sha> <N> values need a waiver; IPOs not judged: ...' for this head, as the current script prints it"];
  const errors = [];
  if (tryOut) errors.push('Live values: a try-out run (--slugs or --base) cannot be waived: run the full check');
  if (needed !== l.values || given !== needed) errors.push(`Live values: the run needs ${needed} values waived, the waiver says ${l.values} and carries ${given} 'Live value waived @ <sha>: <value> :: <evidence> coordinator (owner) HH:MM IST' lines: one per value`);
  if (unexplained.length) errors.push(`Live values: the run did not judge ${unexplained.map(safePath).join(', ')}: add one line each, 'Live IPO not judged @ <sha>: <slug> :: <reason> coordinator (owner) HH:MM IST'`);
  return errors;
}

// Row E-reader-merge-order (D180): a reader change ships in its own release and releases are cut from main, so once
// merged it holds back every other fix. The author names that release; the gate cannot check the row is still open.
export function readerReleaseErrors({ lines, filenames }) {
  const reader = filenames.filter(isReaderPath);
  if (!reader.length || lines['reader release']?.row) return [];
  return [`this PR changes the document reader (${reader.map(safePath).join(', ')}), which goes live in its own release: do not merge it until the coordinator names that release, then add the line 'Reader release: <tracker row of that release>' to the PR body, for example 'Reader release: E-release-2'`];
}

// Row W13-02 (requirement 13.10): a change of data or of what a reader sees merges only with 'Tester: PASS @ <head>',
// from a tester who did not build it. Test files and documentation are never asked; of the root scripts/ only those
// that repair stored data are, and the scraper's wake script. 'Tester ran @ <sha>: <file>' is the live values
// tester-gate's own line, not this one.
const TESTER_PATHS = [
  /^scraper\/(src|scripts|config)\//,
  /^packages\/shared\/src\//,
  /^web\/(app|components|contexts|drizzle|hooks|lib|providers|public|scripts)\//,
  /^web\/(middleware|next\.config|postcss\.config|instrumentation|sentry)[\w.-]*$/,
  /^(web|scraper|packages\/shared)\/package\.json$/,
  /^scripts\/(?!ci\/|tests\/)(?:.*\/)?(fix-|repair|backfill|reconcile)[^/]*$/,
  /^scripts\/scraper-wake\.sh$/,
  /^\.github\/workflows\//,
];
const TEST_OR_DOC = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(tests|__tests__|fixtures)\/|(^|\/)test_[^/]*\.py$|\.md$/;

// Row E-tester-line-missed-paths: of web/scripts and the workflows only these read without writing the site's data
// (database, cache, or what is deployed). Any other file there, a new one too, is asked until it is judged and listed.
const READ_ONLY_WORKFLOWS = `
admin-token-readings audit-readings brlm-children-readings bse-reference-read ci daily-gap-check
db-connection-readings doc-reader-accuracy docs-gate document-copies-read document-gaps-reading
draft-vs-final-readings field-trace-readings floor-reading hand-repair-count lean-context-gate
legacy-rows-staging-dryrun listing-existence-readings main-gate mutation-guard-sweep page-completeness
phone-360-check plan-readings pr-gate prod-verify provenance-clear-readings provenance-readings
reference-diff-guard release-brief release-preflight replay-advert-blocks replay-cover-name-check review-gate
review-rerun review-sweep run-records-readings runner-tools-probe scheduled-staleness schema-readings
scraper-log-readings secret-scan subscription-exchange-readings test web-log-readings
`;
const READ_ONLY_SCRIPTS = `
analyze-missing-fields-filtered.ts analyze-scraper-history.js audit-coolcaps-data.ts audit-sme-ipos.ts
check-affiliate-clicks.js check-data-state.ts check-database-status.ts check-db-data.js check-empty-tables.ts
check-historical-data.ts check-ipo-distribution.js check-ipos-columns.js check-ipos-schema.js
check-mainboard-count.ts check-migrations.ts check-scraper-health.js check-sme-count.ts check-tables-exist.js
count-ipos.ts count-large-ipos.ts data-quality-report.ts db-health-check.ts direct-db-check.js
extract-sql-queries.js filter-priority-ipos.ts identify-missing-historical-data.ts lint-ci-gate.mjs
list-tables.ts monitor-db-performance.sql monitor-redis.ts phase1-data-quality-checks.js phase1-gate-checks.ts
phase1-iteration4-data-integrity.ts phase1-schema-verification.js phase1-scraper-health.js
phase1-test10-historical-data.js phase1-test11-ipo-scores.js phase1-test12-peer-comparison.js
phase1-test4-fuzzy-matching.js phase1-test6-duplicates.js phase1-test8-field-coverage.js
phase1-test9-gmp-subscription.js query-lot-sizes.ts query-utility-data.ts quick-research-lot-size.ts
redis-fault-tolerance-test.ts run-prod-verify.mjs select-sample-ipos.ts test-api-performance.ts
test-connection-pool.ts test-db-connection.ts test-email-alert.ts test-slack-alert.ts test-sme-pages-manual.ts
validate-api-responses.ts validate-cross-contamination.ts validate-field-mapping-docs.ts
validate-sentry-setup.ts verify-anchor-table.ts verify-data-population.js verify-database-schema.js
verify-historical-data.ts verify-migration-simple.ts verify-migration.ts verify-monitoring-setup.ts
verify-phase4-tables.ts verify-seed.ts
`;
const words = (s) => s.trim().split(/\s+/);
export const READ_ONLY_FILES = new Set([
  ...words(READ_ONLY_WORKFLOWS).map((n) => `.github/workflows/${n}.yml`),
  ...words(READ_ONLY_SCRIPTS).map((n) => `web/scripts/${n}`),
]);

// A listed file that gains a write is asked again. Only added lines that are not comments count; no readable diff
// cannot be judged.
const WRITE_ADDED = /\.(insert|update|upsert|delete)\(|\b(INSERT\s+INTO|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE|DROP\s+TABLE)\b|\bUPDATE\s+["\w.]+\s+SET\b|redis(-cli)?(\s+|\.)(set|setex|del|flushdb|flushall)\b|--apply\b|--execute\b|db:(migrate|push)|scraper-wake|gh workflow run/i;
export const writeAdded = (patch) => typeof patch !== 'string'
  || patch.split('\n').some((l) => l.startsWith('+') && !/^\+\s*(#|\/\/|\*|-- )/.test(l) && WRITE_ADDED.test(l));

export function needsTester(f, patch = '') {
  if (!TESTER_PATHS.some((re) => re.test(f)) || TEST_OR_DOC.test(f)) return false;
  return !READ_ONLY_FILES.has(f) || writeAdded(patch);
}

export function testerLines(body) {
  const text = cleanBody(body).text ?? '';
  return [...text.matchAll(/^\s{0,3}tester\s*:\s*(PASS|FAIL)\s*@\s*([0-9a-f]{7,40})\b/gim)]
    .map((m) => ({ word: m[1].toUpperCase(), sha: m[2].toLowerCase() }));
}

// A tested commit still stands when every file a tester is asked about has the same content in it as on the head: a
// merge of main, or a later test or document commit, costs no new test. Each list is GitHub's file list of the diff.
export function sameTestedFiles(headFiles, testedFiles) {
  const key = (files) => files.filter((x) => needsTester(x.filename, x.patch ?? null) || needsTester(x.previous_filename ?? '', x.patch ?? null))
    .map((x) => `${x.status} ${x.previous_filename ?? ''} ${x.filename} ${x.sha}`).sort().join('\n');
  const head = key(headFiles);
  return head !== '' && head === key(testedFiles);
}

// held: shas from the body that are older than the head and passed sameTestedFiles.
// files: GitHub's file list with patches, when the caller has it; without one, only the names are judged.
export function testerErrors({ body, filenames, headSha, held = [], files }) {
  const patchOf = new Map((files ?? []).map((x) => [x.filename, x.patch]));
  const asked = filenames.filter((f) => (patchOf.has(f) ? needsTester(f, patchOf.get(f) ?? null) : needsTester(f)));
  if (!asked.length) return [];
  const holds = (l) => headSha.toLowerCase().startsWith(l.sha) || held.includes(l.sha);
  const lines = testerLines(body);
  const ask = `a tester who did not build it runs it on their own copy, then the PR body carries 'Tester: PASS @ ${headSha.slice(0, 12)}' (requirement 13.10)`;
  if (lines.some((l) => l.word === 'FAIL' && holds(l))) return [`the tester failed this version: fix it and have it tested again; ${ask}`];
  if (lines.some((l) => l.word === 'PASS' && holds(l))) return [];
  const old = lines.filter((l) => l.word === 'PASS').map((l) => l.sha);
  const more = asked.length > 3 ? ` and ${asked.length - 3} more` : '';
  return [old.length
    ? `Tester pass ${old.join(', ')} is not for this version (head ${headSha.slice(0, 12)}; the files it covers changed): ${ask}`
    : `this PR changes data or what readers see (${asked.slice(0, 3).map(safePath).join(', ')}${more}): ${ask}`];
}

function parseValue(key, v) {
  if (key === 'review tier') {
    const m = /^(1|2|exempt)\b/i.exec(v);
    return m ? { tier: m[1].toLowerCase() } : { bad: v };
  }
  if (key === 'tracker row' || key === 'reader release') {
    // Tracker ids start with a group letter A-E, then a digit (B27, E1667) or a dash and a name (E-A36c), either with dash-separated suffixes (A46-W6).
    // Backlog ids are W<workflow>-<number>: workflows 1 to 14, with 2 split into 2A and 2B (W5-01, W2A-07, W13-01).
    const m = /^([A-E](?:\d[A-Za-z0-9]*|-[A-Za-z0-9]+)(?:-[A-Za-z0-9]+)*|W(?:1[0-4]|2[AB]|[13-9])-\d{2,3}(?:-[A-Za-z0-9]+)*)\b/i.exec(v);
    return m ? { row: m[1].toUpperCase() } : { bad: v };
  }
  if (key === 'design review') {
    const m = /^PASS\s+reviews\/(\d{8})-D-(.+?)-(\d+)\s+design-sha256\s+([0-9a-f]{12})\b/i.exec(v);
    return m ? { id: m[2].toUpperCase(), sha: m[4].toLowerCase() } : { bad: v };
  }
  if (key === 'diff review' || key === 'review') {
    const m = /^(PASS|SCRIPT)\s*@\s*([0-9a-f]{7,40})\b/i.exec(v);
    return m ? { sha: m[2].toLowerCase(), script: m[1].toUpperCase() === 'SCRIPT' } : { bad: v };
  }
  if (key === 'live values') {
    const pass = /^PASS\s*@\s*([0-9a-f]{7,40})\b/i.exec(v);
    if (pass) return { sha: pass[1].toLowerCase() };
    const waived = /^WAIVED\s*@\s*([0-9a-f]{7,40})\s+-\s+(\d+) values?\b.{12,}coordinator \(owner\)\s+\d{1,2}:\d{2}\s*IST\b/i.exec(v);
    return waived ? { sha: waived[1].toLowerCase(), waived: true, values: Number(waived[2]) } : { bad: v };
  }
  return v.length >= 20 ? { text: v } : { bad: v };
}

// computed: {tier, rank}; pr: {body, headSha, createdAt, title, filenames, previousFilenames}. Returns {ok, errors, warnings, notes}.
export function checkBody(pr, computed) {
  const errors = []; const warnings = []; const notes = [];
  const { lines, error, errors: perr = [] } = parseBody(pr.body);
  const readPaths = [...(pr.filenames ?? []), ...(pr.previousFilenames ?? [])];
  const liveErrors = liveValueErrors({ lines, filenames: readPaths, headSha: pr.headSha, body: pr.body });
  const readerErrors = readerReleaseErrors({ lines, filenames: readPaths });
  const untested = testerErrors({ body: pr.body, filenames: readPaths, headSha: pr.headSha, held: pr.testerHeld, files: pr.files });
  if (pr.createdAt && Date.parse(pr.createdAt) < Date.parse(RULE_CUTOFF)) {
    // The age exemption covers the review lines only: an old PR still writes to today's live values and release.
    const conflicts = perr.filter((e) => e === "conflicting 'live values' lines" || e === "conflicting 'reader release' lines");
    const old = [...conflicts, ...liveErrors, ...readerErrors, ...untested];
    return { ok: old.length === 0, errors: old, warnings, notes: ['PR was created before the review rule merged (R6): review lines not checked'] };
  }
  if (error) errors.push(error);
  errors.push(...perr);
  const tierLine = lines['review tier'];
  if (!tierLine || tierLine.bad !== undefined) errors.push("missing or unreadable line 'Review tier: 1 | 2 | exempt'");
  else if (RANK[tierLine.tier] < computed.rank) {
    errors.push(`declared tier ${tierLine.tier} is less strict than the computed tier ${computed.tier}`);
  } else if (RANK[tierLine.tier] > computed.rank) {
    notes.push(`declared tier ${tierLine.tier} is stricter than computed ${computed.tier}; the computed tier decides the required lines`);
  }
  const need = (key, label) => {
    const l = lines[key];
    if (!l || l.bad !== undefined) { errors.push(`missing or unreadable line '${label}'`); return null; }
    return l;
  };
  if (computed.rank >= 1) {
    const row = need('tracker row', 'Tracker row: <ID>');
    // One review per PR (rule R6 of independent-review.md): 'Review: PASS @ <sha>'; the older 'Diff review:' line is accepted.
    const cands = [lines.review, lines['diff review']].filter(Boolean);
    const good = cands.filter((l) => l.bad === undefined);
    const diff = good[0] ?? null;
    if (cands.length === 0) errors.push("missing or unreadable line 'Review: PASS @ <head sha, 7+ hex>'");
    else if (good.length < cands.length) errors.push("unreadable 'Review: PASS @ <head sha, 7+ hex>' line");
    else if (good.length === 2 && good[0].sha !== good[1].sha) errors.push("conflicting 'Review' and 'Diff review' lines");
    if (diff?.script && !computed.scriptOnly) errors.push("'Review: SCRIPT @ <sha>' is only for test-only or script-only PRs; this PR needs 'Review: PASS @ <sha>'");
    if (diff && pr.headSha && !pr.headSha.toLowerCase().startsWith(diff.sha)) {
      errors.push(`Review sha ${diff.sha} is not a prefix of the head sha ${pr.headSha.slice(0, 12)}`);
    }
    if (computed.rank === 2) {
      const hot = lines.hotfix;
      if (hot && hot.bad === undefined) {
        warnings.push('HOTFIX line present: the red-team compares it with the claim on the tracker row');
      } else if (hot) {
        errors.push('HOTFIX line needs 20+ characters naming the loss and who');
      }
      // A separate design review is optional now (only when the coordinator asks for one); when present it must match the row.
      const design = lines['design review'];
      if (design && design.bad !== undefined) errors.push("unreadable line 'Design review: PASS reviews/<YYYYMMDD>-D-<ID>-<n> design-sha256 <12 hex>'");
      else if (design && row && design.id !== row.row) {
        errors.push(`Design review record is for row ${design.id}, the Tracker row line says ${row.row}`);
      }
    }
  }
  errors.push(...liveErrors, ...readerErrors, ...untested);
  if (Date.parse(pr.createdAt) >= Date.parse(PAPERWORK_FROM)) errors.push(...paperworkErrors(pr, computed));
  return { ok: errors.length === 0, errors, warnings, notes };
}

const execFileAsync = promisify(execFile);

async function gh(args, { raw = false } = {}) {
  const argv = ['api', ...(raw ? ['-H', 'Accept: application/vnd.github.raw+json'] : []), ...args];
  try {
    const { stdout } = await execFileAsync('gh', argv, { maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch (e) {
    if (/HTTP 404|Not Found/.test(`${e.stderr ?? ''}`)) return null;
    throw new Error(`gh api failed: ${String(e.stderr ?? e.message).split('\n')[0]}`);
  }
}

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

async function main() {
  const repo = process.env.REPO; const n = process.env.PR_NUMBER;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(n ?? '')) {
    console.error('::error::REPO and PR_NUMBER are required'); process.exit(1);
  }
  const pr = JSON.parse(await gh([`repos/${repo}/pulls/${n}`]));
  if (pr.draft) { console.error('::error::Draft PR: not mergeable. The review gate runs for real when it is marked ready (a skipped or neutral run would count as a pass for a required check).'); process.exit(1); }
  const files = [];
  for (let page = 1; page <= 30; page += 1) {
    const batch = JSON.parse(await gh([`repos/${repo}/pulls/${n}/files?per_page=100&page=${page}`]));
    files.push(...batch);
    if (batch.length < 100) break;
  }
  const io = {
    readBase: (p) => gh([`repos/${repo}/contents/${encodePath(p)}?ref=${pr.base.sha}`], { raw: true }),
    readHead: (p) => gh([`repos/${repo}/contents/${encodePath(p)}?ref=${pr.head.sha}`], { raw: true }),
  };
  const computed = await classifyFiles(
    files.map((f) => ({ filename: f.filename, previous_filename: f.previous_filename, status: f.status, patch: f.patch })),
    io, { changedFiles: pr.changed_files },
  );
  const testerHeld = [];
  const older = testerLines(pr.body).filter((l) => !pr.head.sha.toLowerCase().startsWith(l.sha));
  // GitHub lists at most 300 files in a comparison, so a larger PR is tested on its head.
  for (const sha of files.length < 300 ? new Set(older.map((l) => l.sha)) : []) {
    const compared = await gh([`repos/${repo}/compare/${pr.base.sha}...${sha}`]);
    if (compared && sameTestedFiles(files, JSON.parse(compared).files ?? [])) testerHeld.push(sha);
  }
  for (const sha of testerHeld) console.log(`note: tester result ${sha} holds: the files it covers are unchanged since`);
  const res = checkBody({ files, testerHeld, body: pr.body, headSha: pr.head.sha, createdAt: pr.created_at, title: pr.title, filenames: files.map((f) => f.filename), previousFilenames: files.map((f) => f.previous_filename).filter(Boolean) }, computed);
  console.log(`Computed review tier: ${computed.tier} (${files.length} files)`);
  const raising = computed.reasons.filter((r) => r.rank === computed.rank && r.rank > 0).slice(0, 20);
  for (const r of raising) console.log(`  ${safePath(r.path)}: ${r.why}`);
  for (const t of computed.notes) console.log(`  note: ${t}`);
  console.log('Not computed by the gate: a change to status or source-priority rules in an unlisted file stays with the diff reviewer.');
  for (const t of res.notes) console.log(`note: ${t}`);
  for (const w of res.warnings) console.log(`::warning::${w}`);
  for (const e of res.errors) console.log(`::error::${e}`);
  if (!res.ok) {
    console.log('Review gate FAILED: add the missing lines to the PR body (rule .claude/rules/independent-review.md).');
    process.exit(1);
  }
  console.log('Review gate: lines present (the gate checks the claim, not the verdict).');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`::error::${String(e.message).replace(/[\r\n]/g, ' ')}`); process.exit(1); });
}
export { TIER_OF_RANK };
