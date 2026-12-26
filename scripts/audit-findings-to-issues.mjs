#!/usr/bin/env node
// scripts/audit-findings-to-issues.mjs — recurrence loop, part 2.
//
// Reads scripts/audit-detection-floor.mjs's findings-latest.json (every FAIL
// and UNVERIFIABLE check from tonight's run) and syncs ONE GitHub issue per
// check: create on first sighting, comment only when the failing row-key set
// actually changed, close-with-comment when the check goes back to PASS. A
// human-closed issue (won't-fix / accepted legacy) is never reopened or
// recreated — see planIssueSync() below.
//
// FAIL-OPEN BY DESIGN. This runs as a step in scripts/vps-data-audit-cron.sh
// AFTER the audit itself has already run and already paged the Notifier. If
// `gh` is missing, not logged in, the network is down, or the API cap is
// reached, this script prints a one-line reason and exits 0 — it must never
// turn a healthy (or already-alerted) audit run into a failed cron run.
//
// Usage:
//   node scripts/audit-findings-to-issues.mjs [--dry-run] [--repo owner/name]
//     [--max-issues 30] [findings-file-path]
//
//   --dry-run     print every `gh` command this run WOULD execute, make no
//                 real calls, exit 0, and leave issues-sync-state.json
//                 UNTOUCHED (a dry run must not desync state from reality).
//                 Use for the first night on the box (AUDIT_ISSUES_DRY_RUN=1
//                 sets this from the cron script).
//   --repo        override the repo slug (default: read from git remote,
//                 falling back to abhayla/IPODhan)
//   --max-issues  safety cap on how many checks get a create/comment/close
//                 action in one run (default 30); extra checks are logged,
//                 not filed, so a single bad night cannot open dozens of
//                 issues in one shot.
//
// State: <STATE_DIR>/issues-sync-state.json — { [checkId]: { issueNumber,
// firstSeen, lastRowKeys, closedAt? } }. Lives next to findings-latest.json so
// the two files travel together on the box. A closed entry is KEPT (never
// deleted) — deleting it on close was the M1 bug: it made a PASS->FAIL flap
// open a brand-new issue every cycle instead of recognizing the same check.
import { readFileSync, writeFileSync, existsSync, unlinkSync, statSync, renameSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { istDayIso } from './lib/ist-day.mjs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');

export const NIGHTLY_AUDIT_LABEL = 'nightly-audit';
export const NEEDS_DECISION_LABEL = 'needs-decision';
export const PIPELINE_FAILURE_LABEL = 'pipeline-failure';
export const DEFAULT_MAX_ISSUES = 30;
export const TOP_ROWS_IN_BODY = 20;

