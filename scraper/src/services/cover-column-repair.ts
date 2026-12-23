/**
 * A13 follow-up: stored cover columns that still hold an earlier document's value although a later
 * document of the same IPO read a different one (the live path, filing-persister, now replaces them).
 * Same decision as the live path (`cover-column-supersede`). Only `registrar` is applied; a list
 * candidate is reported, because its BRLM / objects rows have to move with it.
 */
import { sql } from 'drizzle-orm';
import { db, IPORepository } from '@ipodhan/shared';
import { assertNotHeld, lockAndReadFieldHolds } from '@ipodhan/shared/services/field-hold';
import { lockAndReadListOwnership } from '@ipodhan/shared/services/admin-list-hold';
import { rowKeyForName } from '@ipodhan/shared/utils/company-name-normalizer';
import { resolveRegistrarId } from '@ipodhan/shared/utils/registrar-matcher';
import { COVER_COLUMNS, pickSupersedingReceipt, type CoverColumn, type CoverReceipt } from './cover-column-supersede.js';

export const REPAIR_TOOL = 'repair-stale-draft-cover-columns';

export interface CoverRepairRow {
  ipoId: string;
  slug: string;
  column: CoverColumn;
  stored: unknown;
  dataLineage: unknown;
  receipts: CoverReceipt[];
}

const rowsOf = <T>(res: unknown): T[] => ((res as { rows?: T[] }).rows ?? (res as T[])) as T[];

export async function findCoverRepairRows(conn: Pick<typeof db, 'execute'>): Promise<CoverRepairRow[]> {
  const rows = rowsOf<Record<string, unknown>>(await conn.execute(sql`
    SELECT i.id::text AS "ipoId", i.slug, f.field_name AS "column", f.data_lineage AS "dataLineage",
           CASE f.field_name WHEN 'registrar' THEN to_jsonb(i.registrar) WHEN 'leadManagers' THEN to_jsonb(i.lead_managers)
                ELSE to_jsonb(i.objectives) END AS stored,
           (SELECT json_agg(json_build_object('value', r.value, 'document', json_build_object(
                    'docType', d.type::text, 'documentId', d.id::text, 'filingDate', d.filing_date::text)))
              FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
             WHERE d.ipo_id = i.id AND d.is_active IS NOT FALSE AND r.table_name = 'ipos' AND r.row_key = ''
               AND r.field_name = f.field_name AND r.source_text = 'TEXT' AND r.value IS NOT NULL) AS receipts
      FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
     WHERE f.table_name = 'ipos' AND f.row_key = '' AND f.source = 'DRHP'
       AND f.field_name IN (${sql.join(COVER_COLUMNS.map((c) => sql`${c}`), sql`, `)})
     ORDER BY i.open_date DESC NULLS LAST, i.slug`));
  return rows.map((r) => ({ ...(r as unknown as CoverRepairRow), receipts: (r.receipts as CoverReceipt[] | null) ?? [] }));
}

export function planCoverRepair(row: CoverRepairRow) {
  return pickSupersedingReceipt({
    column: row.column,
    stored: row.stored,
    provenance: { source: 'DRHP', dataLineage: row.dataLineage },
    receipts: row.receipts,
  });
}

export type CoverApplyOutcome = 'WRITTEN' | 'HELD' | 'CHANGED';

/** One row, one transaction, under the field-hold lock; refuses if the value or its source moved. */
export async function applyRegistrarRepair(
  database: typeof db,
  redis: ConstructorParameters<typeof IPORepository>[1],
  row: CoverRepairRow,
  next: NonNullable<ReturnType<typeof planCoverRepair>>
): Promise<CoverApplyOutcome> {
  return database.transaction(async (tx) => {
    const hold = (await lockAndReadFieldHolds(tx, [row.ipoId], 'ipos')).get(row.ipoId);
    if (!hold || hold.hidden || hold.writeBlocked || hold.protectedFields.has('registrar')) return 'HELD';
    const now = rowsOf<{ stored: string | null; source: string | null }>(await tx.execute(sql`
      SELECT i.registrar AS stored, f.source::text AS source FROM ipos i
        JOIN field_sources f ON f.ipo_id = i.id AND f.table_name = 'ipos' AND f.field_name = 'registrar' AND f.row_key = ''
       WHERE i.id = ${row.ipoId}::uuid FOR UPDATE`))[0];
    if (!now || now.stored !== row.stored || now.source !== 'DRHP') return 'CHANGED';
    // §9.2 item 8, OD-107: an admin-owned intermediary list is not edited, and the column must not part from it.
    if ((await lockAndReadListOwnership(tx, row.ipoId, 'ipo_intermediaries')).owned) return 'HELD';
    const value = String(next.value);
    const registrars = rowsOf<{ id: string; name: string; shortName: string | null }>(
      await tx.execute(sql`SELECT id::text AS id, name, short_name AS "shortName" FROM registrars`)
    );
    const registrarId = resolveRegistrarId(value, registrars);
    const before = rowsOf<{ registrarId: string | null }>(
      await tx.execute(sql`SELECT registrar_id::text AS "registrarId" FROM ipos WHERE id = ${row.ipoId}::uuid`)
    )[0]?.registrarId;
    const sameFirm = registrarId !== null && registrarId === before;
    // An unknown new name clears the link: the page must not keep sending readers to the old registrar.
    assertNotHeld(
      await new IPORepository(tx, redis).updateReportingHolds(row.ipoId, { registrar: value, registrarId }),
      row.ipoId
    );
    const lineage = JSON.stringify({ tool: REPAIR_TOOL, docType: next.document.docType, documentId: next.document.documentId });
    await tx.execute(sql`
      UPDATE field_sources SET previous_value = ${now.stored}, previous_source = 'DRHP', data_lineage = ${lineage}::jsonb,
             updated_by = ${REPAIR_TOOL}, updated_at = now()
       WHERE ipo_id = ${row.ipoId}::uuid AND table_name = 'ipos' AND row_key = '' AND field_name = 'registrar'`);
    // The old firm's registration and contact lines do not carry over to a different firm.
    const clear = sameFirm ? sql`` : sql`, sebi_reg_no = NULL, contact_person = NULL, phone = NULL, email = NULL, grievance_email = NULL`;
    await tx.execute(sql`
      UPDATE ipo_intermediaries SET name = ${value}, normalized_name = ${rowKeyForName(value)}, updated_at = now()${clear}
       WHERE ipo_id = ${row.ipoId}::uuid AND role = 'REGISTRAR' AND name = ${now.stored}`);
    return 'WRITTEN';
  });
}
