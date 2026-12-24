/**
 * A valuation figure a document was refused does not stay in `ipo_valuation`, which the page prints
 * (E-refused-valuation-keeps-stored). Same method as final-refusal-clear.ts, per pricing-event row:
 *
 * - cleared when the stored figure IS the refused figure, or its record is a draft's or the refusing
 *   document's own;
 * - kept when an admin holds it, when another later document printed it, or (for another figure than
 *   the refused one) when no record says where it came from or the refusing claim names no document type.
 *
 * The receipts holding the cleared figure go with it, with their quotes, so no stored copy can write it
 * back. The column is left NULL and its plan row open, so a lower-ranked source may fill it (D94).
 */
import { getTableColumns, sql } from 'drizzle-orm';
import { ipoValuation } from '@ipodhan/shared/db/schema';
import { lockAndReadFieldHolds, lockAndReadRowHolds } from '@ipodhan/shared/services/field-hold';
import { comparable } from './final-refusal-clear.js';
import type { RereadExecutor } from './reread-answer-clear.js';
import logger from '../utils/logger.js';

const NOT_A_FIGURE = new Set(['id', 'ipoId', 'pricingEvent', 'peNotAscertainableReason', 'createdAt', 'updatedAt']);

/** Read per call: the SQL names come from the schema, which is not read at import time. */
function sqlColumnOf(column: string): string | null {
  const col = (getTableColumns(ipoValuation) as Record<string, { name: string }>)[column];
  return col && !NOT_A_FIGURE.has(column) ? col.name : null;
}

export interface RefusedFigure {
  column: string;
  /** In the unit the column stores; null when the refused number is not known. */
  value: unknown;
}

export interface RefusedValuationClearInput {
  ipoId: string;
  documentId: string | null;
  docType: string;
  refused: ReadonlyArray<RefusedFigure>;
  /** `<pricing event>.<column>` this read wrote: a value that passed is not cleared. */
  written: ReadonlySet<string>;
}

export interface RefusedValuationClearResult {
  cleared: string[];
  kept: Array<{ field: string; why: string }>;
}

interface Receipt {
  id: string;
  document_id: string;
  doc_type: string;
  value: string | null;
}

interface Provenance {
  source: string | null;
  data_lineage: { docType?: unknown; documentId?: unknown } | null;
}

/** Spec section 1, price-dependent figures: a later document in this order is not undone by an earlier one's refusal. */
const PRICE_DOCUMENT_RANK: Readonly<Record<string, number>> = { DRHP: 0, RHP: 1, PRICE_BAND_AD: 2, CORRIGENDUM: 3, ADDENDUM: 3, PROSPECTUS: 4 };

const isRefusedValue = (stored: unknown, refused: unknown): boolean =>
  refused !== null && refused !== undefined && comparable(stored) === comparable(refused);

/**
 * A website or exchange answer names no document type, so it outranks no document: a later document's figure
 * stays, and a different figure is not the one it was refused.
 */
function untypedKeepReason(a: Parameters<typeof valuationKeepReason>[0]): string | null {
  if (!isRefusedValue(a.stored, a.refused)) return 'the refusal names no document type';
  const other = (docType: unknown, documentId: unknown) =>
    typeof docType === 'string' && docType !== '' && docType !== 'DRHP' && (a.documentId === null || documentId !== a.documentId);
  const lineage = a.provenance?.data_lineage;
  const printedLater = a.supporters.some((s) => other(s.docType, s.documentId)) || other(lineage?.docType, lineage?.documentId);
  return printedLater ? 'a later document printed it' : null;
}

export function valuationKeepReason(a: {
  stored: unknown;
  refused: unknown;
  docType: string;
  documentId: string | null;
  /** Receipts whose value is the stored one. */
  supporters: ReadonlyArray<{ documentId: string; docType: string }>;
  provenance: Provenance | undefined;
}): string | null {
  if (PRICE_DOCUMENT_RANK[a.docType] === undefined) return untypedKeepReason(a);
  const later = a.supporters.some((s) => s.docType !== 'DRHP' && s.documentId !== a.documentId);
  if (a.docType === 'DRHP' && later) return 'a later document printed it';
  if (isRefusedValue(a.stored, a.refused)) {
    const refusing = PRICE_DOCUMENT_RANK[a.docType];
    const outranked = a.supporters.some((s) => s.documentId !== a.documentId && (PRICE_DOCUMENT_RANK[s.docType] ?? -1) > refusing);
    return outranked ? 'a later document printed it' : null;
  }
  if (later) return 'another document supplied it';
  if (a.supporters.length > 0) return null;
  const p = a.provenance;
  if (!p) return 'no record of where the value came from';
  if (p.source !== 'DRHP') return `written by ${p.source}`;
  const { docType, documentId } = p.data_lineage ?? {};
  return docType === 'DRHP' || (a.documentId !== null && documentId === a.documentId) ? null : 'another document supplied it';
}

