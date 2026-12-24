/**
 * "Promoter holding" on the site means promoter plus promoter group. A stored percentage is shown
 * only when its provenance says it is that: stored by the document reader with that basis, by
 * Chittorgarh (whose column is promoter and group) or by an admin. Older document reads took one
 * promoter's own row (Integris 28.79% beside a group holding of 84.04%), so they stay blank.
 */
const SOURCES_ON_BASIS: ReadonlySet<string> = new Set(['CHITTORGARH', 'ADMIN']);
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
    const basis = (row?.dataLineage as { basis?: unknown } | null | undefined)?.basis;
    if (!row || (basis !== 'PROMOTER_AND_GROUP' && !SOURCES_ON_BASIS.has(row.source))) next[column] = null;
  }
  return next as T;
}