// ---------------------------------------------------------------------------
// Pure planning function — NO side effects. Given tonight's findings, EVERY
// nightly-audit-labeled issue regardless of state (open AND closed — M1: a
// human-closed "won't fix" issue must never be silently recreated), and
// yesterday's sync state, decide what to do for every check. The runner below
// is the only thing that actually calls `gh`.
//
//   findings         — { [checkId]: { status, name, detail, rows: [{rowKey,
//                        title, body}], registryRow, severity } }
//   issues           — [{ number, title, state: 'OPEN'|'CLOSED' }] (from
//                        `gh issue list --state all`)
//   previousState    — { [checkId]: { issueNumber, firstSeen, lastRowKeys,
//                        closedAt? } }
//   today            — 'YYYY-MM-DD' (for firstSeen / "PASS on <date>")
//
// Returns: [{ type: 'create'|'comment'|'close'|'skip', checkId, ...}]
// A 'comment' action carries `targetState: 'OPEN'|'CLOSED'` so the runner
// renders the right body and never issues a reopen.
export function planIssueSync({ findings, issues, openIssues, previousState, today, maxIssues = DEFAULT_MAX_ISSUES }) {
  // Back-compat: earlier tests/callers may still pass `openIssues` (an
  // open-only list). Prefer the new `issues` (all states) when given.
  const allIssues = issues || openIssues || [];
  const actions = [];
  const titleFor = (checkId, name) => `[nightly-audit] ${checkId}: ${name}`;
  const findIssueByTitle = (title) => allIssues.find((i) => i.title === title);

  let budget = maxIssues;
  const checkIds = Object.keys(findings).sort();

  for (const checkId of checkIds) {
    const finding = findings[checkId];
    const prevEntry = previousState[checkId];
    const title = titleFor(checkId, finding.name);
    const issue = findIssueByTitle(title) || (prevEntry?.issueNumber
      ? allIssues.find((i) => i.number === prevEntry.issueNumber)
      : undefined);
    const rowKeys = (finding.rows || []).map((r) => r.rowKey).sort();
    const isBad = finding.status === 'FAIL' || finding.status === 'UNVERIFIABLE';

    // T-465 round 3: SKIP (empty-window cross-check, "no signal") must NOT
    // be treated as PASS — closing an open issue on a SKIP would read a
    // quiet night as "resolved" when the check simply had nothing to say.
    if (finding.status === 'SKIP') {
      actions.push({ type: 'skip', checkId, reason: 'SKIP — no signal, issue left untouched' });
      continue;
    }

    if (!isBad) {
      // Now PASS. Close an OPEN issue if one exists. A CLOSED issue (already
      // resolved, by us or by a human) needs nothing further.
      if (issue && issue.state === 'OPEN') {
        actions.push({
          type: 'close', checkId, issueNumber: issue.number,
          comment: `PASS on ${today}.`,
        });
      } else {
        actions.push({ type: 'skip', checkId, reason: issue ? 'PASS, issue already closed' : 'PASS, no issue' });
      }
      continue;
    }

    // FAIL or UNVERIFIABLE from here.
    if (budget <= 0) {
      actions.push({ type: 'skip', checkId, reason: `max-issues cap (${maxIssues}) reached` });
      continue;
    }

    if (!issue) {
      actions.push({
        type: 'create', checkId, title,
        firstSeen: prevEntry?.firstSeen || today,
        rowKeys, finding,
      });
      budget -= 1;
      continue;
    }

    const prevRowKeys = prevEntry?.lastRowKeys || [];
    const prevSet = new Set(prevRowKeys);
    const nowSet = new Set(rowKeys);
    const newKeys = rowKeys.filter((k) => !prevSet.has(k));
    const resolvedKeys = prevRowKeys.filter((k) => !nowSet.has(k));
    const unchanged = newKeys.length === 0 && resolvedKeys.length === 0;

    if (issue.state === 'CLOSED') {
      // H1: our own auto-close (prevEntry.closedAt set — see the 'close'
      // action below) is NOT the same thing as a human closing it. If WE
      // closed it and the check is bad again, reopen — otherwise a
      // PASS->close->FAIL flap skips forever ("unchanged" against the rows
      // it had when we closed it). A human close carries no closedAt in our
      // state (we never set it before their manual action), so that case
      // keeps the M1 behaviour: never reopen, comment only on row change.
      const weClosedIt = !!prevEntry?.closedAt;
      if (weClosedIt) {
        actions.push({
          type: 'reopen', checkId, issueNumber: issue.number,
          comment: `Failing again on ${today}.`,
          rowKeys, finding,
        });
        budget -= 1;
      } else if (unchanged) {
        actions.push({ type: 'skip', checkId, reason: 'still failing, issue closed by a human, rows unchanged — not reopening', issueNumber: issue.number });
      } else {
        actions.push({
          type: 'comment', checkId, issueNumber: issue.number, targetState: 'CLOSED',
          newKeys, resolvedKeys, rowKeys, finding,
        });
        budget -= 1;
      }
      continue;
    }

    // OPEN issue.
    if (unchanged) {
      actions.push({ type: 'skip', checkId, reason: 'unchanged row-key set', issueNumber: issue.number });
      continue;
    }

    actions.push({
      type: 'comment', checkId, issueNumber: issue.number, targetState: 'OPEN',
      newKeys, resolvedKeys, rowKeys, finding,
    });
    budget -= 1;
  }

  return actions;
}

// T-497 (signal-ownership.md R4: "new beats standing" — a NEW failing id or
// NEW entity is acted on before queued work; a SAME finding, reported again
// with nothing new, is not itself an escalation). --new-only narrows
// planIssueSync()'s already-computed actions to ones with a genuinely NEW
// row versus the previous night: a brand-new check (`create`, no prior
// state) always counts as new; a `comment` on an existing OPEN/CLOSED-by-
// human issue counts as new ONLY when it carries at least one newKey (a
// rowKey absent from the previous night's lastRowKeys) — a comment whose
// ONLY change is rows going away (resolvedKeys with no newKeys) is
// downgraded to `skip`, because "some violations cleared" is not itself a
// NEW finding to file. `close` and `reopen` actions always pass through —
// never gated by --new-only. `reopen` specifically (MAJOR fix, round 3,
// T-505): planIssueSync() never attaches a `newKeys` field to a reopen — it
// isn't a row-diff decision, it fires because WE auto-closed the issue
// (closedAt in state) and the check failed again. Gating it on
// `(action.newKeys || []).length > 0` silently downgraded EVERY reopen to
// skip, so a violation that returned after auto-close was never resurfaced
// (signal-ownership.md R4/R5). A reopen IS a recurrence by definition —
// exempt from this gate, the same as close.
export function filterNewOnly(actions, previousState = {}) {
  return actions.map((action) => {
    if (action.type === 'create') {
      // MAJOR fix (round 2, T-505): a `create` only means "no real GitHub
      // issue exists for this check" — it does NOT mean "never seen before".
      // The --new-only BASELINE-ONLY pass (buildBaselineState(), below)
      // records a check's rows in previousState WITHOUT ever creating a real
      // issue, so planIssueSync() keeps emitting `create` for it on every
      // later night it is still failing. Treating every `create` as
      // unconditionally new (as before) re-fired the whole baseline,
      // unfiltered, on night two. A checkId already present in previousState
      // is only "new" here if it carries a row absent from what was already
      // recorded; a checkId with NO previousState entry is a genuine first
      // sighting and always passes through.
      const prevEntry = previousState[action.checkId];
      if (prevEntry) {
        const prevKeys = new Set(prevEntry.lastRowKeys || []);
        const hasNew = (action.rowKeys || []).some((k) => !prevKeys.has(k));
        if (!hasNew) {
          return { type: 'skip', checkId: action.checkId, reason: '--new-only: no new rows since the previous night (known from baseline, unchanged)' };
        }
      }
      return action;
    }
    if (action.type === 'reopen') {
      return action; // always a recurrence — never gated by --new-only
    }
    if (action.type === 'comment') {
      const hasNew = (action.newKeys || []).length > 0;
      if (!hasNew) {
        return { type: 'skip', checkId: action.checkId, reason: '--new-only: no new rows since the previous night (resolved-only or unchanged)', issueNumber: action.issueNumber };
      }
    }
    return action;
  });
}

