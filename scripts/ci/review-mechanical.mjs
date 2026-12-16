// Mechanical review facts (rule .claude/rules/independent-review.md R3: mechanical items never use an Opus round).
// Pure functions plus a tiny CLI so a script or a Haiku run reads them; a reviewer only cites the output.
// Builtins only.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

export const CUT_GAP_MS = 2 * 60 * 60 * 1000;

// CI reading: names every check that is not green; a bare count is never printed (signal-ownership R1).
export function ciReading(checkRuns, required = []) {
  const bad = [];
  // A conflicting PR gets no checks at all (CLAUDE.md CI traps): zero runs is a failure, not a pass.
  if (checkRuns.length === 0) bad.push('no check runs at all: rebase or merge main, then re-read');
  const seen = new Set();
  for (const c of checkRuns) {
    seen.add(c.name);
    const ok = c.status === 'completed' && ['success', 'skipped', 'neutral'].includes(c.conclusion);
    if (!ok) bad.push(`${c.name}: ${c.status === 'completed' ? c.conclusion : c.status}`);
  }
  for (const r of required) if (!seen.has(r)) bad.push(`${r}: MISSING`);
  return { ok: bad.length === 0, bad };
}

// A pinned sha is a prefix (7+ hex) of the live head sha.
export function shaMatches(pinned, head) {
  return /^[0-9a-f]{7,40}$/i.test(pinned ?? '') && String(head ?? '').toLowerCase().startsWith(pinned.toLowerCase());
}

// B39: an ISO time MUST carry Z or a +hh:mm / -hh:mm offset. Date.parse reads a zoneless time in the host's zone
// (UTC on a runner, IST on a PC), so the same text passed the 2 h gate on one and failed it on the other. A zoneless,
// date-only or non-ISO value is unmeasured, never guessed (the rule's times are IST, but the script does not assume it).
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;
export function parseZoned(v) {
  if (typeof v !== 'string' || !ISO_WITH_ZONE.test(v.trim())) return NaN;
  return Date.parse(v.trim().replace(' ', 'T'));
}

// OD-200 timing: the release review starts at least 2 h before the cut, unless the row carries a HOTFIX claim.
export function cutTiming({ started, plannedCut, branchCreated, hotfix = false }) {
  if (hotfix) return { ok: true, why: 'HOTFIX claim on the row' };
  const zoneHint = 'need an explicit zone: Z or an offset such as +05:30';
  const s = parseZoned(started);
  if (Number.isNaN(s)) return { ok: false, why: `unmeasured: started time missing or has no zone (${zoneHint})` };
  const cuts = [plannedCut, branchCreated].filter(Boolean).map(parseZoned);
  if (cuts.length === 0 || cuts.some(Number.isNaN)) return { ok: false, why: `unmeasured: planned_cut or branch time missing or has no zone (${zoneHint})` };
  const worst = Math.min(...cuts);
  return worst - s >= CUT_GAP_MS
    ? { ok: true, why: `review started ${Math.round((worst - s) / 60000)} min before the cut` }
    : { ok: false, why: `BLOCK: cut before review (${Math.round((worst - s) / 60000)} min, need 120)` };
}

// R5 waiver wording: WAIVED: <finding id> <reason> coordinator (owner) <IST time>
export function waiverOk(line) {
  return /^WAIVED:\s+\S+\s+.{5,}\s+coordinator \(owner\)\s+\d{1,2}:\d{2}\s*IST\b/.test(String(line ?? '').trim());
}

const execFileAsync = promisify(execFile);
async function gh(path) {
  const { stdout } = await execFileAsync('gh', ['api', path], { maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'pr') {
    const n = rest[0];
    if (!/^\d+$/.test(n ?? '')) throw new Error('usage: review-mechanical.mjs pr <number>');
    const repo = process.env.REPO || 'abhayla/IPODhan';
    const pr = await gh(`repos/${repo}/pulls/${n}`);
    const runs = (await gh(`repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`)).check_runs;
    const r = ciReading(runs);
    console.log(`HEAD ${pr.head.sha}`);
    console.log(r.ok ? 'CI: all checks green' : `CI: ${r.bad.join('; ')}`);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'timing') {
    const a = Object.fromEntries(rest.map((x) => x.replace(/^--/, '').split('=')));
    const r = cutTiming({ started: a.started, plannedCut: a.cut, branchCreated: a.branch, hotfix: a.hotfix === 'true' });
    console.log(`TIMING: ${r.ok ? 'ok' : 'FAIL'}: ${r.why}`);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'waiver') {
    const ok = waiverOk(rest.join(' '));
    console.log(`WAIVER: ${ok ? 'ok' : 'FAIL: wording is not "WAIVED: <id> <reason> coordinator (owner) <IST time>"'}`);
    process.exit(ok ? 0 : 1);
  } else {
    throw new Error('commands: pr <n> | timing --started=<iso+zone> --cut=<iso+zone> [--branch=<iso+zone>] [--hotfix=true] | waiver <line>');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(`::error::${String(e.message).replace(/[\r\n]/g, ' ')}`); process.exit(2); });
}
