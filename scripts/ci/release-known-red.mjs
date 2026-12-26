// D175 (owner, 26 Dec 2026): a red comparison or audit passes only when every red item is on the known list with
// a cause, a tracker row and an owner, and the release review names it. Anything that cannot be named one item at
// a time is a NO-GO. Nothing else can be accepted this way: code tests, security checks and rollback checks stop.
import { readFileSync } from 'node:fs';

/** The `known_red` list of the exported tracker row (one JSON document per line, as db_get saves it). */
export function readKnownRed(file) {
  if (!file) return [];
  for (const line of readFileSync(file, 'utf8').split('\n').filter((l) => l.trim())) {
    const list = JSON.parse(line.slice(line.indexOf('{'))).data?.known_red;
    if (Array.isArray(list)) return list;
  }
  throw new Error(`${file}: no known_red list in the exported row`);
}

const ITEM = /^ {2}(?:NEW|CHANGED|WORSE) +([^|]+\| (?:page \d+|[^\s:]+))/;

/** The red items of a staging comparison run, from its guard lines. */
export function comparisonRed(lines) {
  const items = new Set();
  const counts = { new: new Set(), worse: new Set() };
  const problems = [];
  let explained = false;
  for (const line of lines) {
    const item = ITEM.exec(line)?.[1];
    if (item) {
      items.add(item);
      counts[line.startsWith('  WORSE') ? 'worse' : 'new'].add(item);
    }
    if (/^(COVERAGE FAIL|GUARD ERROR|REFUSED)|^ {2}NEW-IPO /.test(line)) problems.push(`cannot be accepted item by item: ${line.trim()}`);
    for (const [kind, pattern] of [['new', /^BASELINE FAIL: (\d+) /], ['worse', /^NO-WORSE FAIL: .* fails on (\d+) item/]]) {
      const stated = pattern.exec(line)?.[1];
      if (!stated) continue;
      explained = true;
      if (Number(stated) !== counts[kind].size) problems.push(`the run states ${stated} ${kind} item(s) and ${counts[kind].size} could be read`);
    }
  }
  if (!explained) problems.push('the run failed without naming what failed');
  return { items: [...items], problems };
}

/** The offenders of each audit check that is worse on staging (`coverage: name`, `substance: name`). */
export function auditRed(log, worse) {
  const clean = log.replace(/\u001b\[[0-9;]*m/g, '').split('\n').map((l) => l.replace(/^\S+Z /, ''));
  const items = new Set();
  const problems = [];
  let audit = 'coverage';
  let current = null;
  const seen = new Set();
  const close = () => {
    if (current && current.named < current.violations) problems.push(`${current.key} names ${current.named} of ${current.violations}`);
    current = null;
  };
  for (const line of clean) {
    const fail = /\[(PASS|FAIL|WARN)\] (.+?)(?:\s+violations: (\d+))?\s*$/.exec(line);
    const offender = /^\s+- "(.+?)" \u2014 /.exec(line);
    if (/AUDIT_(COVERAGE|SUBSTANCE)_EXIT=\d/.test(line)) {
      close();
      audit = 'substance';
    } else if (fail) {
      close();
      const key = `${audit}: ${fail[2].split(' \u2014 ')[0].replace(/\s*\(db=[^)]*\)/, '').trim()}`;
      if (fail[1] === 'FAIL' && worse.includes(key)) {
        seen.add(key);
        current = { key, name: key.slice(audit.length + 2), violations: Number(fail[3] ?? Infinity), named: 0 };
      }
    } else if (current && offender) {
      current.named += 1;
      items.add(`${current.name} | ${offender[1]}`);
    }
  }
  close();
  for (const key of worse) if (!seen.has(key)) problems.push(`${key} could not be read item by item`);
  return { items: [...items], problems };
}

const complete = (e) => [e.cause, e.row, e.owner].every((v) => typeof v === 'string' && v.trim());

/** ok only when there is something red, all of it readable, and each item listed with cause, row and owner. */
export function judge(kind, { items, problems }, known) {
  const lines = [...problems];
  const accepted = [];
  for (const item of items) {
    const entry = known.find((e) => e.check === kind && e.item === item);
    if (!entry) lines.push(`NOT on the known list: ${item}`);
    else if (!complete(entry)) lines.push(`listed without a cause, a row or an owner: ${item}`);
    else accepted.push(`known red, the release review must name it: ${item} (${entry.row}, ${entry.owner}: ${entry.cause})`);
  }
  const ok = lines.length === 0 && items.length > 0;
  return { ok, lines: ok ? accepted : lines };
}
