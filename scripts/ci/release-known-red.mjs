// D175 (owner, 26 Dec 2026): a red comparison or audit passes only when every red item is on the known list with
// a cause, a tracker row and an owner, and the release review names it. Anything that cannot be named one item at
// a time is a NO-GO. Security and rollback checks are never accepted this way; code tests follow D178 (release-d178.mjs).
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
// NEW and WORSE lines end with the value the site shows (audit-reference-diff.mjs); an older release prints none.
const SHOWN = / \[site: ("(?:[^"\\]|\\.)*")\]\s*$/;
const HAS_VALUE = /^invariant (?!duplicate_reference_page )| differ \| /;
const MOVED_TO = /^ {2}CHANGED .*: site value was .*, now (.*?)\s*$/;

/** The red items of a staging comparison run, from its guard lines. */
export function comparisonRed(lines) {
  const items = new Set();
  const counts = { new: new Set(), worse: new Set() };
  const problems = [];
  const moved = new Map();
  let explained = false;
  const valuesPrinted = lines.some((l) => l.startsWith('SITE VALUES'));
  for (const line of lines) {
    const item = ITEM.exec(line)?.[1];
    if (item) {
      items.add(item);
      counts[line.startsWith('  WORSE') ? 'worse' : 'new'].add(item);
      // An unreadable new value stays null so that no entry can match it.
      const shown = SHOWN.exec(line)?.[1];
      if (line.startsWith('  CHANGED')) moved.set(item, MOVED_TO.exec(line)?.[1] ?? null);
      else if (shown) moved.set(item, JSON.parse(shown));
      else if (valuesPrinted && HAS_VALUE.test(item) && !moved.has(item)) moved.set(item, null);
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
  return { items: [...items], problems, moved, unchecked: !valuesPrinted };
}

/** The offenders of each audit check that is worse on staging (`coverage: name`, `substance: name`). */
export function auditRed(log, worse) {
  const clean = log.replace(/\u001b\[[0-9;]*m/g, '').split('\n').map((l) => l.replace(/^\S+Z /, ''));
  const items = new Set();
  const moved = new Map();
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
    const offender = /^\s+- "(.+?)" \u2014 (.*?)\s*$/.exec(line);
    if (/AUDIT_(COVERAGE|SUBSTANCE)_EXIT=\d/.test(line)) {
      close();
      audit = 'substance';
    } else if (fail) {
      close();
      const key = `${audit}: ${fail[2].split(' \u2014 ')[0].replace(/\s*\(db=[^)]*\)/, '').trim()}`;
      if (fail[1] === 'FAIL' && worse.includes(key)) {
        seen.add(key);
        current = { key, name: key.slice(audit.length + 2), violations: Number(fail[3] ?? Infinity), named: 0, offenders: new Set() };
      }
    } else if (current && offender) {
      current.named += 1;
      // Two rows under one name would collapse into one listed item and hide the second.
      if (current.offenders.has(offender[1])) problems.push(`${current.key} names "${offender[1]}" more than once`);
      current.offenders.add(offender[1]);
      const item = `${current.name} | ${offender[1]}`;
      items.add(item);
      // The two audits can both fail one item; if they print different values no entry can match both.
      moved.set(item, moved.has(item) && moved.get(item) !== offender[2] ? null : offender[2]);
    }
  }
  close();
  for (const key of worse) if (!seen.has(key)) problems.push(`${key} could not be read item by item`);
  return { items: [...items], problems, moved };
}

const complete = (e) => [e.cause, e.row, e.owner].every((v) => typeof v === 'string' && v.trim());

/** ok only when there is something red, all of it readable, and each item listed with cause, row and owner. */
export function judge(kind, { items, problems, moved = new Map(), unchecked = false }, known) {
  const lines = [...problems];
  const accepted = [];
  for (const item of items) {
    const entry = known.find((e) => e.check === kind && e.item === item);
    if (!entry) lines.push(`NOT on the known list: ${item}`);
    else if (!complete(entry)) lines.push(`listed without a cause, a row or an owner: ${item}`);
    // A moved wrong value is not the red that was listed (D175 condition 1): the entry must name what the site shows now.
    else if (moved.has(item) && (moved.get(item) === null || String(entry.site) !== moved.get(item))) lines.push(`value moved to ${moved.get(item) ?? 'an unreadable value'}, not the listed one: ${item}`);
    else accepted.push(`known red, the release review must name it: ${item}${moved.has(item) ? `, now ${moved.get(item)}` : ''}${unchecked && !moved.has(item) && HAS_VALUE.test(item) ? ', VALUE NOT CHECKED, compare it by hand' : ''} (${entry.row}, ${entry.owner}: ${entry.cause})`);
  }
  const ok = lines.length === 0 && items.length > 0;
  return { ok, lines: ok ? accepted : lines };
}
