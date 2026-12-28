// Review tiers of .claude/rules/independent-review.md, computed from a PR's file list.
// Pure and builtins-only (runs before `npm ci`). The tier 1 list below exists twice (rule text and
// here); scripts/ci/tests/require-review-lines.test.mjs fails when they drift (parity test).
// Levels: 'exempt' < '2' < '1' in strictness; rank 0 < 1 < 2 internally.

export const RANK = { exempt: 0, 2: 1, 1: 2 };
export const TIER_OF_RANK = ['exempt', '2', '1'];
const X0 = 0; const T2 = 1; const T1 = 2; // ranks

export const SPEC_FILE = 'docs/design/data-sourcing-pull-model.md';

// Gate files: named, tier 1 even when they are test files (the named test wins over the test-file exception).
export const GATE_FILES = [
  '.github/workflows/review-gate.yml',
  'scripts/ci/check-od-unique.mjs',
  'scripts/ci/checks-by-file.mjs',
  'scripts/ci/check-generated-not-committed.mjs',
  'scripts/ci/check-group-merge.mjs',
  'scripts/ci/require-review-lines.mjs',
  'scripts/ci/wait-for-pr-checks.mjs',
  'scripts/ci/tests/require-review-lines.test.mjs',
];
export const GATE_PREFIXES = ['scripts/ci/review-'];

// Path patterns of the rule's tier 1 paragraph (workflows are listed by bare name below).
export const TIER1_PATTERNS = [
  'scraper/src/**', 'scraper/scripts/**', 'packages/shared/src/**', 'web/drizzle/**',
  'web/lib/repositories/**', 'web/lib/services/**', 'web/lib/db/**', 'web/lib/auth/**', 'web/lib/admin/**',
  'web/lib/admin-accounts/**', 'web/lib/middleware/**', 'web/lib/security/**', 'web/middleware.ts',
  'web/app/api/admin/**', 'web/app/admin/**',
  'scripts/deploy/**', 'scripts/deploy-linux.sh', 'scripts/assert-*', 'scripts/backup-database.sh',
  'scripts/scraper-wake.sh', 'scripts/vps-*.sh', 'scripts/fix-*',
  'scripts/ci/require-detection-change.mjs', 'scripts/ci/check-security-boundary-wired.mjs',
  'scripts/ci/local-gate-shell-allowlist.mjs', '.claude/agents/review-*', '.claude/rules/independent-review.md', '.claude/hooks/**',
  '.claude/settings.json', 'docs/ops/*.json',
];
// Workflow names (without .yml) the rule lists as deploying or writing data.
export const TIER1_WORKFLOW_NAMES = [
  'deploy-linux', 'release-preflight', 'schema-readings', 'repair-*', 'dedupe-*', 'reconcile-*', 'fill-*',
  'link-*', 'scraper-run-now', 'rating-repair', 'review-gate',
];
// CI-only workflows that write no data: exact file names, no globs. Any other workflow is tier 1.
export const TIER2_WORKFLOWS = [
  'pr-gate.yml', 'main-gate.yml', 'ci.yml', 'test.yml', 'prod-verify.yml', 'secret-scan.yml', 'docs-gate.yml',
  'phone-360-check.yml', 'db-connection-readings.yml', 'provenance-readings.yml', 'scraper-log-readings.yml',
  'web-log-readings.yml',
];
const TIER2_PREFIXES = ['docs/reviews/detection-checks/', 'docs/reviews/failure-classes/'];
const TIER2_FILES = ['docs/design/findings.json', 'CLAUDE.md'];

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i += 1; } else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
const TIER1_RES = [
  ...TIER1_PATTERNS.map(globToRegExp),
  ...TIER1_WORKFLOW_NAMES.map((n) => globToRegExp(`.github/workflows/${n}.yml`)),
  ...TIER1_WORKFLOW_NAMES.map((n) => globToRegExp(`.github/workflows/${n}.yaml`)),
];

