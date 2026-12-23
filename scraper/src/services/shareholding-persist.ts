/**
 * Shareholding before and after the issue (spec row 8, part 4b): the check before `ipo_shareholding` is
 * written. The rows come from `scripts/shareholding_tables.py`; they are stored only when they pass the
 * new-field contract (two classes, each percentage column adding to 100), otherwise nothing is written.
 */
import type { ShareholdingRow } from '@ipodhan/shared/repositories/shareholding-repository';
import { checkNewFieldValue, newField } from '@ipodhan/shared/write-path';

export type { ShareholdingRow };

/** Why the rows must not be stored; empty when they may. */
export function shareholdingIssues(rows: readonly ShareholdingRow[]): string[] {
  const spec = newField('shareholding');
  if (!spec) return ['shareholding is not a registered field'];
  return checkNewFieldValue(spec, rows, { sourceType: 'RHP' })
    .filter((issue) => issue.severity === 'REJECT')
    .map((issue) => issue.message);
}
