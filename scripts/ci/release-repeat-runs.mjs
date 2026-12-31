// D178 with repeat runs (coordinator, row E-release-4, 31 Dec 2026). One run per version cannot tell an unstable
// test from a broken one. A test that failed only on the new version in the single full run counts as "fails on
// both" only when the saved Playwright line-reporter logs of repeat runs show it: enough runs on each version,
// real failures on production, the new failure rate not clearly higher, one error on both, a row and an owner.
// Counts are read from the logs; no number in the input file is trusted. Pure: the caller reads the files.
import { createHash } from 'node:crypto';

export const MIN_RUNS = 100;
// One-sided Fisher exact test: the chance of this many or more failures on the new version if both rates are equal.
export const CLEARLY_WORSE_P = 0.05;

const SIZE_OF = { chromium: 'desktop', 'phone-360': 'phone' };
const ANSI = /\u001b\[[0-9;]*[A-Za-z]|\[1A\[2K/g;
const TITLE = /\[([\w-]+)\] › (?:tests\/e2e\/)?(\S+?):\d+:\d+ › (.+?)(?:\s*─+)?\s*$/;

const keyOf = (project, file, titles) => `${SIZE_OF[project] ?? project} | ${file} > ${titles.split(' › ').join(' > ')}`;

/** One log of one `--repeat-each` run of one test. Anything it cannot account for is a problem, never skipped. */
export function readRepeatLog(text, key) {
  const problems = [];
  const lines = text.replace(ANSI, '').split('\n');
  let planned = null;
  let block = null;
  const blocks = [];
  const counts = {};
  const others = new Set();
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
      block = null;
      continue;
    }
    const failure = /^\s+\d+\) \[/.test(line);
    const title = TITLE.exec(line);
    if (title && keyOf(title[1], title[2], title[3]) !== key) others.add(keyOf(title[1], title[2], title[3]));
    if (failure) {
      block = { error: null, root: null };
      blocks.push(block);
      continue;
    }
    if (!block) continue;
    if (/Retry #\d/.test(line)) problems.push('the log holds a retry: repeat runs must use --retries=0');
    const error = /^\s+((?:\w*Error): .+?)\s*$/.exec(line);
    if (error && !block.error) block.error = error[1];
    const at = /^\s+at (\S+?)\/tests\/\S+:\d+:\d+/.exec(line);
    if (at && !block.root) block.root = at[1];
  }
  const failed = counts.failed ?? 0;
  const passed = counts.passed ?? 0;
  if (planned === null) problems.push('no "Running N tests" line: not a line-reporter log');
  else if (passed + failed !== planned) problems.push(`${passed} passed and ${failed} failed do not add up to the ${planned} runs started`);
  for (const other of others) problems.push(`the log holds another test: ${other}`);
  if (blocks.length !== failed) problems.push(`${failed} failed but ${blocks.length} failure reports`);
  if (blocks.some((b) => !b.error || !b.root)) problems.push('a failure report without an error line or a file position');
  if (!lines.some((l) => TITLE.test(l))) problems.push('the log names no test');
  return { runs: passed + failed, failed, errors: blocks.map((b) => b.error), roots: blocks.map((b) => b.root), problems };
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
 * `input` = {tests: [{test: "<size> | <name>", cause, row, owner, logs: {<sha>: [file, ...]}}]}; `read` returns a
 * log's text. `broken` = keys that failed on the candidate and not on production in the single full run.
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
      const total = { runs: 0, failed: 0, errors: [], roots: [] };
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
        total.errors.push(...log.errors);
        total.roots.push(...log.roots);
      }
      if (total.runs < MIN_RUNS) bad.push(`${label}: ${total.runs} runs, at least ${MIN_RUNS} are needed`);
      return total;
    };
    const old = side('production', prodSha);
    const cand = side('the candidate', candidate);
    if (old.failed < 1) bad.push('it never failed on production in the repeat runs');
    const errors = [...new Set([...old.errors, ...cand.errors])];
    if (errors.length > 1) bad.push(`more than one error, so not one cause: ${errors.join(' // ')}`);
    const oldRoots = new Set(old.roots);
    if (oldRoots.size > 1 || new Set(cand.roots).size > 1) bad.push('the logs of one version come from more than one checkout');
    if (cand.roots.some((r) => oldRoots.has(r))) bad.push('production and candidate logs come from the same checkout');
    const p = old.runs && cand.runs ? fisherOneSided({ oldFailed: old.failed, oldRuns: old.runs, newFailed: cand.failed, newRuns: cand.runs }) : 0;
    const counts = `production ${old.failed} of ${old.runs} failed, candidate ${cand.failed} of ${cand.runs}`;
    if (p < CLEARLY_WORSE_P) bad.push(`the new version is clearly worse: ${counts} (one-sided Fisher exact p = ${p.toFixed(4)}, limit ${CLEARLY_WORSE_P})`);
    if (bad.length) problems.push(...bad.map((b) => `repeat runs refused for ${name}: ${b}`));
    else {
      accepted.add(t.test);
      lines.push(
        `fails on both by repeat runs: ${name}: ${counts} (one-sided Fisher exact p = ${p.toFixed(3)}, stops below ${CLEARLY_WORSE_P}); error: ${errors.join('')} (${t.row}, ${t.owner}: ${t.cause}). Not added to the old list: the next release has to show it again`,
      );
    }
  }
  return { accepted, lines, problems };
}
