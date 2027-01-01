// D178 with repeat runs (coordinator, row E-release-4, 31 Dec 2026). One run per version cannot tell an unstable
// test from a broken one. A test that failed only on the new version in the single full run counts as "fails on
// both" only when the saved Playwright line-reporter logs of repeat runs show it: enough runs on each version,
// real failures on production, the new failure rate not clearly higher (in total and for each way of failing), every
// way the new version fails (the whole text of its report; in its repeat runs and in the full run, retries included)
// also seen on production, each log stamped with the sha it ran, a row and an owner. A test may fail in more than one
// way; a way seen only on the new version stops.
// Counts are read from the logs; no number in the input file is trusted. Pure: the caller reads the files.
import { createHash } from 'node:crypto';

export const MIN_RUNS = 100;
// One-sided Fisher exact test: the chance of this many or more failures on the new version if both rates are equal.
export const CLEARLY_WORSE_P = 0.05;

const SIZE_OF = { chromium: 'desktop', 'phone-360': 'phone' };
const ANSI = /\u001b\[[0-9;]*[A-Za-z]|\[1A\[2K/g;
const TITLE = /\[([\w-]+)\] › (?:tests\/e2e\/)?(\S+?):\d+:\d+ › (.+?)(?:\s*─+)?\s*$/;

const keyOf = (project, file, titles) => `${SIZE_OF[project] ?? project} | ${file} > ${titles.split(' › ').join(' > ')}`;

const stripAnsi = (text) => text.replace(ANSI, '');

// Attachment headers, file paths and rules differ from run to run and say nothing about what broke.
const NOT_REPORT = /^(attachment #\d|Error Context:|Usage:|npx playwright show-trace|test-results\/\S+$|[─-]{8,}$)/;
// Values that are different in every run by nature. Any other value, so another "Received", is another way.
const PER_RUN = [
  [/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '<id>'],
  [/\b(?=[a-f]*\d)[0-9a-f]{24,}\b/g, '<id>'],
  [/:r[0-9a-z]+:|«r[0-9a-z]+»/g, '<id>'],
  [/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/g, '<time>'],
  [/\b\d\d:\d\d:\d\d(?:\.\d+)?\b/g, '<time>'],
  [/\b1[6-9]\d{11}\b/g, '<time>'],
];
// What was asserted and what was found are never masked: a time that is hours off is the fault itself.
const VALUE_LINE = /^(Expected|Received)\b|unexpected value "/;
// Against a bound ("Expected: < 3000") the number found is a measurement and differs on every run.
const BOUND = /^Expected:\s+[<>]=?\s/;
// In a call log, how often a step repeats, how long it waited and whether a navigation was still on the way are
// timing. The steps themselves are kept, each once and in one order.
// A navigation step is timing only when the report shows that address anyway; another address is what broke.
const WAIT_STEP = /^- waiting \d+ms/;
const NAVIGATION_STEP = /^- (?:waiting for" (.*)" navigation to finish|navigated to "(.*)")/;

/** The whole text of one attempt, without what changes by itself. `exact` also keeps the positions in the files. */
function reportText(lines, exact) {
  const out = [];
  let steps = null;
  const shown = new Set(lines.flatMap((l) => [...l.matchAll(/(?:^Received[^:]*:\s+|unexpected value )"(.*)"$/g)].map((m) => m[1])));
  const bounded = lines.some((l) => BOUND.test(l));
  const timing = (step) => {
    const to = NAVIGATION_STEP.exec(step);
    return WAIT_STEP.test(step) || (to !== null && shown.has(to[1] ?? to[2]));
  };
  const closeLog = () => {
    if (steps) out.push(...[...steps].sort());
    steps = null;
  };
  for (const raw of lines) {
    if (NOT_REPORT.test(raw)) continue;
    let line = VALUE_LINE.test(raw) ? raw : PER_RUN.reduce((text, [from, to]) => text.replace(from, to), raw);
    line = line.replace(/\.nth\(\d+\)/g, '.nth()');
    if (bounded && /^Received\b/.test(line)) line = line.replace(/-?\d+(\.\d+)?/g, '<measured>');
    if (steps && /^(- |\d+ × )/.test(line)) {
      line = line.replace(/^(- )?(\d+ × )?(- )?/, '- ');
      if (!timing(line)) steps.add(line);
      continue;
    }
    closeLog();
    if (!exact) {
      // The code around the failing line moves with unrelated edits; the marked line itself is what failed.
      if (/^(\d+ )?\||^\^/.test(line)) continue;
      line = line.replace(/^>\s*\d+ \|\s*/, '> ').replace(/^(at .*?):\d+:\d+(\)?)$/, '$1$2');
    }
    out.push(line);
    if (line === 'Call log:') steps = new Set();
  }
  closeLog();
  return out;
}

/** What a failure report says broke: the error, the locator it waited for, the source line, its position, all text. */
function readFailures(lines) {
  const blocks = [];
  let block = null;
  const attempt = (key) => ({ key, error: null, locator: null, source: null, root: null, position: null, text: [] });
  let current = null;
  for (const line of lines) {
    // Every line of a report is indented. Progress, console output of any test and closing notes are no part of it.
    if (/^\S|^\s+Slow test/.test(line)) block = null;
    const header = /^\s+\d+\) \[/.test(line) ? TITLE.exec(line) : null;
    if (header) {
      block = { ...attempt(keyOf(header[1], header[2], header[3])), retries: [] };
      current = block;
      blocks.push(block);
      continue;
    }
    if (/^\s+\d+ (passed|failed|flaky|skipped|did not run|interrupted)\b/.test(line)) block = null;
    if (!block) continue;
    if (header) continue;
    if (/^\s*Retry #\d/.test(line)) {
      current = attempt(block.key);
      block.retries.push(current);
      continue;
    }
    if (line.trim()) current.text.push(line.trim().replace(/(?:\/[^\s/():]+)+\/tests\//g, 'tests/'));
    const error = /^\s+((?:\w*Error): .+?)\s*$/.exec(line);
    if (error && !current.error) current.error = error[1];
    // .nth(i) is the loop index of the same locator, not a different one.
    const locator = /waiting for (.+?)\s*$/.exec(line);
    if (locator && !current.locator) current.locator = locator[1].replace(/\.nth\(\d+\)/g, '.nth()');
    const source = /^\s*>\s*\d+ \|\s*(.+?)\s*$/.exec(line);
    if (source && !current.source) current.source = source[1];
    const at = /^\s+at (\S+?)\/tests\/(\S+:\d+:\d+)/.exec(line);
    if (at && !current.root) {
      current.root = at[1];
      current.position = at[2];
    }
  }
  return blocks;
}

const incomplete = (b) => !b.error || !b.source || !b.root;
// A report that lacks an error, a source line or a position is matched on its text with the positions kept.
const signature = (b) =>
  incomplete(b) ? `unreadable report: ${reportText(b.text, true).join(' / ')}` : [b.error, b.locator ?? 'no locator', b.source, ...reportText(b.text, false)].join(' / ');
const empty = (b) => incomplete(b) && reportText(b.text, true).length === 0;
// What is printed for a way. The signature is the whole report, too long to read in a release review.
const label = (b) =>
  incomplete(b)
    ? signature(b)
    : [b.error, b.locator ?? 'no locator', b.source, ...reportText(b.text, false).filter((l) => /^Received/.test(l))].join(' | ');

/**
 * One log of one `--repeat-each` run of one test. Its first line `E2E-SHA <40 hex>` is written by the runner from
 * the checkout it runs. Anything the log cannot account for is a problem, never skipped.
 */
export function readRepeatLog(text, key) {
  const problems = [];
  const lines = stripAnsi(text).split('\n');
  let planned = null;
  const counts = {};
  const others = new Set();
  const shas = lines.map((l) => /^E2E-SHA (\S+)\s*$/.exec(l)?.[1]).filter(Boolean);
  if (shas.length !== 1 || !/^[0-9a-f]{40}$/.test(shas[0])) problems.push('it must hold exactly one "E2E-SHA <40 hex>" line');
  for (const line of lines) {
    const running = /^Running (\d+) tests? using/.exec(line);
    if (running) {
      if (planned !== null) problems.push('two runs in one log');
      planned = Number(running[1]);
      continue;
    }
    const summary = /^\s+(\d+) (passed|failed|flaky|skipped|did not run|interrupted)\b/.exec(line);
    if (summary) {
      counts[summary[2]] = (counts[summary[2]] ?? 0) + Number(summary[1]);
      continue;
    }
    const title = TITLE.exec(line);
    if (title && keyOf(title[1], title[2], title[3]) !== key) others.add(keyOf(title[1], title[2], title[3]));
  }
  const blocks = readFailures(lines);
  const failed = counts.failed ?? 0;
  const passed = counts.passed ?? 0;
  if (planned === null) problems.push('no "Running N tests" line: not a line-reporter log');
  else if (passed + failed !== planned) problems.push(`${passed} passed and ${failed} failed do not add up to the ${planned} runs started`);
  for (const other of others) problems.push(`the log holds another test: ${other}`);
  if (blocks.length !== failed) problems.push(`${failed} failed but ${blocks.length} failure reports`);
  if (blocks.some((b) => b.retries.length)) problems.push('the log holds a retry: repeat runs must use --retries=0');
  if (blocks.some(empty)) problems.push('a failure report with nothing in it to compare');
  if (!lines.some((l) => TITLE.test(l))) problems.push('the log names no test');
  return { sha: shas[0], runs: passed + failed, failed, failures: blocks, problems };
}

/** The failure of `key` in the log of the full run. That reporter cuts long titles, so a header is a prefix. */
export function fullRunFailure(text, key) {
  return readFailures(stripAnsi(text).split('\n')).filter((b) => key.startsWith(b.key.trimEnd()) && b.key.length > key.indexOf(' > ') + 3);
}

// The lines of a new way that the closest production report does not hold, so the reviewer sees what differs.
function notOnProduction(failure, production) {
  const mine = reportText(failure.text, false);
  const missing = production.map((p) => new Set(reportText(p.text, false))).map((held) => mine.filter((l) => !held.has(l)));
  const closest = missing.sort((a, b) => a.length - b.length)[0];
  return closest?.length ? ` (not in any production report: ${closest.slice(0, 3).join(' / ')})` : '';
}

const logFactorial = (n) => {
  let sum = 0;
  for (let i = 2; i <= n; i += 1) sum += Math.log(i);
  return sum;
};
const logChoose = (n, k) => logFactorial(n) - logFactorial(k) - logFactorial(n - k);

export function fisherOneSided({ oldFailed, oldRuns, newFailed, newRuns }) {
  const failures = oldFailed + newFailed;
  let p = 0;
  for (let x = newFailed; x <= Math.min(failures, newRuns); x += 1) {
    if (failures - x > oldRuns) continue;
    p += Math.exp(logChoose(newRuns, x) + logChoose(oldRuns, failures - x) - logChoose(oldRuns + newRuns, failures));
  }
  return Math.min(1, p);
}

const given = (v) => typeof v === 'string' && v.trim().length > 0;

/**
 * `input` = {tests: [{test: "<size> | <name>", cause, row, owner, full_run_log, logs: {<sha>: [file, ...]}}]};
 * `read` returns a log's text. `broken` = keys that failed on the candidate and not on production in the single full run.
 * Returns the keys proven to fail on both, the lines the reviewer checks, and every reason to stop.
 */
export function judgeRepeatRuns({ input, broken, prodSha, candidate, read }) {
  const problems = [];
  const lines = [];
  const accepted = new Set();
  const seenLogs = new Map();
  for (const t of input?.tests ?? []) {
    const bad = [];
    const name = t.test ?? '(no test name)';
    if (!broken.includes(t.test)) bad.push('it is not a newly broken test of this run');
    for (const field of ['cause', 'row', 'owner']) if (!given(t[field])) bad.push(`no ${field}`);
    const side = (label, sha) => {
      const total = { runs: 0, failed: 0, failures: [] };
      const files = t.logs?.[sha] ?? [];
      if (!files.length) bad.push(`no logs for ${label} (${sha.slice(0, 12)})`);
      for (const file of files) {
        let text;
        try {
          text = read(file);
        } catch {
          bad.push(`${label} log cannot be read: ${file}`);
          continue;
        }
        const hash = createHash('sha256').update(text).digest('hex');
        if (seenLogs.has(`${t.test} ${hash}`)) bad.push(`${file} is the same log as ${seenLogs.get(`${t.test} ${hash}`)}`);
        seenLogs.set(`${t.test} ${hash}`, file);
        const log = readRepeatLog(text, t.test);
        bad.push(...log.problems.map((p) => `${file}: ${p}`));
        total.runs += log.runs;
        total.failed += log.failed;
        total.failures.push(...log.failures);
        if (log.sha && log.sha !== sha) bad.push(`${file} was run on ${log.sha.slice(0, 12)}, but is listed for ${label} (${sha.slice(0, 12)})`);
      }
      if (total.runs < MIN_RUNS) bad.push(`${label}: ${total.runs} runs, at least ${MIN_RUNS} are needed`);
      return total;
    };
    const old = side('production', prodSha);
    const cand = side('the candidate', candidate);
    if (old.failed < 1) bad.push('it never failed on production in the repeat runs');
    const full = [];
    const fullFile = t.full_run_log;
    if (!given(fullFile)) bad.push('no full_run_log (the line-reporter log of the full run of the candidate)');
    else {
      try {
        full.push(...fullRunFailure(read(fullFile), t.test));
      } catch {
        bad.push(`the full run log cannot be read: ${fullFile}`);
      }
      if (full.length !== 1 || empty(full[0])) bad.push(`the full run log does not hold exactly one readable failure of this test (found ${full.length})`);
    }
    const newFailures = [...cand.failures, ...full.slice(0, 1)];
    const modes = new Map();
    const count = (failures, side_) => {
      for (const f of failures) {
        const mode = modes.get(signature(f)) ?? { production: [], candidate: [] };
        mode[side_].push(f);
        modes.set(signature(f), mode);
      }
    };
    count(old.failures, 'production');
    count(newFailures, 'candidate');
    // Two ways can read alike in short; a number tells them apart.
    const names = new Map();
    for (const [mode, seen] of modes) {
      const short = label(seen.production[0] ?? seen.candidate[0]);
      const same = [...names.values()].filter((n) => n === short || n.startsWith(`${short} [way `)).length;
      names.set(mode, same ? `${short} [way ${same + 1}]` : short);
    }
    for (const retry of full[0]?.retries ?? []) {
      if (!modes.get(signature(retry))?.production.length) bad.push(`a failure seen only on the new version, in a retry of the full run: ${label(retry)}`);
    }
    for (const [mode, seen] of modes) {
      if (!seen.production.length) bad.push(`a failure seen only on the new version: ${names.get(mode)}${notOnProduction(seen.candidate[0], old.failures)}`);
      for (const [side_, list] of [['production', seen.production], ['the candidate', seen.candidate]]) {
        const positions = new Set(list.map((f) => f.position));
        if (positions.size > 1) bad.push(`${side_} failures are at different positions: ${[...positions].join(', ')}`);
      }
      // The repeat runs only: the full run is one run and has no share.
      const inRepeats = seen.candidate.filter((f) => !full.includes(f)).length;
      if (!seen.production.length || !old.runs || !cand.runs) continue;
      const share = fisherOneSided({ oldFailed: seen.production.length, oldRuns: old.runs, newFailed: inRepeats, newRuns: cand.runs });
      if (share < CLEARLY_WORSE_P)
        bad.push(
          `one way of failing is clearly worse: production ${seen.production.length} of ${old.runs}, candidate ${inRepeats} of ${cand.runs} (one-sided Fisher exact p = ${share.toFixed(4)}, limit ${CLEARLY_WORSE_P}): ${names.get(mode)}`,
        );
    }
    const p = old.runs && cand.runs ? fisherOneSided({ oldFailed: old.failed, oldRuns: old.runs, newFailed: cand.failed, newRuns: cand.runs }) : 0;
    const counts = `production ${old.failed} of ${old.runs} failed, candidate ${cand.failed} of ${cand.runs}`;
    if (p < CLEARLY_WORSE_P) bad.push(`the new version is clearly worse: ${counts} (one-sided Fisher exact p = ${p.toFixed(4)}, limit ${CLEARLY_WORSE_P})`);
    if (bad.length) problems.push(...bad.map((b) => `repeat runs refused for ${name}: ${b}`));
    else {
      accepted.add(t.test);
      const ways = [...modes].map(([mode, seen]) => `${names.get(mode)} (production ${seen.production.length}, new ${seen.candidate.length} incl. the full run)`);
      lines.push(
        `fails on both by repeat runs: ${name}: ${counts} (one-sided Fisher exact p = ${p.toFixed(3)}, stops below ${CLEARLY_WORSE_P}); failure${ways.length > 1 ? 's' : ''}: ${ways.join(' // ')} (${t.row}, ${t.owner}: ${t.cause}). Not added to the old list: the next release has to show it again`,
      );
    }
  }
  return { accepted, lines, problems };
}