export async function clearRefusedValuation(db: RereadExecutor, input: RefusedValuationClearInput): Promise<RefusedValuationClearResult> {
  const result: RefusedValuationClearResult = { cleared: [], kept: [] };
  const refused = input.refused.filter((r) => sqlColumnOf(r.column) !== null);
  if (refused.length === 0) return result;
  await db.transaction(async (tx) => {
    const hold = (await lockAndReadFieldHolds(tx, [input.ipoId], 'ipo_valuation')).get(input.ipoId);
    if (!hold) return;
    const rowHolds = await lockAndReadRowHolds(tx, input.ipoId, 'ipo_valuation');
    for (const { column, value } of refused) {
      const sqlColumn = sqlColumnOf(column)!;
      const rows = (
        await tx.execute(sql`
          SELECT pricing_event::text AS row_key, ${sql.identifier(sqlColumn)} AS v FROM ipo_valuation
           WHERE ipo_id = ${input.ipoId}::uuid AND ${sql.identifier(sqlColumn)} IS NOT NULL
           ORDER BY 1 FOR UPDATE`)
      ).rows as Array<{ row_key: string; v: unknown }>;
      for (const row of rows) {
        const id = `${row.row_key}.${column}`;
        if (input.written.has(id)) continue;
        const receipts = (
          await tx.execute(sql`
            SELECT r.id, r.document_id, d.type::text AS doc_type, r.value
              FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
             WHERE d.ipo_id = ${input.ipoId}::uuid AND r.table_name = 'ipo_valuation'
               AND r.row_key = ${row.row_key} AND r.field_name = ${column}`)
        ).rows as unknown as Receipt[];
        const same = receipts.filter((r) => r.value !== null && comparable(r.value) === comparable(row.v));
        // Per column when child rows are consolidated; else the row's own record, filed under its pricing event.
        const [provenance] = (
          await tx.execute(sql`
            SELECT source, data_lineage FROM field_sources
             WHERE ipo_id = ${input.ipoId}::uuid AND table_name = 'ipo_valuation'
               AND ((row_key = ${row.row_key} AND field_name = ${column}) OR (row_key = '' AND field_name = ${row.row_key}))
             ORDER BY (row_key <> '') DESC LIMIT 1`)
        ).rows as unknown as Provenance[];
        const adminHeld =
          hold.hidden || hold.writeBlocked || hold.protectedFields.has(column) || rowHolds.rows.get(row.row_key)?.has(column);
        const why = adminHeld
          ? 'held by an admin'
          : valuationKeepReason({
              stored: row.v,
              refused: value,
              docType: input.docType,
              documentId: input.documentId,
              supporters: same.map((r) => ({ documentId: r.document_id, docType: r.doc_type })),
              provenance,
            });
        if (why) {
          result.kept.push({ field: id, why });
          continue;
        }
        const cause = `${input.docType} was refused this figure; the stored value is cleared`;
        await tx.execute(sql`
          UPDATE ipo_valuation SET ${sql.identifier(sqlColumn)} = NULL, updated_at = now()
           WHERE ipo_id = ${input.ipoId}::uuid AND pricing_event::text = ${row.row_key}`);
        for (const r of same) await tx.execute(sql`DELETE FROM document_field_receipts WHERE id = ${r.id}::uuid`);
        await tx.execute(sql`
          WITH gone AS (
            DELETE FROM field_sources
             WHERE ipo_id = ${input.ipoId}::uuid AND table_name = 'ipo_valuation' AND row_key = ${row.row_key} AND field_name = ${column}
            RETURNING *)
          INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
          SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
        await tx.execute(sql`
          UPDATE ipo_field_plan SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
           WHERE ipo_id = ${input.ipoId}::uuid AND table_name = 'ipo_valuation' AND row_key = ${row.row_key}
             AND field_name = ${sqlColumn} AND state = 'SUPPLIED'`);
        result.cleared.push(id);
      }
    }
  });
  if (result.cleared.length > 0 || result.kept.length > 0) {
    logger.info({ ipoId: input.ipoId, documentId: input.documentId, ...result }, '[refused-valuation-clear] stored figures of refused valuation fields');
  }
  return result;
}
