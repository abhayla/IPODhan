// Replay of an exchange answer (row E-replay-exchange-answers): loaded with `node --import` into ONE scraper run on
// the TEST site. Only the BSE addresses named in the planted case are changed; every other request goes to the real
// site untouched. The real answer is fetched first and only the case's own fields are changed, so no other IPO's
// values reach the database: a note case takes the exchange's name and note fields from the saved answer word for word.
import { readFileSync, appendFileSync } from 'node:fs';

const BSE = 'https://api.bseindia.com/BseIndiaAPI/api/';
export const NOTE_FIELDS = ['ScripName', 'Notes', 'Remarks', 'Public_Notices'];

/** 'detail' | 'board' | 'demand' when this address is named by the case, else null. */
export function namedAddress(href, plan) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!url.href.startsWith(BSE)) return null;
  const path = url.pathname.slice(new URL(BSE).pathname.length);
  if (plan.kind === 'board') return path === 'IPO_HomePageDetail/w' ? 'board' : null;
  if (url.searchParams.get('IPO_NO') !== String(plan.ipoNo)) return null;
  if (plan.kind === 'detail') return path === 'GetMkt_ISSUE_BBS_IPO/w' ? 'detail' : null;
  return plan.kind === 'demand' && /^Pubissues_GetBkbldg\w*\/w$/.test(path) ? 'demand' : null;
}

const arraysOf = (json) => (Array.isArray(json) ? [json] : Object.values(json ?? {}).filter(Array.isArray));
const toNumber = (v) => Number(String(v ?? '').replace(/[,\s]/g, ''));
const hasValue = (v) => String(v ?? '').trim() !== '' && Number.isFinite(toNumber(v));

const addDays = (stamp, days) => {
  const day = new Date(`${String(stamp).slice(0, 10)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return `${day.toISOString().slice(0, 10)}${String(stamp).slice(10)}`;
};

/** Changes `json` in place; returns how many records were changed (0 = the real answer is passed on as it is). */
export function editAnswer(json, plan) {
  let changed = 0;
  for (const rows of arraysOf(json)) {
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (plan.kind === 'demand') {
        if (!hasValue(row.col4) || !hasValue(row.col5)) continue;
        row.col4 = String(Math.floor(toNumber(row.col4) * plan.factor));
        row.col5 = (toNumber(row.col5) * plan.factor).toFixed(2);
        changed++;
      } else if (String(row.IPO_NO) === String(plan.ipoNo)) {
        if (plan.kind === 'detail') {
          if (!('Notes' in row)) continue;
          Object.assign(row, plan.fields);
        } else if (plan.remove) rows.splice(i, 1);
        else if (row.End_Dt) row.End_Dt = addDays(row.End_Dt, plan.endDays);
        else continue;
        changed++;
      }
    }
  }
  return changed;
}

export function install(env = process.env, now = Date.now) {
  if (env.DEPLOY_SLOT !== 'staging' || !env.REPLAY_PLAN) return false;
  const plan = JSON.parse(readFileSync(env.REPLAY_PLAN, 'utf8'));
  const realFetch = globalThis.fetch;
  const note = (line) => {
    console.error(`TEST REPLAY: ${line}`);
    if (env.REPLAY_RESULT) appendFileSync(env.REPLAY_RESULT, `${line}\n`);
  };
  globalThis.fetch = async function replayFetch(input, init) {
    const href = String(input?.url ?? input);
    const res = await realFetch.call(this, input, init);
    if (now() >= plan.until * 1000 || !namedAddress(href, plan) || !res.ok) return res;
    const json = await res.clone().json().catch(() => null);
    const changed = json ? editAnswer(json, plan) : 0;
    note(`${plan.case} ${changed ? `applied to ${changed} record(s)` : 'NOT applied (no matching record)'} at ${href}`);
    return changed ? new Response(JSON.stringify(json), { status: res.status, headers: { 'content-type': 'application/json' } }) : res;
  };
  return true;
}

install();