// Scripts that guard secrets, GMP, DB writes, deploys or merges keep the AI review (security/data class).
const SECURITY_OR_DATA_SCRIPT_RE = /secret|gmp|guard|deploy|merge|write-lock|release|(^|\/)db\/|auth|token|repair|backfill|reconcile/i;
const TEST_FILE_RE = /\.(test|spec)\.[^/]+$/;
const ROUTE_RE = /^web\/app\/api\/(?:.*\/)?route\.[cm]?[jt]sx?$/;
const MUTATING = '(?:POST|PUT|PATCH|DELETE)';
const EXPORT_FORMS = [
  new RegExp(`export\\s+(?:async\\s+)?function\\s*\\*?\\s*${MUTATING}\\b`),
  new RegExp(`export\\s+(?:const|let|var)\\s+${MUTATING}\\b`),
  new RegExp(`export\\s*\\{[^}]*\\b${MUTATING}\\b[^}]*\\}`),
];
// Export shapes the matcher cannot judge: treated as tier 1.
const UNKNOWN_EXPORT_FORMS = [/export\s*\*/, /export\s+(?:const|let|var)\s*[{[]/];

export function exportsMutating(text) {
  if (EXPORT_FORMS.some((re) => re.test(text))) return 'mutating export';
  if (UNKNOWN_EXPORT_FORMS.some((re) => re.test(text))) return 'export form the matcher cannot judge';
  return null;
}

// Removes CR, LF and other control characters and a leading '::' so a file name cannot issue a workflow command.
export function safePath(p) {
  return String(p).replace(/[\u0000-\u001f\u007f]/g, '').replace(/^:+/, '');
}

// Hunk ranges of a unified patch: [{oldStart, oldEnd, newStart, newEnd}] from the headers, context included.
export function hunkRanges(patch) {
  const out = [];
  const re = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  let m;
  while ((m = re.exec(patch)) !== null) {
    const oStart = Number(m[1]);
    const oLen = m[2] === undefined ? 1 : Number(m[2]);
    const nStart = Number(m[3]);
    const nLen = m[4] === undefined ? 1 : Number(m[4]);
    out.push({
      oldStart: oStart, oldEnd: oStart + Math.max(oLen, 1) - 1,
      newStart: nStart, newEnd: nStart + Math.max(nLen, 1) - 1,
    });
  }
  return out;
}

// Line range of sections 2-7 ('## 2.' up to the line before '## 8.'); null when a heading is missing or twice.
export function specSectionRange(text) {
  const lines = text.split('\n');
  let s2 = null; let s8 = null; let n2 = 0; let n8 = 0;
  lines.forEach((l, i) => {
    if (/^## 2\./.test(l)) { s2 = i + 1; n2 += 1; }
    if (/^## 8\./.test(l)) { s8 = i + 1; n8 += 1; }
  });
  if (n2 !== 1 || n8 !== 1 || s8 <= s2) return null;
  return { start: s2, end: s8 - 1 };
}

const overlaps = (a, b, r) => a <= r.end && b >= r.start;

async function safeRead(fn, p) {
  try { return { text: await fn(p) }; } catch (e) { return { error: e }; }
}

async function classifySpec(entry, io) {
  if (entry.status === 'added' || entry.status === 'removed') return [T1, 'spec file added or removed'];
  if (typeof entry.patch !== 'string') return [T1, 'spec patch missing (diff too large to list)'];
  if (/^\+.*SPEC CHANGE/m.test(entry.patch)) return [T1, 'adds a SPEC CHANGE line'];
  const base = await safeRead(io.readBase, SPEC_FILE);
  const head = await safeRead(io.readHead, SPEC_FILE);
  if (base.error || head.error || base.text == null || head.text == null) return [T1, 'spec copy cannot be read'];
  const bRange = specSectionRange(base.text);
  const hRange = specSectionRange(head.text);
  if (!bRange || !hRange) return [T1, 'spec section headings 2 or 8 missing or repeated'];
  for (const h of hunkRanges(entry.patch)) {
    if (overlaps(h.oldStart, h.oldEnd, bRange) || overlaps(h.newStart, h.newEnd, hRange)) {
      return [T1, 'hunk inside spec sections 2-7'];
    }
  }
  return [T2, 'spec edit outside sections 2-7'];
}

async function classifyRoute(entry, io) {
  let sawMutating = null;
  const reads = [];
  if (entry.status !== 'added') reads.push(['base', io.readBase]);
  if (entry.status !== 'removed') reads.push(['head', io.readHead]);
  for (const [side, fn] of reads) {
    const r = await safeRead(fn, entry.path);
    if (r.error || r.text == null) return [T1, `route file cannot be read at ${side}`];
    const why = exportsMutating(r.text);
    if (why) sawMutating = `${why} at ${side}`;
  }
  return sawMutating ? [T1, sawMutating] : [T2, 'read-only API route'];
}

async function classifyPath(entry, io) {
  const p = entry.path;
  if (GATE_FILES.includes(p) || GATE_PREFIXES.some((x) => p.startsWith(x))) return [T1, 'review gate file'];
  if (TEST_FILE_RE.test(p)) return [T2, 'test file'];
  if (TIER1_RES.some((re) => re.test(p))) return [T1, 'tier 1 path'];
  if (p === SPEC_FILE) return classifySpec(entry, io);
  if (ROUTE_RE.test(p)) return classifyRoute(entry, io);
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)) {
    return TIER2_WORKFLOWS.includes(p.split('/').pop()) ? [T2, 'CI-only workflow'] : [T1, 'workflow not on the CI-only list'];
  }
  if (TIER2_PREFIXES.some((x) => p.startsWith(x)) || TIER2_FILES.includes(p) || /^5W-[^/]*\.md$/.test(p)) {
    return [T2, 'tier 2 path'];
  }
  if (/^docs\/.*\.md$/.test(p) || /^[^/]+\.md$/.test(p)) return [X0, 'documentation only'];
  return [T2, 'other file'];
}

// files: [{filename, previous_filename?, status, patch?}]; io: {readBase(path), readHead(path)} async, null when absent.
export async function classifyFiles(files, io, opts = {}) {
  const reasons = [];
  const notes = [];
  let rank = 0;
  const entries = [];
  for (const f of files) {
    if (f.previous_filename) {
      entries.push({ path: f.previous_filename, status: 'removed', patch: f.patch });
      entries.push({ path: f.filename, status: 'added', patch: f.patch });
    } else entries.push({ path: f.filename, status: f.status, patch: f.patch });
  }
  for (const e of entries) {
    const [r, why] = await classifyPath(e, io);
    if (r > rank) rank = r;
    reasons.push({ path: e.path, rank: r, why });
  }
  if (typeof opts.changedFiles === 'number' && files.length < opts.changedFiles) {
    rank = T1;
    notes.push(`only ${files.length} of ${opts.changedFiles} changed files are listed; tier 1 by default`);
  }
  if (files.length === 0) rank = T1;
  // Token rule (owner 2026-12-19): test-only and script-only PRs get a script check, no Opus review.
  const scriptOnly = rank === T2 && reasons.every((r) => r.rank === X0
    || (r.rank === T2 && (TEST_FILE_RE.test(r.path)
      || (r.path.startsWith('scripts/') && !SECURITY_OR_DATA_SCRIPT_RE.test(r.path)))));
  return { tier: TIER_OF_RANK[rank], rank, scriptOnly, reasons, notes };
}