// MAJOR fix (round 2, T-505): night one under --new-only has no
// issues-sync-state.json to diff against, so EVERY failing check looks like
// a brand-new `create` and files through filterNewOnly() unfiltered — up to
// DEFAULT_MAX_ISSUES issues in one tick (signal-ownership.md R4 is meant to
// stop exactly this kind of flood). main() detects "no previous state file"
// under --new-only and runs a BASELINE-ONLY pass instead of the normal
// create/comment/close/reopen flow: this pure function builds the state that
// pass writes — one entry per FAIL/UNVERIFIABLE check tonight, with
// issueNumber left null (no real issue was created) — so night two's
// filterNewOnly() has a real baseline to diff against and files only
// genuinely new rows/checks.
export function buildBaselineState(findings, runDate) {
  const nextState = {};
  for (const checkId of Object.keys(findings)) {
    const finding = findings[checkId];
    const isBad = finding.status === 'FAIL' || finding.status === 'UNVERIFIABLE';
    if (!isBad) continue;
    const rowKeys = (finding.rows || []).map((r) => r.rowKey).sort();
    nextState[checkId] = { issueNumber: null, firstSeen: runDate, lastRowKeys: rowKeys };
  }
  return nextState;
}

// MINOR fix (round 3, T-505): an unguarded JSON.parse on a corrupt, empty, or
// truncated issues-sync-state.json (a partial write from a killed process, a
// disk-full night, a manual edit gone wrong) threw straight out of main()'s
// try block; the `finally` only releases the lock, so the run silently
// wedged forever — every later tick read the same corrupt file and died the
// same way, with no non-zero exit anyone would notice. Pure and testable:
// takes the raw file text (or null when the file does not exist) and never
// throws. `ok: false` tells main() to log the cause and fall through exactly
// as if there were no previous state at all — under --new-only that means a
// fresh BASELINE-ONLY pass, which also self-heals the corrupt file on its
// next successful write.
export function parsePreviousState(rawText) {
  if (rawText == null) return { state: {}, ok: true, hadState: false };
  try {
    const parsed = JSON.parse(rawText);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { state: {}, ok: false, hadState: false, error: 'state file did not contain a JSON object' };
    }
    return { state: parsed, ok: true, hadState: true };
  } catch (e) {
    return { state: {}, ok: false, hadState: false, error: e.message };
  }
}

// MINOR fix (round 3, T-505): write-then-rename instead of a direct
// writeFileSync, so a crash or power loss mid-write can never leave
// issues-sync-state.json half-written (the exact corruption
// parsePreviousState() above now has to defend against). rename() is atomic
// on the same filesystem, which the tmp file always is (same directory).
function writeStateFileAtomic(path, data) {
  const tmpPath = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, data);
  renameSync(tmpPath, path);
}

// MEDIUM fix, pure and testable: build the next issues-sync-state.json from
// the actions ATTEMPTED and their per-action success/failure. A FAILED action
// leaves the previous entry untouched — a failed create must not record an
// issueNumber that doesn't exist, and a failed reopen must not clear
// closedAt (the issue is still closed on GitHub; forgetting that we closed
// it would make every later night treat it as a human close and go silent
// on it forever).
export function buildNextState({ actions, actionResults, previousState, runDate }) {
  const nextState = { ...previousState };
  actions.forEach((action, i) => {
    if (!actionResults[i]) return; // failed (or not yet attempted) — keep prior entry as-is
    if (action.type === 'create') {
      nextState[action.checkId] = { issueNumber: null, firstSeen: action.firstSeen, lastRowKeys: action.rowKeys };
    } else if (action.type === 'comment') {
      nextState[action.checkId] = { ...nextState[action.checkId], lastRowKeys: action.rowKeys };
    } else if (action.type === 'close') {
      nextState[action.checkId] = { ...nextState[action.checkId], issueNumber: action.issueNumber, closedAt: runDate };
    } else if (action.type === 'reopen') {
      const { closedAt, ...rest } = nextState[action.checkId] || {};
      nextState[action.checkId] = { ...rest, issueNumber: action.issueNumber, lastRowKeys: action.rowKeys };
    }
  });
  return nextState;
}

// ---------------------------------------------------------------------------
// Body rendering (pure, testable independent of gh).

function classifyLabel(checkId, registry) {
  const entry = registry?.[checkId];
  return entry?.fixType === 'data-repair' ? NEEDS_DECISION_LABEL : PIPELINE_FAILURE_LABEL;
}

