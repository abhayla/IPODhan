import { validateFieldRules } from './field-rules';
import type { FieldRuleIssue } from './field-rules';
import type { NewFieldContext } from './new-field-checks';
import { checkNewFieldValue } from './new-field-contract';
import type { NewFieldSpec } from './new-field-registry';
import type { RegulatoryLimitRow } from './regulatory-limits';

// The value rules of one new page field, shared by every door: the contract (D55), its write check
// (D53) and the write path's own date rules. Provenance (D36 quote, D48 link) is not judged here:
// a door that holds it uses `gateNewFields`.

/** Refusing a bad new-field value (D56). Off unless exactly `enforce`; the owner turns it on in production. */
export const NEW_FIELD_ENFORCE_FLAG = 'WRITE_GATE_ENFORCE_NEW_FIELDS';

export function newFieldsEnforced(env: Record<string, string | undefined> = process.env): boolean {
  return env[NEW_FIELD_ENFORCE_FLAG] === 'enforce';
}

export function dateRuleIssues(spec: NewFieldSpec, value: unknown, context: NewFieldContext, today: string, limits: readonly RegulatoryLimitRow[] = []): FieldRuleIssue[] {
  return validateFieldRules(
    { ...context, refundDate: spec.key === 'refund_date' ? (value as string) : context.refundDate },
    { segment: context.segment ?? null, limits, today },
  ).filter((x) => x.field === spec.key);
}

// Writers hand over database shapes: a Date for a date column, null inside a list item, and the
// strengths as the plain strings the column stores.
function asClaim(spec: NewFieldSpec, value: unknown): unknown {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (spec.key === 'competitive_strengths' && Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? { text: v } : v));
  return value;
}

/** True when there is no value to judge: a blank claims nothing. */
export const isBlankClaim = (value: unknown): boolean => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

const MAX_LOGGED = 1000;
const logged = new Set<string>();

/** True the first time a finding is seen, so a value that fails on every write is warned about once. */
export function firstSighting(key: string): boolean {
  if (logged.has(key) || logged.size >= MAX_LOGGED) return false;
  logged.add(key);
  return true;
}

export function newValueIssues(spec: NewFieldSpec, value: unknown, context: NewFieldContext, today: string): FieldRuleIssue[] {
  const claim = asClaim(spec, value);
  const found = checkNewFieldValue(spec, claim, context);
  // One fault, one finding: the date rules add to a refused value only the flags.
  const refused = found.some((i) => i.severity === 'REJECT');
  return [...found, ...dateRuleIssues(spec, claim, context, today).filter((i) => !refused || i.severity !== 'REJECT')];
}
