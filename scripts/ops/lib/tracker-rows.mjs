// Shared reader for a tracker export (collection `issues` of the owner tracker, slug a9525931-8108-4ab2-adea-d312ef00780f).
// Input is a file of JSON lines (db_list output with as_file) or one JSON array; each document is {id, data:{...}} or the bare data.
// The scripts that use it never call the tracker themselves: a session exports once, the script does the arithmetic.
import { readFileSync } from 'node:fs';

export function parseExport(text) {
  const t = text.trim();
  if (!t) return [];
  let docs;
  if (t.startsWith('[')) docs = JSON.parse(t);
  else docs = t.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  return docs.map((d) => {
    const data = d && typeof d.data === 'object' && d.data ? d.data : d;
    return { ...data, id: data.id ?? d.id };
  });
}

export function readExport(path) {
  return parseExport(readFileSync(path, 'utf8'));
}

const NO_OWNER = /^(|none|unassigned|-|tbd|n\/a)$/i;
export const hasOwner = (r) => !NO_OWNER.test(String(r.owner ?? '').trim());

// Lifecycle state of a row from the free-text fields the tracker really uses (measured on the 19 Dec 2026 export, 458 rows).
// Order: triage token, then truth, then bucket, then the first word of status. First signal that names a state wins.
// An unknown non-empty triage token is `unclassified` and is never picked (a new state word must be added here on purpose).
const TRIAGE = { DOABLE: 'doable', BLOCKED: 'blocked', DONE: 'done', FIXED: 'done', ACCEPTED: 'done', CLOSED: 'done',
  'PROOF-OWED': 'waiting', 'MERGED-AWAITING-TRAIN': 'waiting', AWAITS: 'waiting' };
const TRUTH = { DONE: 'done', VERIFIED: 'done', ACCEPTED: 'done', PROOF: 'waiting', PARKED: 'parked', DECISION: 'blocked', ABHAY: 'blocked',
  CODE: 'doable', READ: 'doable', DOING: 'doable', ARTIFACT: 'doable' };
const DONE_BUCKET = /^(done|done_other|done_proof|done_on_main|done_proof_owed|done-pending-proof|prod|merged)$/i;
const WAIT_BUCKET = /^(waiting|merged)$/i;
const STATUS_DONE = /^(done|fixed|closed|verified|proven|not-doing|duplicate)\b/i;
const STATUS_WAIT = /^(merged|live|on production|staging|waiting|root fixed)\b/i;
const STATUS_PARKED = /^(paused|parked)\b/i;

export function rowState(r) {
  const triage = String(r.triage ?? '').trim();
  if (triage) {
    const tok = triage.split(/[\s,:;.(]+/)[0].toUpperCase();
    const st = TRIAGE[tok] ?? 'unclassified';
    // A DOABLE tag goes stale once the work merges (rows A-series say "earlier DOABLE tag stale"): later signals can still veto it.
    if (st !== 'doable') return { state: st, why: `triage ${tok}` };
  }
  const truth = String(r.truth ?? '').trim().toUpperCase();
  if (TRUTH[truth] && TRUTH[truth] !== 'doable') return { state: TRUTH[truth], why: `truth ${truth}` };
  const bucket = String(r.bucket ?? '').trim();
  if (/^parked$/i.test(bucket)) return { state: 'parked', why: 'bucket parked' };
  if (/^done/i.test(bucket)) return { state: 'done', why: `bucket ${bucket}` };
  if (WAIT_BUCKET.test(bucket) || DONE_BUCKET.test(bucket)) return { state: 'waiting', why: `bucket ${bucket}` };
  const status = String(r.status ?? '').trim();
  if (STATUS_DONE.test(status)) return { state: 'done', why: 'status' };
  if (STATUS_PARKED.test(status)) return { state: 'parked', why: 'status' };
  if (STATUS_WAIT.test(status)) return { state: 'waiting', why: 'status' };
  return { state: 'doable', why: 'no state signal' };
}

export const isDone = (r) => rowState(r).state === 'done';

export const hoursSince = (iso, now) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? (now.getTime() - ms) / 3_600_000 : null;
};

// "G3" -> 3, anything else sorts last.
export const groupNumber = (r) => {
  const m = /^G(\d+)$/i.exec(String(r.rc_group ?? '').trim());
  return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
};
export const rankNumber = (r) => (Number.isFinite(Number(r.rank)) && r.rank !== '' && r.rank !== null ? Number(r.rank) : Number.POSITIVE_INFINITY);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// IST calendar day (YYYY-MM-DD) of an instant.
export const istDay = (now) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

// Forecast date of a row as YYYY-MM-DD, or null. Prefers current_forecast (ISO), then eta ("Tue 15 Dec (estimate)").
export function forecastDay(r, now) {
  const iso = /^\d{4}-\d{2}-\d{2}$/.exec(String(r.current_forecast ?? '').trim());
  if (iso) return iso[0];
  const m = /(\d{1,2})\s+([A-Za-z]{3})/.exec(String(r.eta ?? ''));
  if (!m) return null;
  const mon = MONTHS.indexOf(m[2].toLowerCase());
  if (mon < 0) return null;
  const today = istDay(now);
  let year = Number(today.slice(0, 4));
  const pick = (y) => `${y}-${String(mon + 1).padStart(2, '0')}-${String(Number(m[1])).padStart(2, '0')}`;
  // An eta has no year: a day more than ~180 days behind today is next year's (a "2 Jan" read in December).
  if ((Date.parse(today) - Date.parse(pick(year))) / 86_400_000 > 180) year += 1;
  return pick(year);
}