function resolveClassifyLabel(checkId, finding, registry) {
  if (finding.status === 'UNVERIFIABLE') return NEEDS_DECISION_LABEL;
  return classifyLabel(checkId, registry);
}

function renderRows(rows) {
  if (!rows || rows.length === 0) return '_(no row detail captured)_';
  return rows.slice(0, TOP_ROWS_IN_BODY).map((r) => `- **${r.title}**${r.body ? ` — ${r.body}` : ''}`).join('\n');
}

export function renderIssueBody({ checkId, finding, firstSeen, runDate, logPath, registryRow, severity }) {
  const lines = [];
  lines.push(`**Check:** \`${checkId}\` — ${finding.name}`);
  lines.push(`**Status:** ${finding.status}${severity ? ` (severity ${severity})` : ''}`);
  lines.push(`**Detail:** ${finding.detail || '(none)'}`);
  if (finding.status === 'UNVERIFIABLE') {
    lines.push('');
    lines.push('This check was BLIND on the run below (its dependency or oracle was unreachable) — the audit could not confirm PASS or FAIL, which is not the same as healthy.');
  }
  lines.push('');
  lines.push(`**First seen:** ${firstSeen}`);
  lines.push(`**Run date:** ${runDate}`);
  if (registryRow) lines.push(`**Failure-class registry:** ${registryRow}`);
  lines.push('');
  lines.push(`**Top ${Math.min(TOP_ROWS_IN_BODY, (finding.rows || []).length)} of ${(finding.rows || []).length} row(s):**`);
  lines.push(renderRows(finding.rows));
  if (logPath) {
    lines.push('');
    lines.push(`**Run log:** \`${logPath}\``);
  }
  lines.push('');
  lines.push('Closed automatically when the check passes.');
  return lines.join('\n');
}

