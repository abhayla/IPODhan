import { logger } from '../logger';
import { istDayIso } from '../utils/ist-day';
import type { NewFieldContext } from './new-field-checks';
import { newFieldForDoorKey } from './new-field-registry';
import { firstSighting, isBlankClaim, newFieldsEnforced, newValueIssues, NEW_FIELD_ENFORCE_FLAG } from './new-field-rules';
import type { SourceType } from './source-row';
import { countContractCheck } from './write-gate';

export { NEW_FIELD_ENFORCE_FLAG, newFieldsEnforced };

export interface NewFieldWrite {
  door: string;
  source: string | null | undefined;
  ipoId?: string | null;
  /** Door key (the property a writer passes) -> value. Keys that are no new field are ignored. */
  values: Readonly<Record<string, unknown>>;
  /** Stored facts the write checks compare against; an absent one skips its check. */
  context?: NewFieldContext;
  env?: Record<string, string | undefined>;
}

export interface NewFieldFinding {
  /** Door key, so a writer can leave exactly this value out. */
  field: string;
  code: string;
  message: string;
}

export interface NewFieldWriteVerdict {
  findings: NewFieldFinding[];
  /** Door keys the writer must not store. Empty while the switch is off. */
  refused: string[];
}

/**
 * The check a writer of the new page fields runs before it stores them. Always logs and counts per
 * field; names fields to leave out only when the switch is on. Never throws: a failed check lets the
 * value through, as `gateWrite` does.
 */
export function gateNewFieldWrite(input: NewFieldWrite): NewFieldWriteVerdict {
  const findings: NewFieldFinding[] = [];
  const counted: { field: string; code: string }[] = [];
  const bad = new Set<string>();
  const enforced = newFieldsEnforced(input.env);
  try {
    const context: NewFieldContext = { ...input.context, sourceType: (input.source ?? null) as SourceType | null };
    let judged = 0;
    for (const [field, value] of Object.entries(input.values)) {
      const spec = newFieldForDoorKey(field);
      if (!spec || isBlankClaim(value)) continue;
      judged++;
      for (const issue of newValueIssues(spec, value, context, istDayIso())) {
        // A FLAG is counted and logged for review (D62) and never refused.
        const refuses = issue.severity === 'REJECT';
        if (refuses) bad.add(field);
        findings.push({ field, code: issue.code, message: issue.message });
        counted.push({ field: spec.key, code: issue.code });
        if (firstSighting(`${input.door}|${input.ipoId}|${spec.key}|${issue.code}`)) {
          logger.warn({ door: input.door, source: input.source, ipoId: input.ipoId, field: spec.key, code: issue.code, detail: issue.message, refused: enforced && refuses }, '[new-field gate] value fails its check');
        }
      }
    }
    if (judged > 0) countContractCheck(input.door, input.source, counted);
  } catch (error) {
    logger.warn({ door: input.door, ipoId: input.ipoId, err: error instanceof Error ? error.message : String(error) }, '[new-field gate] check failed to run; value let through');
    return { findings, refused: [] };
  }
  return { findings, refused: enforced ? [...bad] : [] };
}

export interface NewFieldRows<T> {
  /** What the writer stores. Every row while the switch is off. */
  rows: T[];
  dropped: T[];
  /** Set when the whole list must be left as stored. */
  refusedReason: string | null;
}

/**
 * The check for a list writer that can leave single rows out: a row that fails its own shape is dropped and
 * the rest stand. A failure of the list as a whole (judged over every row) still refuses all of it.
 */
export function gateNewFieldRows<T>(input: Omit<NewFieldWrite, 'values'> & { doorKey: string; rows: readonly T[] }): NewFieldRows<T> {
  const all = [...input.rows];
  const gate = gateNewFieldWrite({ ...input, values: { [input.doorKey]: all } });
  const spec = newFieldForDoorKey(input.doorKey);
  if (gate.refused.length === 0 || !spec) return { rows: all, dropped: [], refusedReason: null };
  const refuseAll: NewFieldRows<T> = { rows: [], dropped: all, refusedReason: gate.findings.map((f) => f.message).join('; ') };
  const parsed = all.map((row) => spec.schema.safeParse(row));
  const rows = all.filter((_, i) => parsed[i].success);
  if (rows.length === 0 || rows.length === all.length) return refuseAll;
  try {
    const context: NewFieldContext = { ...input.context, sourceType: (input.source ?? null) as SourceType | null };
    const whole = spec.check(all.map((row, i) => (parsed[i].success ? parsed[i].data : row)), context);
    if (whole.some((i) => i.severity === 'REJECT')) return { ...refuseAll, refusedReason: whole.map((i) => i.message).join('; ') };
  } catch {
    return refuseAll;
  }
  return { rows, dropped: all.filter((_, i) => !parsed[i].success), refusedReason: null };
}

/** `values` without the refused keys. */
export function withoutRefused<T extends object>(values: T, refused: readonly string[]): T {
  return refused.length === 0 ? values : (Object.fromEntries(Object.entries(values).filter(([k]) => !refused.includes(k))) as T);
}
