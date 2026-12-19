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

export function isDone(r) {
  return /^done/i.test(String(r.triage ?? '')) || /^done/i.test(String(r.truth ?? ''))
    || /^done/i.test(String(r.bucket ?? '')) || /^(verified|done)/i.test(String(r.status ?? ''));
}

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
  const year = Number(istDay(now).slice(0, 4));
  return `${year}-${String(mon + 1).padStart(2, '0')}-${String(Number(m[1])).padStart(2, '0')}`;
}
