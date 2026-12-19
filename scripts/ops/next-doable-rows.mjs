#!/usr/bin/env node
// Picks the next doable tracker rows by arithmetic, so no model ranks or filters the queue by hand.
// Order (PRIORITY RULE): rc_group G0..G15 ascending, then rank ascending. Skipped: done rows (triage DONE/FIXED/ACCEPTED/CLOSED,
// truth DONE/VERIFIED, status merged/closed/fixed...), waiting rows (PROOF-OWED, MERGED-AWAITING-TRAIN, merged), parked rows,
// BLOCKED rows, rows needing Abhay, rows with an unknown triage word (`unclassified`, listed, never picked),
// rows with no numeric rank or a rank_status other than APPROVED/absent (PROPOSED is not ranked), and owned rows (owner set AND working_now or updated within --owned-hours).
// A row with an owner but no activity for longer than that is listed as STALE-OWNER and stays pickable (the owner thread is gone).
// Usage: node scripts/ops/next-doable-rows.mjs <tracker-export.jsonl|json> [--top 5] [--now ISO] [--owned-hours 24] [--json]
// Export: db_list on collection `issues` of the tracker artifact with as_file true (one JSON document per line).
// Exit: 0 printed, 2 usage error. Every skipped row is counted by reason so a short list explains itself.
import { readExport, hasOwner, rowState, hoursSince, groupNumber, rankNumber } from './lib/tracker-rows.mjs';

export function classify(r, now, ownedHours) {
  const st = rowState(r);
  if (st.state === 'done') return { kind: 'done' };
  if (st.state === 'waiting' || st.state === 'parked') return { kind: 'waiting' };
  if (st.state === 'unclassified') return { kind: 'unclassified', reason: st.why };
  if (st.state === 'blocked') return { kind: 'blocked', reason: String(r.triage_note || r.next_step || 'no reason written').trim().slice(0, 200) };
  if (r.needs_abhay === true) return { kind: 'blocked', reason: `needs Abhay: ${String(r.next_step || r.triage_note || 'no step written').trim().slice(0, 200)}` };
  if (!Number.isFinite(rankNumber(r)) || (r.rank_status && !/^approved/i.test(String(r.rank_status)))) return { kind: 'unranked' };
  if (hasOwner(r)) {
    const age = hoursSince(r.updated_ts, now);
    if (r.working_now === true || (age !== null && age <= ownedHours)) return { kind: 'owned' };
    return { kind: 'doable', staleOwner: true };
  }
  return { kind: 'doable' };
}

export function pickRows(rows, { now = new Date(), top = 5, ownedHours = 24 } = {}) {
  const counts = { done: 0, waiting: 0, blocked: 0, unclassified: 0, unranked: 0, owned: 0, doable: 0 };
  const unclassified = [];
  const doable = [];
  const blocked = [];
  for (const r of rows) {
    const c = classify(r, now, ownedHours);
    counts[c.kind] += 1;
    if (c.kind === 'doable') doable.push({ ...r, staleOwner: !!c.staleOwner });
    if (c.kind === 'unclassified') unclassified.push(`${r.id} (${c.reason})`);
    if (c.kind === 'blocked') blocked.push({ id: r.id, group: r.rc_group ?? null, rank: r.rank ?? null, reason: c.reason });
  }
  const cmp = (a, b) => groupNumber(a) - groupNumber(b) || rankNumber(a) - rankNumber(b) || String(a.id).localeCompare(String(b.id));
  doable.sort(cmp);
  blocked.sort((a, b) => groupNumber(a) - groupNumber(b) || rankNumber(a) - rankNumber(b));
  return { picked: doable.slice(0, top), counts, blocked, unclassified };
}

const num = (v) => (v === Infinity ? '-' : v);
function main(argv) {
  const args = { top: 5, ownedHours: 24, now: new Date(), json: false, file: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--top') args.top = Number(argv[++i]);
    else if (a === '--owned-hours') args.ownedHours = Number(argv[++i]);
    else if (a === '--now') args.now = new Date(argv[++i]);
    else if (a === '--json') args.json = true;
    else if (!a.startsWith('--') && !args.file) args.file = a;
    else { console.error(`unknown argument: ${a}`); return 2; }
  }
  if (!args.file || !Number.isFinite(args.top) || !Number.isFinite(args.ownedHours) || Number.isNaN(args.now.getTime())) {
    console.error('usage: next-doable-rows.mjs <tracker-export> [--top N] [--now ISO] [--owned-hours H] [--json]');
    return 2;
  }
  const rows = readExport(args.file);
  const res = pickRows(rows, { now: args.now, top: args.top, ownedHours: args.ownedHours });
  if (args.json) { console.log(JSON.stringify(res, null, 2)); return 0; }
  console.log(`ROWS ${rows.length}: doable ${res.counts.doable}, owned ${res.counts.owned}, blocked ${res.counts.blocked}, waiting ${res.counts.waiting}, done ${res.counts.done}, unranked ${res.counts.unranked}, unclassified ${res.counts.unclassified}`);
  console.log(`NEXT DOABLE (top ${args.top}, group then rank):`);
  if (!res.picked.length) console.log('  none: start a triage thread (staffing loop 10)');
  for (const r of res.picked) {
    console.log(`  ${r.id}  ${r.rc_group ?? '-'}  rank ${num(rankNumber(r))}  ${r.title ?? ''}${r.staleOwner ? `  [STALE-OWNER: ${r.owner}]` : ''}`);
  }
  if (res.unclassified.length) console.log(`UNCLASSIFIED (never picked; add the word to rowState): ${res.unclassified.join(', ')}`);
  console.log('BLOCKED (reason on row):');
  if (!res.blocked.length) console.log('  none');
  for (const b of res.blocked) console.log(`  ${b.id}  ${b.group ?? '-'}  rank ${b.rank ?? '-'}  ${b.reason}`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
