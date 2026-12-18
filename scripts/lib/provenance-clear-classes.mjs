// E-fl-lm-repair: why does a provenance row have no value behind it, and is clearing it safe?
//
// repair-provenance-for-absent-values.ts deletes every field_sources row (not ADMIN) whose parent column is NULL.
// That is only right when the claim is false. A row can also be NULL because a value was erased, or because the value
// lives somewhere the claim still points at (a child table, a document receipt). This pure function gives every such row
// a cause class and a verdict, so a repair never clears a row nobody can explain. Pure: no clock, no database.

import { fieldNameToColumn } from './column-camel-case.mjs';
export const RECENT_DAYS = 3;
const DAY_MS = 86_400_000;

/** Fields a source cannot know yet at a given status (not applicable, not missing). */
const NOT_YET_BY_STATUS = {
  UPCOMING: ['isin', 'allotment_date', 'listing_date'],
  OPEN: ['isin', 'allotment_date', 'listing_date'],
};

export const CLASSES = {
  FILL_FIRST: { verdict: 'UNSAFE', why: 'a value exists elsewhere (child table, document receipt or witness): fill it, do not clear' },
  VALUE_ERASED: { verdict: 'UNSAFE', why: 'a value existed (previous_value set) and was later nulled: find who erased it' },
  STILL_WRITTEN: { verdict: 'HOLD', why: `written in the last ${RECENT_DAYS} days: the live path still creates these, clearing returns them until the root fix is proven` },
  NOT_YET_APPLICABLE: { verdict: 'SAFE', why: 'the field cannot have a value at this status yet; the claim is false' },
  NEVER_HAD_VALUE: { verdict: 'SAFE', why: 'no value in the row, its witnesses, its document receipts or its child rows, and none erased; a claim from before the NOTHING_TO_RECORD guard' },
  UNEXPLAINED: { verdict: 'UNSAFE', why: 'evidence is unreadable or contradictory: not cleared until a person explains it' },
};

const snake = (s) => fieldNameToColumn(String(s));

/** True when a stored text/JSON value says something (not null, '', 'null', '[]', '{}'). */
export function hasContent(v) {
  if (v === null || v === undefined) return false;
  const s = String(v).trim();
  return !(s === '' || s === 'null' || s === '[]' || s === '{}' || s === '""');
}

/** Witness values of a field_sources row. null = unreadable shape. */
export function witnessValues(witnesses) {
  if (witnesses === null || witnesses === undefined) return [];
  if (!Array.isArray(witnesses)) return null;
  const out = [];
  for (const w of witnesses) {
    if (w === null || typeof w !== 'object') return null;
    if (hasContent(w.value)) out.push(w.value);
  }
  return out;
}

/**
 * @param {{field:string,status:string|null,updatedAt:Date|null,previousValue:string|null,witnesses:unknown,
 *          receiptCount:number,childCount:number}} row
 * @param {Date} now
 * @returns {{cls:keyof typeof CLASSES, verdict:string, why:string}}
 */
export function classifyRow(row, now) {
  const f = snake(row.field);
  const w = witnessValues(row.witnesses);
  let cls;
  if (w === null || !(row.updatedAt instanceof Date) || Number.isNaN(row.updatedAt.getTime())) cls = 'UNEXPLAINED';
  else if (row.childCount > 0 || row.receiptCount > 0 || w.length > 0) cls = 'FILL_FIRST';
  else if (hasContent(row.previousValue)) cls = 'VALUE_ERASED';
  else if (now.getTime() - row.updatedAt.getTime() < RECENT_DAYS * DAY_MS) cls = 'STILL_WRITTEN';
  else if ((NOT_YET_BY_STATUS[row.status ?? ''] ?? []).includes(f)) cls = 'NOT_YET_APPLICABLE';
  else cls = 'NEVER_HAD_VALUE';
  return { cls, ...CLASSES[cls] };
}

/** Counts by class x key (field, source or status), sorted, for the summary lines. */
export function tally(items, keyOf) {
  const m = new Map();
  for (const it of items) {
    const k = `${it.cls} ${keyOf(it)}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
