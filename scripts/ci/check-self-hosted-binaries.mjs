#!/usr/bin/env node
/**
 * check-self-hosted-binaries - a job that runs on the self-hosted VPS runner (and the shell scripts its steps
 * call) may only use command-line tools that runner has.
 *
 * WHY: on 2026-12-14 09:04 IST the release 5 prod deploy was refused because the pre-flight gate in
 * deploy-linux.yml called `gh`, which the runner does not have. Its tests ran on GitHub-hosted runners, where
 * `gh` exists. The tool list below comes from the read-only runner-tools-probe.yml run of 2026-12-14 (TOOL_MISSING
 * lines). Re-run that workflow and edit MISSING_ON_RUNNER when the runner changes.
 *
 * What it does: for every workflow under .github/workflows/, finds the jobs whose runs-on lists `self-hosted`,
 * takes their `run:` bodies, follows every `*.sh` path they mention (recursively), and fails when a missing
 * tool stands where a command goes (line start, after | && || ; $( ` then do !). `command -v gh` and mentions
 * inside quotes, comments or heredoc bodies are not command positions. A line that carries
 * `# runner-tool-ok: <reason, 10+ chars>` is waived.
 *
 * Builtins-only: it runs as a pre-install step.
 * Usage: node scripts/ci/check-self-hosted-binaries.mjs [--root <dir>]
 * Exit 0 clean, 1 violation, 2 checker failure.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const MISSING_ON_RUNNER = ['gh', 'jq', 'yq', 'unzip', 'zip', 'python', 'tsx'];

const CMD_POS = new RegExp(`(?:^|[|;&(\`]|\\$\\(|\\b(?:then|do|else|elif|if|while|until)\\b|!)\\s*(?:sudo\\s+|exec\\s+|time\\s+)?(${MISSING_ON_RUNNER.join('|')})(?=\\s|$|;|\\))`);

function stripQuotedAndComment(line) {
  // Quoted text is blanked, except a $( ... ) inside double quotes, which is code.
  let out = '';
  let q = null;
  let sub = 0; // depth of $( opened inside double quotes
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q === '"' && c === '$' && line[i + 1] === '(') { out += '$('; i++; q = null; sub++; continue; }
    if (q) { if (c === q && line[i - 1] !== '\\') q = null; continue; }
    if (sub > 0 && c === ')') { sub--; out += ')'; q = '"'; continue; }
    if (c === '"' || c === "'") { q = c; out += ' '; continue; }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) break;
    out += c;
  }
  return out;
}

export function scanShell(text, label) {
  const found = [];
  let heredocEnd = null;
  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n];
    if (heredocEnd) { if (raw.trim() === heredocEnd) heredocEnd = null; continue; }
    const hd = raw.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
    if (hd) heredocEnd = hd[2];
    if (/#\s*runner-tool-ok:\s*\S.{9,}/.test(raw)) continue;
    const m = stripQuotedAndComment(raw).match(CMD_POS);
    if (m) found.push(`${label}:${n + 1}: calls \`${m[1]}\`, which the self-hosted runner does not have`);
  }
  return found;
}

function jobsOf(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (start < 0) return [];
  const jobs = [];
  let cur = null;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    const h = l.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (h) { cur = { name: h[1], lines: [], first: i + 1 }; jobs.push(cur); continue; }
    if (cur) cur.lines.push(l);
  }
  return jobs;
}

export function runBodies(jobLines, firstLine) {
  const bodies = [];
  for (let i = 0; i < jobLines.length; i++) {
    const m = jobLines[i].match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!m) continue;
    const indent = m[1].length;
    const rest = m[2].trim();
    if (/^[|>][+-]?$/.test(rest)) {
      const body = [];
      let j = i + 1;
      for (; j < jobLines.length; j++) {
        const t = jobLines[j];
        if (t.trim() !== '' && t.match(/^\s*/)[0].length <= indent) break;
        body.push(t);
      }
      bodies.push({ line: firstLine + i + 1, text: body.join('\n') });
      i = j - 1;
    } else if (rest) {
      bodies.push({ line: firstLine + i, text: rest });
    }
  }
  return bodies;
}

export function check(root) {
  const wfDir = join(root, '.github', 'workflows');
  const problems = [];
  const scannedScripts = new Set();
  const scanScript = (rel, from) => {
    if (scannedScripts.has(rel)) return;
    scannedScripts.add(rel);
    const abs = join(root, rel);
    if (!existsSync(abs)) return;
    const text = readFileSync(abs, 'utf8');
    problems.push(...scanShell(text, rel).map((p) => `${p} (called from ${from})`));
    for (const m of text.matchAll(/(?:^|[\s"'=(])((?:\.\/)?(?:scripts|\.github)\/[A-Za-z0-9_./-]+\.sh)\b/g)) scanScript(m[1].replace(/^\.\//, ''), rel);
  };
  for (const f of readdirSync(wfDir).filter((x) => /\.ya?ml$/.test(x)).sort()) {
    const text = readFileSync(join(wfDir, f), 'utf8');
    for (const job of jobsOf(text)) {
      if (!job.lines.some((l) => /^\s*runs-on:.*self-hosted/.test(l))) continue;
      for (const b of runBodies(job.lines, job.first)) {
        problems.push(...scanShell(b.text, `.github/workflows/${f} job ${job.name} (run at line ${b.line})`));
        for (const m of b.text.matchAll(/(?:^|[\s"'=(])((?:\.\/)?(?:scripts|\.github)\/[A-Za-z0-9_./-]+\.sh)\b/g)) scanScript(m[1].replace(/^\.\//, ''), `${f} job ${job.name}`);
      }
    }
  }
  return { problems, scripts: [...scannedScripts] };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const i = process.argv.indexOf('--root');
    const root = resolve(i > 0 ? process.argv[i + 1] : '.');
    const { problems, scripts } = check(root);
    console.log(`self-hosted jobs scanned; shell scripts followed: ${scripts.length}`);
    if (problems.length) {
      for (const p of problems) console.log(`FAIL ${p}`);
      console.log(`${problems.length} use(s) of a tool the self-hosted runner lacks (list: MISSING_ON_RUNNER in this file, from runner-tools-probe.yml)`);
      process.exit(1);
    }
    console.log('OK - no self-hosted job or script it calls uses a tool the runner lacks.');
  } catch (e) {
    console.error(`checker failed: ${e?.stack ?? e}`);
    process.exit(2);
  }
}
