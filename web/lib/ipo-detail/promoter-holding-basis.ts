/**
 * "Promoter holding" means promoter plus promoter group. A stored percentage is blanked only when its own comparison
 * failed (OD-308); an unchecked one stays, so a release never blanks every page at once.
 */
import { isHoldingRefuted } from '@ipodhan/shared/utils/promoter-holding-check';

const COLUMNS = ['promoterHoldingPreIssue', 'promoterHoldingPostIssue'] as const;

export interface HoldingProvenance {
  fieldName: string;
  source: string;
  dataLineage?: unknown;
}

export function withPromoterHoldingBasis<T extends object>(
  financialData: T | null,
  provenance: readonly HoldingProvenance[]
): T | null {
  if (!financialData) return financialData;
  const next: Record<string, unknown> = { ...(financialData as Record<string, unknown>) };
  for (const column of COLUMNS) {
    const row = provenance.find((p) => p.fieldName === column);
    if (row && row.source !== 'ADMIN' && isHoldingRefuted(row.dataLineage, next[column])) next[column] = null;
  }
  return next as T;
}