export function renderCommentBody({ newKeys, resolvedKeys, finding, runDate, targetState }) {
  const lines = targetState === 'CLOSED'
    ? [`Still failing on ${runDate} (status: ${finding.status}) — rows changed since this issue was closed. NOT reopening automatically; a human closed this.`]
    : [`Row-key set changed on ${runDate} (status: ${finding.status}).`];
  if (newKeys.length) lines.push(`\n**New (${newKeys.length}):**\n` + newKeys.map((k) => `- \`${k}\``).join('\n'));
  if (resolvedKeys.length) lines.push(`\n**Resolved (${resolvedKeys.length}):**\n` + resolvedKeys.map((k) => `- \`${k}\``).join('\n'));
  lines.push(`\n${finding.detail || ''}`.trimEnd());
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Runner — the only place that touches `gh`. Every invocation is an argv
// array via execFile, never a shell string (security-baseline.md: never
// concatenate untrusted strings into an interpreted context). Issue/comment
// BODIES go through a temp file + `--body-file`, never `--body <string>` —
// bodies carry DB content (company names, dates, values) and a `--body`
// argv value is visible in `ps` output and gets echoed verbatim into any
// execFile error message; `--body-file` avoids both.

function log(msg) { console.log(`[audit-findings-to-issues] ${msg}`); }

async function ghAvailable() {
  try {
    await execFileAsync('gh', ['auth', 'status'], { timeout: 10000 });
    return true;
  } catch (e) {
    return false;
  }
}

async function withBodyFile(body, fn) {
  const path = join(tmpdir(), `audit-issue-body-${process.pid}-${randomBytes(6).toString('hex')}.md`);
  // LOW (c): 0600 — these bodies carry DB content (company names, values);
  // no other local user on the box should be able to read the temp file.
  writeFileSync(path, body, { encoding: 'utf8', mode: 0o600 });
  try {
    return await fn(path);
  } finally {
    try { unlinkSync(path); } catch { /* best-effort cleanup */ }
  }
}

const MANAGED_LABELS = [
  { name: NIGHTLY_AUDIT_LABEL, color: 'B60205', description: 'Filed by the nightly data-integrity audit cron' },
  { name: NEEDS_DECISION_LABEL, color: '5319E7', description: 'A human decides the fix (e.g. a data repair), not a straight code change' },
  { name: PIPELINE_FAILURE_LABEL, color: 'D93F0B', description: 'Broken pipeline machinery — fixable in code' },
];

// M2: all three labels this script ever attaches must be ensured up front —
// `needs-decision` and `pipeline-failure` are pre-existing repo labels, but
// nothing previously guaranteed they exist, so a deleted/renamed label made
// every `gh issue create --label <that>` fail silently, forever. Returns the
// number of labels that failed to ensure (0 in the healthy case) so main()
// can report an aggregate ISSUES-DEGRADED line without failing the run.
async function ensureLabels(repo, dryRun) {
  let failures = 0;
  for (const l of MANAGED_LABELS) {
    const args = ['label', 'create', l.name, '--repo', repo, '--color', l.color, '--description', l.description, '--force'];
    if (dryRun) { log(`DRY-RUN: gh ${args.join(' ')}`); continue; }
    try { await execFileAsync('gh', args, { timeout: 15000 }); }
    catch (e) { failures += 1; log(`label ensure failed for "${l.name}" (non-fatal): ${e.message}`); }
  }
  return failures;
}

// M1: `--state all` — an issue a human closed must still be found by title so
// it is never recreated. `state` in the returned JSON is what planIssueSync
// uses to tell OPEN from CLOSED.
const LIST_ISSUES_LIMIT = 1000;
async function listIssues(repo) {
  const { stdout } = await execFileAsync('gh',
    ['issue', 'list', '--repo', repo, '--label', NIGHTLY_AUDIT_LABEL, '--state', 'all',
      '--json', 'number,title,state', '--limit', String(LIST_ISSUES_LIMIT)],
    { timeout: 20000 });
  const issues = JSON.parse(stdout);
  // LOW (b): `gh issue list` has no built-in pagination flag alongside
  // --limit — raising the cap to 1000 covers any realistic nightly-audit
  // volume; log loudly if it is ever actually hit so a silent truncation
  // (a human-closed issue past position 1000 looking "gone") gets noticed.
  if (issues.length >= LIST_ISSUES_LIMIT) {
    log(`WARNING: gh issue list returned ${issues.length} issues (== the ${LIST_ISSUES_LIMIT} cap) — the nightly-audit label may have more than this script can see`);
  }
  return issues;
}

async function resolveRepoSlug(cliRepo) {
  if (cliRepo) return cliRepo;
  try {
    const { stdout } = await execFileAsync('git', ['config', '--get', 'remote.origin.url'], { cwd: REPO_ROOT, timeout: 5000 });
    const m = stdout.trim().match(/[:/]([^/]+\/[^/]+?)(\.git)?$/);
    if (m) return m[1];
  } catch { /* fall through to default */ }
  return 'abhayla/IPODhan';
}

// Returns true on success, false on failure (caller aggregates into the
// ISSUES-DEGRADED count) — never throws, so one bad action never stops the
// rest of the run.
async function applyAction(action, { repo, dryRun, registry, runDate, logPath }) {
  if (action.type === 'skip') { log(`SKIP ${action.checkId}: ${action.reason}`); return true; }

  try {
    if (action.type === 'create') {
      const label = resolveClassifyLabel(action.checkId, action.finding, registry);
      const registryRow = registry?.[action.checkId]?.registryRow;
      const severity = registry?.[action.checkId]?.severity;
      const body = renderIssueBody({
        checkId: action.checkId, finding: action.finding, firstSeen: action.firstSeen,
        runDate, logPath, registryRow, severity,
      });
      if (dryRun) { log(`DRY-RUN: gh issue create --repo ${repo} --title "${action.title}" --label ${NIGHTLY_AUDIT_LABEL} --label ${label} --body-file <tmp> (body ${body.length} chars)`); return true; }
      await withBodyFile(body, async (bodyFile) => {
        const args = ['issue', 'create', '--repo', repo, '--title', action.title,
          '--label', NIGHTLY_AUDIT_LABEL, '--label', label, '--body-file', bodyFile];
        const { stdout } = await execFileAsync('gh', args, { timeout: 20000 });
        log(`created issue for ${action.checkId}: ${stdout.trim()}`);
      });
      return true;
    }

    if (action.type === 'comment') {
      const body = renderCommentBody({
        newKeys: action.newKeys, resolvedKeys: action.resolvedKeys, finding: action.finding, runDate,
        targetState: action.targetState,
      });
      if (dryRun) { log(`DRY-RUN: gh issue comment ${action.issueNumber} --repo ${repo} --body-file <tmp> (body ${body.length} chars)`); return true; }
      await withBodyFile(body, async (bodyFile) => {
        const args = ['issue', 'comment', String(action.issueNumber), '--repo', repo, '--body-file', bodyFile];
        await execFileAsync('gh', args, { timeout: 20000 });
        log(`commented on #${action.issueNumber} (${action.targetState}) for ${action.checkId} (${action.newKeys.length} new, ${action.resolvedKeys.length} resolved)`);
      });
      return true;
    }

    if (action.type === 'close') {
      const args = ['issue', 'close', String(action.issueNumber), '--repo', repo, '--comment', action.comment];
      if (dryRun) { log(`DRY-RUN: gh ${args.join(' ')}`); return true; }
      await execFileAsync('gh', args, { timeout: 20000 });
      log(`closed #${action.issueNumber} for ${action.checkId}: ${action.comment}`);
      return true;
    }

    if (action.type === 'reopen') {
      // LOW (b): an UNVERIFIABLE reopen is left as ordinary behaviour (the
      // check is still "bad" and deserves the same reopen), just labeled in
      // the log so a reader can tell "failing again" from "went blind again".
      const kind = action.finding?.status === 'UNVERIFIABLE' ? 'reopen (unverifiable)' : 'reopen';
      const args = ['issue', 'reopen', String(action.issueNumber), '--repo', repo, '--comment', action.comment];
      if (dryRun) { log(`DRY-RUN [${kind}]: gh ${args.join(' ')}`); return true; }
      await execFileAsync('gh', args, { timeout: 20000 });
      log(`${kind} #${action.issueNumber} for ${action.checkId}: ${action.comment}`);
      return true;
    }
  } catch (e) {
    log(`action failed for ${action.checkId} (${action.type}): ${e.message} — continuing with remaining checks`);
    return false;
  }
  return true;
}

function loadFindingsFile(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  // Normalize into { [checkId]: { status, name, detail, rows } }
  const byId = {};
  for (const r of raw.results || []) {
    byId[r.id] = { status: r.status, name: r.name, detail: r.detail, rows: raw.findings?.[r.id] || [] };
  }
  return { runDate: raw.runDate, findings: byId };
}

function loadRegistry(path) {
  if (!existsSync(path)) return {};
  try {
    const json = JSON.parse(readFileSync(path, 'utf8'));
    const out = {};
    for (const c of json.checks || []) {
      out[c.id] = {
        severity: c.severity,
        registryRow: c.registryRow || null,
        // No project-wide "fix type" taxonomy exists yet in detection-checks.json
        // (only one row currently carries `registryRow`). Until that lands,
        // classify conservatively: a check whose finding is about DATA ALREADY
        // STORED wrong (issue_size/lot-band/corporate-action-shape/segment/
        // sector rows) is a data-repair decision for a human; a check about the
        // PIPELINE MACHINERY (routes, freshness, step ledger, pm2, wire-or-retire,
        // NSE cross-check, document-state) is a pipeline-failure a worker fixes
        // in code. UNVERIFIABLE always needs a human decision regardless of id.
        fixType: DATA_REPAIR_CHECK_IDS.has(c.id) ? 'data-repair' : 'pipeline',
      };
    }
    return out;
  } catch (e) {
    log(`could not parse ${path}: ${e.message} — proceeding with no registry metadata`);
    return {};
  }
}

// See loadRegistry() comment above for the rationale. A test asserts every id
// here is a real check in docs/reviews/detection-checks.json.
export const DATA_REPAIR_CHECK_IDS = new Set([
  'c_issue_size_floor', 'c_issue_size_consistency',
  'd_lot_band_window', 'd_corporate_action_shape',
  'j_sector_populated', 'j_listed_sector_missing', 'j_segment_not_null',
  'j_dead_source_retire_by',
  'm_brlm_count', 'm_brlm_children_have_column', 'm_document_type_classifier',
  'm_extraction_stuck', // round 5/6: needs-decision — a human must review a MANUAL_REVIEW/HARD_FAILURE document, not just wait for a retry
]);

export function parseArgs(argv) {
  const opts = { dryRun: process.env.AUDIT_ISSUES_DRY_RUN === '1', maxIssues: DEFAULT_MAX_ISSUES, repo: null, findingsPath: null, newOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--new-only') opts.newOnly = true;
    else if (a === '--repo') opts.repo = argv[++i];
    else if (a === '--max-issues') opts.maxIssues = parseInt(argv[++i], 10);
    else if (!a.startsWith('--')) opts.findingsPath = a;
  }
  // LOW (d): a malformed --max-issues (non-numeric) must not silently disable
  // the safety cap (NaN <= 0 is always false, so budget checks would never
  // trip and every FAIL/UNVERIFIABLE check would try to create/comment).
  if (Number.isNaN(opts.maxIssues)) {
    console.log(`[audit-findings-to-issues] WARNING: --max-issues was not a number — falling back to the default (${DEFAULT_MAX_ISSUES})`);
    opts.maxIssues = DEFAULT_MAX_ISSUES;
  }
  return opts;
}

// LOW (a): match the cron's own log naming — vps-data-audit-cron.sh stamps
// run-<date>.log with bash's `date +%F`, which is the box's LOCAL date, not
// UTC. findings-latest.json's runDate (from audit-detection-floor.mjs) is
// UTC, so the two can disagree near a day boundary; the log path quoted in
// an issue BODY should point at the file the cron actually produced.
export function localDateStamp(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// LOW (e): a simple mtime-based lockfile so an overlapping run (a slow tick
// still finishing when the next fires) skips instead of racing on
// issues-sync-state.json or double-filing the same check. Stale after 30
// minutes — a crashed holder must not wedge every future run forever.
export const LOCK_STALE_MS = 30 * 60 * 1000;

// LOW (a): 'wx' (O_CREAT|O_EXCL) makes the create-if-absent step atomic — two
// processes racing to acquire can no longer both pass an existsSync() check
// and both believe they hold the lock.
function tryCreateLockFile(lockPath) {
  try { writeFileSync(lockPath, String(process.pid), { flag: 'wx' }); return true; }
  catch (e) { if (e.code === 'EEXIST') return false; throw e; }
}

export function acquireLock(stateDir) {
  const lockPath = join(stateDir, 'issues-sync.lock');
  try {
    if (tryCreateLockFile(lockPath)) return lockPath;
  } catch { return null; /* unexpected fs error — fail closed, don't hold a lock we can't trust */ }

  // Lock file already exists — reclaim it only if stale, still via 'wx' so a
  // second process racing the same reclaim cannot both win.
  try {
    if (Date.now() - statSync(lockPath).mtimeMs >= LOCK_STALE_MS) {
      try { unlinkSync(lockPath); } catch { /* someone else may already have removed/renewed it */ }
      if (tryCreateLockFile(lockPath)) return lockPath;
    }
  } catch { /* stat/create failed — treat as held */ }
  return null;
}

export function releaseLock(lockPath) {
  if (!lockPath) return;
  try { unlinkSync(lockPath); } catch { /* best-effort */ }
}

export const CANONICAL_STATE_DIR = '/root/data-audit-ipodhan/state';

/**
 * Round 6: the state-dir resolution used to fall back to `tmpdir()` whenever
 * neither `DETECTION_FLOOR_STATE_DIR` nor the canonical `/root/data-audit-
 * ipodhan/state` existed — silently on the real box too. In LIVE mode (not
 * dry-run — the vps-data-audit-cron.sh wrapper only runs without
 * AUDIT_ISSUES_DRY_RUN once the `issues-live` marker has been touched, see
 * that script's header comment) a missing canonical dir means the cron
 * environment itself is broken (wrong box, bad mount, a fresh box the
 * one-time setup step never ran on) — writing sync state + real GitHub
 * issues into a process-local tmpdir that vanishes on reboot silently
 * desyncs state from reality forever. Refuse instead. A DRY run (a
 * developer's laptop, or the cron wrapper's own safe default before the
 * marker is touched) may still use tmpdir — it never persists real state.
 *
 * Pure + DI'd on `existsFn` so this is unit-testable without touching a real
 * filesystem path under /root.
 */
export function resolveStateDirOrRefuse(env, dryRun, existsFn = existsSync) {
  if (env.DETECTION_FLOOR_STATE_DIR) return { dir: env.DETECTION_FLOOR_STATE_DIR, refused: false };
  if (existsFn(CANONICAL_STATE_DIR)) return { dir: CANONICAL_STATE_DIR, refused: false };
  if (dryRun) return { dir: tmpdir(), refused: false };
  return { dir: null, refused: true, message: `ISSUES-SKIP: state dir ${CANONICAL_STATE_DIR} missing` };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  const stateDirResolution = resolveStateDirOrRefuse(process.env, opts.dryRun);
  if (stateDirResolution.refused) {
    console.log(stateDirResolution.message);
    return;
  }
  const STATE_DIR = stateDirResolution.dir;

  const lockPath = acquireLock(STATE_DIR);
  if (!lockPath) {
    console.log('ISSUES-SKIP: another sync is running');
    return;
  }

  try {
    const findingsPath = opts.findingsPath || join(STATE_DIR, 'findings-latest.json');
    const syncStatePath = join(STATE_DIR, 'issues-sync-state.json');
    const registryPath = join(REPO_ROOT, 'docs', 'reviews', 'detection-checks.json');

    if (!existsSync(findingsPath)) {
      console.log(`ISSUES-SKIP: no findings file at ${findingsPath} — audit-detection-floor.mjs has not run yet tonight`);
      return;
    }

    let loaded;
    try {
      loaded = loadFindingsFile(findingsPath);
    } catch (e) {
      console.log(`ISSUES-SKIP: could not parse ${findingsPath}: ${e.message}`);
      return;
    }

    // M3: a findings file from a PRIOR run (e.g. tonight's audit crashed
    // before it could rewrite the file) must never be synced as if it were
    // tonight's result — that can close an issue on a stale PASS that no
    // longer holds.
    const today = istDayIso();
    if (loaded.runDate !== today) {
      console.log(`ISSUES-SKIP: findings runDate ${loaded.runDate} is not today (${today})`);
      return;
    }

    const registry = loadRegistry(registryPath);
    // MINOR fix (round 3, T-505): parsePreviousState() never throws — a
    // corrupt/truncated state file is logged and treated as "no previous
    // state" instead of crashing this run (and every run after it) silently.
    const stateParse = parsePreviousState(existsSync(syncStatePath) ? readFileSync(syncStatePath, 'utf8') : null);
    if (!stateParse.ok) {
      log(`WARN: corrupt/unreadable state file at ${syncStatePath} (${stateParse.error}) — treating as no previous state`);
    }
    const hadPreviousState = stateParse.hadState;
    const previousState = stateParse.state;

    // MAJOR fix (round 2, T-505): --new-only with NO previous state file is
    // night one — there is nothing yet to diff a "new" finding against, so
    // filterNewOnly() would otherwise wave every failing check through as a
    // `create` (up to DEFAULT_MAX_ISSUES in one tick). Run a BASELINE-ONLY
    // pass instead: record tonight's findings, file/create/comment/reopen
    // NOTHING (closes are moot too — no issue exists yet to close), and let
    // night two's diff against this baseline decide what is genuinely new.
    // This never runs `gh` at all, so it costs nothing on a fresh box.
    if (opts.newOnly && !hadPreviousState) {
      const baselineState = buildBaselineState(loaded.findings, loaded.runDate);
      const recordedCount = Object.keys(baselineState).length;
      log(`NEW-ONLY BASELINE: no previous state; recorded ${recordedCount} finding(s), filed 0`);
      if (!opts.dryRun) {
        try {
          writeStateFileAtomic(syncStatePath, JSON.stringify(baselineState, null, 2));
        } catch (e) {
          log(`could not write baseline state: ${e.message}`);
        }
      } else {
        log('DRY-RUN: baseline state not written');
      }
      return;
    }

    // gh is needed only from here on. The baseline-only pass above never runs
    // gh, so it must not be gated on gh being installed/authenticated (#1178:
    // a CI runner has no gh login, and the baseline was silently skipped).
    const available = await ghAvailable();
    if (!available && !opts.dryRun) {
      console.log('ISSUES-SKIP: gh not installed or not authenticated — see `gh auth status`');
      return;
    }

    const repo = await resolveRepoSlug(opts.repo);

    let degradedCount = 0;
    let issues;
    // M4: `gh issue list` is READ-ONLY — a dry run must still call it so the
    // preview reflects the REAL create/comment/close/reopen decision instead
    // of pretending nothing exists. Only WRITES (label ensure, issue
    // create/comment/close/reopen) are suppressed under --dry-run.
    if (!available) {
      log('DRY-RUN (no gh): assuming no existing issues');
      issues = [];
      degradedCount += await ensureLabels(repo, opts.dryRun);
    } else {
      try {
        degradedCount += await ensureLabels(repo, opts.dryRun);
        issues = await listIssues(repo);
      } catch (e) {
        if (opts.dryRun) {
          log(`DRY-RUN: could not list issues (${e.message}) — assuming none`);
          issues = [];
        } else {
          console.log(`ISSUES-SKIP: gh call failed: ${e.message}`);
          return;
        }
      }
    }

    // Only FAIL/UNVERIFIABLE checks are candidates for create, but a check
    // that WAS bad and is now PASS still needs to be considered for close —
    // so pass every check's finding through, planIssueSync() decides.
    let actions = planIssueSync({
      findings: loaded.findings,
      issues,
      previousState,
      today: loaded.runDate,
      maxIssues: opts.maxIssues,
    });
    if (opts.newOnly) {
      actions = filterNewOnly(actions, previousState);
      log('--new-only: filing only findings absent from the previous night (create + rows with a new key); resolved-only/unchanged comments downgraded to skip');
    }

    const logPath = join(STATE_DIR, `run-${localDateStamp()}.log`);
    // MEDIUM: capture per-action success so the state write below can skip a
    // FAILED action's state transition. Without this, a reopen whose `gh
    // issue reopen` call actually failed still had its closedAt cleared in
    // our state — the issue stays closed on GitHub, but we'd remember it as
    // "reopened", so every later night reads the still-closed issue as a
    // human close and goes silent on it forever.
    const actionResults = [];
    for (const action of actions) {
      const ok = await applyAction(action, { repo, dryRun: opts.dryRun, registry, runDate: loaded.runDate, logPath });
      actionResults.push(ok);
      if (!ok) degradedCount += 1;
    }

    // Minor (a): a dry run must not mutate state — it is a preview, not a sync.
    if (opts.dryRun) {
      console.log(`[audit-findings-to-issues] done: ${actions.length} action(s) planned [dry-run, state untouched]`);
      if (degradedCount > 0) console.log(`ISSUES-DEGRADED: ${degradedCount} action(s) failed`);
      return;
    }

    // Persist next state from the actions that actually SUCCEEDED (or were a
    // no-op skip) — a failed action leaves the previous entry untouched, so a
    // failed create records no issueNumber and a failed reopen keeps closedAt
    // set (it is still closed on GitHub). Closed entries are KEPT (M1) with a
    // closedAt stamp, never deleted. A successful reopen (H1) clears closedAt
    // so the NEXT close is recognised as ours again.
    const nextState = buildNextState({ actions, actionResults, previousState, runDate: loaded.runDate });
    // Re-resolve real issue numbers for creates from a fresh list.
    try {
      const refreshed = await listIssues(repo);
      for (const checkId of Object.keys(nextState)) {
        if (nextState[checkId]?.issueNumber == null) {
          const finding = loaded.findings[checkId];
          const title = `[nightly-audit] ${checkId}: ${finding?.name || ''}`;
          const match = refreshed.find((i) => i.title === title);
          if (match) nextState[checkId].issueNumber = match.number;
        }
      }
    } catch (e) {
      log(`could not refresh issue numbers after sync: ${e.message}`);
    }

    try {
      writeStateFileAtomic(syncStatePath, JSON.stringify(nextState, null, 2));
    } catch (e) {
      log(`could not persist ${syncStatePath}: ${e.message} — next run may re-create/re-comment`);
    }

    console.log(`[audit-findings-to-issues] done: ${actions.length} action(s) (${actions.filter((a) => a.type !== 'skip').length} applied to GitHub)`);
    if (degradedCount > 0) console.log(`ISSUES-DEGRADED: ${degradedCount} action(s) failed`);
  } finally {
    releaseLock(lockPath);
  }
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}`;
if (isMain || process.argv[1]?.endsWith('audit-findings-to-issues.mjs')) {
  main()
    .then(() => process.exit(0))
    .catch((e) => { console.log(`ISSUES-SKIP: unexpected error: ${e.stack || e.message}`); process.exit(0); });
}
