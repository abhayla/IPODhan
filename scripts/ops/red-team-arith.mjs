#!/usr/bin/env node
// The arithmetic half of the morning red-team (.claude/agents/review-red-team-agent.md), so the Opus run only judges.
// Reads exports, filters and counts; never decides what a finding means. Output is protocol lines `ok:` / `FAIL:` per check.
// Usage: node scripts/ops/red-team-arith.mjs --tracker <issues-export> [--reviews <reviews-export>] [--guard-log <log>]
//          [--agents-dir .claude/agents] [--now ISO] [--hours 24] [--json]
// Checks (red-team item numbers): window, 2 done-with-production-count, 4 stale working_now / past ETA / no owner,
// 1 guard COUNT lines (WORSE vs NEW ENTITY), 5b model rule over reviews and agent briefs.
// Without an input a check prints `unmeasured: <input missing>`, never ok.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { readExport, hasOwner, isDone, hoursSince, forecastDay, istDay } from './lib/tracker-rows.mjs';

export function windowRows(rows, now, hours) {
  return rows.filter((r) => { const h = hoursSince(r.updated_ts, now); return h !== null && h >= 0 && h <= hours; }).map((r) => r.id);
}

// First integer in the row's `prod` text ("6 blank now, 323 before" -> 6). null when the text has none.
export function prodCount(r) {
  // Row ids ("A6", "E1683"), "release 2", "PR 1780" and "OD-187" are names, not counts: drop them first.
  const text = String(r.prod ?? '').replace(/\b[A-Z]{1,3}-?\d+[a-z]?\b/g, ' ').replace(/\b(release|PR|OD|row|step|train|C)\s*#?-?\d+/gi, ' ');
  const m = /\d[\d,]*/.exec(text);
  return m ? Number(m[0].replace(/,/g, '')) : null;
}

export function falselyDone(rows) {
  const out = [];
  const unparsed = [];
  for (const r of rows.filter(isDone)) {
    const n = prodCount(r);
    if (n === null) unparsed.push(r.id);
    else if (n > 0) out.push(`${r.id} (prod: ${String(r.prod).slice(0, 60)})`);
  }
  return { out, unparsed };
}

export function staleRows(rows, now, hours) {
  const open = rows.filter((r) => !isDone(r));
  const today = istDay(now);
  return {
    staleWorking: open.filter((r) => r.working_now === true && (hoursSince(r.updated_ts, now) ?? Infinity) > hours).map((r) => r.id),
    pastEta: open.filter((r) => { const d = forecastDay(r, now); return d !== null && d < today; }).map((r) => `${r.id} (${forecastDay(r, now)})`),
    noOwner: open.filter((r) => !hasOwner(r)).map((r) => r.id),
  };
}

const list = (s) => (!s || /^(none|-)$/i.test(s.trim()) ? [] : s.split(',').map((x) => x.trim()).filter(Boolean));
// Parses `COUNT <field> <kind>: <before> -> <after> | WORSE (in both runs): <slugs> | NEW-ENTITY (not in baseline): <slugs>`.
export function parseGuardLog(text) {
  const out = [];
  const re = /COUNT (\S+) (\S+): (\S+) -> (\S+) \| WORSE \(in both runs\): (.*?) \| NEW-ENTITY \(not in baseline\): (.*)$/;
  for (const line of text.split('\n')) {
    const m = re.exec(line.replace(/\r$/, ''));
    if (m) out.push({ field: m[1], kind: m[2], before: m[3], after: m[4], worse: list(m[5]), newEntities: list(m[6]) });
  }
  return out;
}

// Models are written in many spellings (opus, claude-opus-5-5, "Opus 5.5"): compare the family when both name one.
const family = (m) => (/(opus|sonnet|haiku|fable)/i.exec(m) || [])[1]?.toLowerCase() ?? null;
const sameModel = (a, b) => { const fa = family(a); const fb = family(b); return fa && fb ? fa === fb : a === b; };

export function modelRule(reviews, briefs) {
  const noModel = [];
  const sameModelIds = [];
  const fable = [];
  for (const r of reviews.filter((x) => x.seed !== true)) {
    const model = String(r.model ?? '').trim();
    if (!model) noModel.push(r.id);
    else if (sameModel(model, String(r.author_model ?? '').trim())) sameModelIds.push(r.id);
    if (/fable/i.test(model)) fable.push(r.id);
  }
  return { noModel, sameModel: sameModelIds, fable, fableBriefs: briefs.filter((b) => /^model:\s*.*fable/im.test(b.text)).map((b) => b.name) };
}

const line = (ok, label, detail) => (ok ? `ok: ${label}${detail ? ` ${detail}` : ''}` : `FAIL: ${label} ${detail}`);

export function run({ tracker, reviews, guardLog, agentsDir, now, hours }) {
  const lines = [];
  const data = {};
  if (tracker) {
    const rows = readExport(tracker);
    data.window = windowRows(rows, now, hours);
    lines.push(`ok: window ${data.window.length} of ${rows.length} rows updated in the last ${hours} h: ${data.window.join(', ') || 'none'}`);
    const fd = falselyDone(rows);
    data.falselyDone = fd;
    lines.push(line(!fd.out.length, '2 done rows with production count above 0:', fd.out.join('; ') || 'none'));
    if (fd.unparsed.length) lines.push(`unmeasured: 2 done rows whose prod text has no number (judge): ${fd.unparsed.join(', ')}`);
    const st = staleRows(rows, now, hours);
    data.stale = st;
    lines.push(line(!st.staleWorking.length, `4 working_now with updated_ts older than ${hours} h:`, st.staleWorking.join(', ') || 'none'));
    lines.push(line(!st.pastEta.length, '4 ETA already past:', st.pastEta.join(', ') || 'none'));
    lines.push(line(!st.noOwner.length, '4 open rows with no owner:', st.noOwner.join(', ') || 'none'));
  } else lines.push('unmeasured: 2 and 4 (no --tracker export)');
  if (guardLog) {
    const c = parseGuardLog(readFileSync(guardLog, 'utf8'));
    data.guard = c;
    const worse = c.filter((x) => x.worse.length);
    lines.push(line(!worse.length, `1 guard COUNT lines read ${c.length}; WORSE:`, worse.map((x) => `${x.field} ${x.kind} ${x.before}->${x.after}: ${x.worse.join(', ')}`).join('; ') || 'none'));
    const ne = c.filter((x) => x.newEntities.length);
    lines.push(`ok: 1 NEW ENTITY (population grew, not WORSE): ${ne.map((x) => `${x.field} ${x.kind}: ${x.newEntities.join(', ')}`).join('; ') || 'none'}`);
    if (!c.length) lines.push('unmeasured: 1 no COUNT line in the guard log (format change or wrong file)');
  } else lines.push('unmeasured: 1 (no --guard-log)');
  const briefs = agentsDir && existsSync(agentsDir)
    ? readdirSync(agentsDir).filter((f) => f.endsWith('.md')).map((f) => ({ name: f, text: readFileSync(join(agentsDir, f), 'utf8').split(/^---\s*$/m)[1] ?? '' }))
    : [];
  if (reviews || briefs.length) {
    const m = modelRule(reviews ? readExport(reviews) : [], briefs);
    data.modelRule = m;
    lines.push(line(!m.sameModel.length && !m.noModel.length, '5b reviews with model equal to author_model or empty model:', [...m.sameModel, ...m.noModel].join(', ') || 'none'));
    lines.push(line(!m.fableBriefs.length, '5b briefs naming Fable:', m.fableBriefs.join(', ') || 'none'));
    lines.push(`ok: 5b Fable review records (judge: need Abhay's words cited): ${m.fable.join(', ') || 'none'}`);
    if (!reviews) lines.push('unmeasured: 5b review records (no --reviews export)');
  } else lines.push('unmeasured: 5b (no --reviews and no agents dir)');
  return { lines, data };
}

function main(argv) {
  const o = { hours: 24, now: new Date(), agentsDir: '.claude/agents', json: false };
  const keys = { '--tracker': 'tracker', '--reviews': 'reviews', '--guard-log': 'guardLog', '--agents-dir': 'agentsDir' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (keys[a]) o[keys[a]] = argv[++i];
    else if (a === '--hours') o.hours = Number(argv[++i]);
    else if (a === '--now') o.now = new Date(argv[++i]);
    else if (a === '--json') o.json = true;
    else { console.error(`unknown argument: ${a}`); return 2; }
  }
  if (!Number.isFinite(o.hours) || Number.isNaN(o.now.getTime()) || !(o.tracker || o.reviews || o.guardLog)) {
    console.error('usage: red-team-arith.mjs --tracker <export> [--reviews <export>] [--guard-log <file>] [--agents-dir D] [--now ISO] [--hours H] [--json]');
    return 2;
  }
  const res = run(o);
  console.log(o.json ? JSON.stringify(res, null, 2) : res.lines.join('\n'));
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
