/**
 * A52b: which field_sources rows are ADMIN stamps the stuck-closed reconcile wrote on fields it never claimed.
 * Before PR 1705 (49d73b8a) the tool upserted the whole stored row as ADMIN, so every field of the row got an
 * ADMIN conf 100 provenance row (prod Stanbik, run 49236761074: 10 rows, all previous_source null).
 *
 * Removing the row is the true inverse only when the tool overwrote nothing, so a stamp is selected only if ALL hold
 * (design D-A52b-1 F1, D-A52b-2 F1): ADMIN, written by SYSTEM, no data lineage, previous_source null, written within
 * a window around the tool's own audit row, field not claimed (status, listing date), no human edit, no protection.
 * Everything else is KEPT with a reason, so the dry run names it.
 */
import { LISTED_CLAIMED_FIELDS } from './listed-claim-context.js';

export const TOOL_STAMP_WINDOW_MS = 10 * 60 * 1000;

export interface ToolStampCandidate {
  ipoId: string;
  slug: string;
  fieldName: string;
  source: string;
  updatedBy: string | null;
  /** lineage other than policyOrigin and sourceKeyIds (staging runs the policy writer, so the tool's own stamps carry those) */
  hasLineage: boolean;
  previousSource: string | null;
  previousValue: string | null;
  updatedAtMs: number;
  /** the IPO's 'IPO Listing Reconciled' audit rows written by the tool (ms since epoch) */
  toolAuditMs: readonly number[];
  /** field names with a human 'Field Updated' audit row or a manual-edit protection row, any spelling */
  humanEditedFields: readonly string[];
}

export type StampVerdict = { select: true } | { select: false; reason: string };

export function normalizeFieldName(name: string): string {
  return name.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`).replace(/^_/, '').toLowerCase();
}

const CLAIMED = new Set(LISTED_CLAIMED_FIELDS.map(normalizeFieldName));

export function decideToolStamp(c: ToolStampCandidate): StampVerdict {
  if (c.source !== 'ADMIN') return { select: false, reason: `source is ${c.source}, not ADMIN` };
  if (CLAIMED.has(normalizeFieldName(c.fieldName))) return { select: false, reason: 'claimed field (status or listing date)' };
  if (c.toolAuditMs.length === 0) return { select: false, reason: 'no stuck-closed audit row on this IPO' };
  if (c.updatedBy !== 'SYSTEM' || c.hasLineage) return { select: false, reason: 'written by an admin or a tool with lineage' };
  if (c.previousSource !== null) return { select: false, reason: `tool overwrote a ${c.previousSource} row` };
  if (!c.toolAuditMs.some((t) => Math.abs(c.updatedAtMs - t) <= TOOL_STAMP_WINDOW_MS)) {
    return { select: false, reason: 'written outside the tool run window' };
  }
  const f = normalizeFieldName(c.fieldName);
  if (c.humanEditedFields.some((h) => normalizeFieldName(h) === f)) return { select: false, reason: 'a human edit or protection exists for this field' };
  return { select: true };
}
