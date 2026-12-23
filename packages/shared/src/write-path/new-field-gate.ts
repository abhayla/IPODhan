import type { WritePathIssue } from './error-codes';
import type { FieldCell } from './field-cell';
import { newFieldContext, type NewFieldContext } from './new-field-checks';
import { newField, newFieldForDoorKey } from './new-field-registry';
import { dateRuleIssues } from './new-field-rules';
import type { RegulatoryLimitRow } from './regulatory-limits';
import { checkNewFieldCell } from './source-row';
import type { SourceType } from './source-row';
import { countContractCheck } from './write-gate';

// The door for the new page fields, child tables included, which `gateWrite` (ipos columns) never
// sees. One verdict per field, so a bad field never costs a document its other fields. Shadow only:
// it counts and reports; it does not refuse, write or throw.

export interface NewFieldVerdict {
  ok: boolean;
  issues: WritePathIssue[];
  /** Kept findings, for review (D62). */
  flags: WritePathIssue[];
}

export interface NewFieldGateInput {
  door: string;
  source: SourceType;
  /** Registry key or door property name -> the source's cell (value + quote + page, or items). */
  cells: Readonly<Record<string, FieldCell>>;
  /** Page address and read time, for web/API sources (D48). */
  link?: string | null;
  readAt?: string | null;
  /** Values the caller holds beyond this set of cells (stored band, dates, board). */
  context?: NewFieldContext;
  limits?: readonly RegulatoryLimitRow[];
  /** Today's IST date. */
  today: string;
}

function checkOne(key: string, cell: FieldCell, input: NewFieldGateInput, context: NewFieldContext): NewFieldVerdict {
  const spec = newField(key) ?? newFieldForDoorKey(key);
  const flags: WritePathIssue[] = [];
  if (!spec) return { ok: false, issues: [{ code: 'UNKNOWN_FIELD', field: key, message: `${key} is not a registered new field` }], flags };
  const bad = checkNewFieldCell(spec.key, cell, input.link, input.readAt, context, flags);
  const issues = bad ? [bad] : [];
  // A value the write check already refused is one finding: the date rules would name the same fault again.
  if (cell.status === 'STATED' && bad?.code !== 'WRITE_CHECK') {
    // The write path's own field rules, for the fields they know (dates).
    for (const r of dateRuleIssues(spec, cell.value, context, input.today, input.limits)) (r.severity === 'REJECT' ? issues : flags).push({ code: 'WRITE_CHECK', field: spec.key, message: r.message });
  }
  return { ok: issues.length === 0, issues, flags };
}

export function gateNewFields(input: NewFieldGateInput): Record<string, NewFieldVerdict> {
  const stated = Object.fromEntries(Object.entries(input.cells).filter(([, c]) => c.status === 'STATED').map(([k, c]) => [k, c.value]));
  const own = Object.fromEntries(Object.entries(newFieldContext(stated)).filter(([, v]) => v !== null));
  const context: NewFieldContext = { ...input.context, ...own, sourceType: input.source };
  const out: Record<string, NewFieldVerdict> = {};
  for (const [key, cell] of Object.entries(input.cells)) {
    try {
      out[key] = checkOne(key, cell, input, context);
    } catch (error) {
      // A broken check must not cost the other fields their verdict.
      const message = error instanceof Error ? error.message : String(error);
      out[key] = { ok: false, issues: [{ code: 'WRITE_CHECK', field: key, message: `check failed to run: ${message}` }], flags: [] };
    }
  }
  countContractCheck(input.door, input.source, Object.values(out).flatMap((v) => v.issues.map((i) => ({ field: i.field ?? '-', code: i.code }))));
  return out;
}
