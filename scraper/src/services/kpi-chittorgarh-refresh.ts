/**
 * OD-240 repair selection: which stored KPI values a Chittorgarh page now contradicts.
 *
 * The decision to REPLACE is not made here. It is made by the consolidator, through the matrix entry's
 * `sameSourceRefresh` / `sameSourceRefreshSources` (the same function the field-plan walk calls). This module
 * only picks the fields worth offering to it, using the SAME matrix entry for the owner test, so the live path
 * (walk) and the repair (tool) cannot disagree about whose value Chittorgarh may replace.
 */
import { FIELD_PRIORITY_MATRIX } from '../config/field-priority-matrix.js';
import type { DetailRead } from '../scrapers/chittorgarh-detail-financials.js';

export const KPI_REFRESH_FIELDS = ['roe', 'ronw', 'debtToEquity', 'preIpoEps', 'postIpoEps'] as const;
export type KpiRefreshField = (typeof KPI_REFRESH_FIELDS)[number];

export interface KpiStoredValue {
  stored: number | null;
  /** `field_sources.source` of the stored value; null when no provenance row exists. */
  source: string | null;
}

export type KpiRefreshVerdict =
  | 'REFRESH'
  | 'SAME'
  | 'KEEP_OTHER_OWNER'
  | 'NO_STORED_VALUE'
  | 'PAGE_ABSENT'
  | 'PAGE_REFUSED';

export interface KpiRefreshDecision {
  field: KpiRefreshField;
  verdict: KpiRefreshVerdict;
  stored: number | null;
  page: number | null;
  source: string | null;
}

/** Chittorgarh prints two decimals; a difference under half a unit of the last printed digit is the same value. */
const SAME_TOLERANCE = 0.005;

/** The incoming source is CHITTORGARH, so only a stored CHITTORGARH value is the same source; the matrix says whether it may refresh. */
export function isChittorgarhRefreshable(field: KpiRefreshField, storedSource: string | null): boolean {
  const rules = FIELD_PRIORITY_MATRIX[field];
  return storedSource === 'CHITTORGARH' && !!rules?.sameSourceRefresh && (rules.sameSourceRefreshSources ?? []).includes('CHITTORGARH');
}

export function decideKpiRefresh(
  stored: Record<KpiRefreshField, KpiStoredValue>,
  pageReads: ReadonlyMap<string, DetailRead>
): KpiRefreshDecision[] {
  return KPI_REFRESH_FIELDS.map((field) => {
    const s = stored[field];
    const read = pageReads.get(field);
    const base = { field, stored: s.stored, source: s.source, page: null as number | null };
    if (!read || 'absent' in read) return { ...base, verdict: 'PAGE_ABSENT' as const };
    if ('refused' in read) return { ...base, verdict: 'PAGE_REFUSED' as const };
    const page = Number(read.value);
    if (!Number.isFinite(page)) return { ...base, verdict: 'PAGE_REFUSED' as const };
    if (s.stored === null) return { ...base, page, verdict: 'NO_STORED_VALUE' as const };
    if (Math.abs(s.stored - page) < SAME_TOLERANCE) return { ...base, page, verdict: 'SAME' as const };
    if (!isChittorgarhRefreshable(field, s.source)) return { ...base, page, verdict: 'KEEP_OTHER_OWNER' as const };
    return { ...base, page, verdict: 'REFRESH' as const };
  });
}
