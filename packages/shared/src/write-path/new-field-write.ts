import type { z } from 'zod';
import { logger } from '../logger';
import { istDayIso } from '../utils/ist-day';
import type { NewFieldContext } from './new-field-checks';
import { newField, newFieldForDoorKey } from './new-field-registry';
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

/**
 * Some columns of one row of a list field (the field-plan walk writes one column). A row that is not
 * whole cannot take the list's cross-checks, so each handed column is held to its contract only.
 * `refused` names columns; empty while the switch is off.
 */
export function gateNewRowColumns(input: Omit<NewFieldWrite, 'context'> & { key: 'financials' | 'peers' }): NewFieldWriteVerdict {
  const spec = newField(input.key)!;
  const claimed = Object.fromEntries(Object.entries(input.values).filter(([, v]) => !isBlankClaim(v)));
  const result = (spec.schema as z.ZodObject).partial().safeParse(claimed);
  const findings: NewFieldFinding[] = result.success
    ? []
    : result.error.issues.map((i) => ({ field: String(i.path[0]), code: 'CONTRACT_SHAPE', message: `${spec.key}.${i.path.join('.')}: ${i.message}` }));
  const enforced = newFieldsEnforced(input.env);
  for (const f of findings) {
    if (firstSighting(`${input.door}|${input.ipoId}|${spec.key}|${f.field}`)) {
      logger.warn({ door: input.door, source: input.source, ipoId: input.ipoId, field: spec.key, column: f.field, code: f.code, detail: f.message, refused: enforced }, '[new-field gate] value fails its check');
    }
  }
  countContractCheck(input.door, input.source, findings.map((f) => ({ field: spec.key, code: f.code })));
  return { findings, refused: enforced ? [...new Set(findings.map((f) => f.field))] : [] };
}

/** `values` without the refused keys. */
export function withoutRefused<T extends object>(values: T, refused: readonly string[]): T {
  return refused.length === 0 ? values : (Object.fromEntries(Object.entries(values).filter(([k]) => !refused.includes(k))) as T);
}
