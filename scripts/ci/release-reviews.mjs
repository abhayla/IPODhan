// The tracker's review records, as the release brief reads them. A script cannot read the tracker, so the thread
// that runs the release exports the "reviews" collection (db_query with as_file, every page) and passes the files
// with --reviews. A "Review: PASS" line in a PR body is a claim; only a record here counts.
import { readFileSync } from 'node:fs';

export const MAX_EXPORT_AGE_H = 24;

/** One JSON document per line, as db_query saves them ({id, data, updatedAt}). A line that is not one is refused. */
export function readReviews(files) {
  const records = [];
  for (const file of files) {
    for (const line of readFileSync(file, 'utf8').split('\n').filter((l) => l.trim())) {
      const doc = JSON.parse(line);
      if (!doc?.id || !doc.data) throw new Error(`${file}: a line is not a review record (no id or data)`);
      records.push({ ...doc.data, id: doc.id, updatedAt: doc.updatedAt ?? '' });
    }
  }
  return records;
}

export const newestRecord = (records) => records.reduce((a, r) => (r.updatedAt > a ? r.updatedAt : a), '');

/** Why the export cannot be judged from, or null. */
export function exportProblem(records, now = Date.now()) {
  if (!records.length) return 'no review records were given (--reviews): nothing can be proven reviewed';
  const age = (now - Date.parse(newestRecord(records))) / 3_600_000;
  return age <= MAX_EXPORT_AGE_H ? null : `the newest review record is ${Number.isNaN(age) ? 'undated' : `${age.toFixed(0)} h old`}: export the records again`;
}

/** A warning when the export was taken before the candidate existed, so later records cannot be in it. */
export function staleExportWarning(newest, candidateTime) {
  const at = Date.parse(newest);
  if (Number.isNaN(at)) return 'the review export is undated: export the records again';
  return at < Date.parse(candidateTime) ? `the newest review record (${newest}) is older than the candidate: export the records again, or reviews made since will be missing` : null;
}

const sameSha = (a, b) => a.length >= 9 && (b.startsWith(a) || a.startsWith(b));
// A record's own day and round, never updatedAt: records are edited after the fact. On a tie the refusal counts.
const order = (r) => [r.id.slice(0, 8), String(Number(/-(\d+)$/.exec(r.id)?.[1] ?? 0)).padStart(3, '0'), /^(PASS|GO)\b/.test(String(r.verdict)) ? 0 : 1].join('|');
export const latest = (list) => [...list].sort((a, b) => order(a).localeCompare(order(b))).at(-1);
export const latestFor = (records, number) => latest(records.filter((r) => /^R($|\W)/.test(r.stage ?? '') && typeof r.sha === 'string' && numbersIn(r.pr).includes(number)));
export const numbersIn = (pr) => (String(pr ?? '').match(/\b\d{3,6}\b/g) ?? []).map(Number);
export const groupMembers = (body) => numbersIn(/^\s*Group members:(.*)$/im.exec(body ?? '')?.[1]);

/**
 * The review of one PR's final head: {ok, why}. It is covered by a code review record (stage R) on that head, or
 * by a group's record on a commit that contains the head, where the record or the group PR's "Group members:"
 * line names this PR. The newest such record decides.
 */
export function reviewOf(pull, records, pulls, contains) {
  const head = pull.head.sha;
  const code = records.filter((r) => /^R($|\W)/.test(r.stage ?? '') && typeof r.sha === 'string');
  const covers = (r) => {
    if (sameSha(r.sha, head)) return true;
    const group = pulls.filter((p) => p.number !== pull.number && sameSha(r.sha, p.head.sha));
    const named = numbersIn(r.pr).includes(pull.number) || group.some((p) => groupMembers(p.body).includes(pull.number));
    return named && contains(head, r.sha);
  };
  const best = latest(code.filter(covers));
  if (best) {
    const ok = String(best.verdict).startsWith('PASS');
    return { ok, refused: !ok, why: `${best.verdict} ${best.id} at ${best.sha.slice(0, 12)}` };
  }
  const other = latest(code.filter((r) => numbersIn(r.pr).includes(pull.number)));
  return { ok: false, why: `no review record at head ${head.slice(0, 12)}${other ? ` (latest for this PR: ${other.verdict} ${other.id} at ${String(other.sha).slice(0, 12)})` : ''}` };
}
