/**
 * Row E-exchange-size-repair: the stored `ipos.issue_size` values an exchange wrote are shares offered x floor price,
 * not the issue size (OD-263 (2); the live path stopped storing them in PR 2048). Each is replaced by the figure the
 * filed documents print, or left blank when no trusted figure exists. Never an IPO list: the class is every
 * NSE/BSE-sourced size of a non-rights offer.
 */
import { sql } from 'drizzle-orm';
import { db, IPORepository } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { assertNotHeld, lockAndReadFieldHolds } from '@ipodhan/shared/services/field-hold';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { splitInBand } from './fresh-ofs-issue-size-guard.js';

/** Documents that print the total issue size. A DRHP's figure is a proposal, so it is not one. */
export const SIZE_DOCUMENT_TYPES = ['RHP', 'PRICE_BAND_AD', 'PROSPECTUS', 'CORRIGENDUM', 'ADDENDUM'] as const;

/** Two readings of one total agree within the rounding a document prints in. */
const SAME = 0.01;

export interface SizeReceipt {
  docType: string;
  value: string;
  /** OD-97: TEXT | OCR | MIXED; null = unknown, treated like OCR. */
  sourceText: string | null;
  documentId: string;
}

export interface ExchangeSizeRow {
  stored: string | null;
  offeringType: string | null;
  held: boolean;
  /** Newest document first. */
  receipts: readonly SizeReceipt[];
  fresh: string | null;
  ofs: string | null;
  /** Website (Chittorgarh) totals: a check only, never written. */
  websiteReadings: readonly number[];
  /** Sizes stored on other shown rows of the same offer (same CIN, type and open date). */
  sameOfferSizes?: readonly number[];
}

export type ExchangeSizeDecision =
  | { action: 'KEEP'; reason: 'RIGHTS' | 'HELD_BY_ADMIN' | 'CONFIRMED_BY_CHECK' | 'UNCHECKED_NEEDS_REVIEW' }
  | { action: 'BLANK'; reason: 'NO_DOCUMENT_VALUE' | 'SAME_OFFER_ROW_LARGER' | 'DOCUMENTS_DISAGREE' | 'BELOW_EXCHANGE_FIGURE' | 'SPLIT_DISAGREES' | 'OCR_UNCONFIRMED' }
  | { action: 'WRITE'; value: string; documentId: string; docType: string };

const close = (a: number, b: number) => Math.abs(a - b) <= SAME * b;

export function decideExchangeIssueSize(row: ExchangeSizeRow): ExchangeSizeDecision {
  if (row.offeringType === 'RIGHTS') return { action: 'KEEP', reason: 'RIGHTS' };
  if (row.held) return { action: 'KEEP', reason: 'HELD_BY_ADMIN' };
  const docs = row.receipts.filter((r) => (SIZE_DOCUMENT_TYPES as readonly string[]).includes(r.docType) && Number(r.value) > 0);
  if (docs.length === 0) {
    // Not every exchange-filed size is the computed one: a stored figure every website reading agrees with is the
    // issue total (shares x floor falls short of it), so blanking it would only hide a right value.
    const stored = Number(row.stored ?? 0);
    if (stored > 0 && row.websiteReadings.length === 0) {
      // Shares x price only falls short, so a larger size on a second row of the same offer disproves this one.
      if (row.sameOfferSizes?.some((s) => stored < s * (1 - SAME))) return { action: 'BLANK', reason: 'SAME_OFFER_ROW_LARGER' };
      // Nothing to check against (no page link, or the report has no row): listed for a person, never blanked blind.
      return { action: 'KEEP', reason: 'UNCHECKED_NEEDS_REVIEW' };
    }
    const confirmed = stored > 0 && row.websiteReadings.every((w) => close(stored, w));
    return confirmed ? { action: 'KEEP', reason: 'CONFIRMED_BY_CHECK' } : { action: 'BLANK', reason: 'NO_DOCUMENT_VALUE' };
  }
  const best = docs.find((r) => r.sourceText === 'TEXT') ?? docs[0];
  const value = Number(best.value);
  if (docs.some((r) => !close(Number(r.value), value))) return { action: 'BLANK', reason: 'DOCUMENTS_DISAGREE' };
  // Shares offered x floor price can only be too small (anchor left out, lower band), never too large.
  if (value < Number(row.stored ?? 0) * (1 - SAME)) return { action: 'BLANK', reason: 'BELOW_EXCHANGE_FIGURE' };
  const hasSplit = row.fresh !== null && row.ofs !== null;
  const splitFits = hasSplit && splitInBand(row.fresh, row.ofs, value);
  if (hasSplit && !splitFits) return { action: 'BLANK', reason: 'SPLIT_DISAGREES' };
  if (best.sourceText !== 'TEXT' && !splitFits && !row.websiteReadings.some((w) => close(w, value))) {
    return { action: 'BLANK', reason: 'OCR_UNCONFIRMED' };
  }
  return { action: 'WRITE', value: best.value, documentId: best.documentId, docType: best.docType };
}

export const REPAIR_TOOL = 'repair-exchange-issue-size';

export interface PlannedRow extends ExchangeSizeRow {
  ipoId: string;
  slug: string;
  status: string;
  source: string;
  /** For the website total check. */
  verifierUrl?: string | null;
  openYear?: number | null;
}

type Executor = { execute(q: ReturnType<typeof sql>): Promise<unknown> };
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);

/** Every stored size whose provenance is an exchange, with what the decision needs. Read-only. */
export async function findExchangeSizeRows(conn: Executor): Promise<PlannedRow[]> {
  const rows = rowsOf<Record<string, unknown>>(await conn.execute(sql`
    SELECT i.id::text AS "ipoId", i.slug, i.status::text AS status, i.offering_type::text AS "offeringType", i.issue_size::text AS stored,
           i.verifier_url AS "verifierUrl", EXTRACT(YEAR FROM i.open_date)::int AS "openYear", f.source::text AS source, f.witnesses, d.fresh_issue::text AS fresh, d.ofs_issue::text AS ofs, ${scraperWriteBlockSqlColumns()},
           EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos'
                    AND p.field_name = 'issueSize' AND p.is_protected) AS protected,
           (SELECT json_agg(json_build_object('docType', doc.type::text, 'value', r.value, 'sourceText', r.source_text, 'documentId', doc.id)
                            ORDER BY doc.uploaded_at DESC)
              FROM document_field_receipts r JOIN documents doc ON doc.id = r.document_id
             WHERE doc.ipo_id = i.id AND doc.is_active AND r.table_name = 'ipos' AND r.row_key = '' AND r.field_name = 'issueSize' AND r.value IS NOT NULL) AS receipts,
           (SELECT json_agg(o.issue_size::text) FROM ipos o
             WHERE o.id <> i.id AND o.cin = i.cin AND o.offering_type = i.offering_type AND o.open_date = i.open_date
               AND o.hidden_at IS NULL AND o.issue_size > 0) AS "sameOfferSizes"
      FROM field_sources f JOIN ipos i ON i.id = f.ipo_id LEFT JOIN ipo_details d ON d.ipo_id = i.id
     WHERE f.table_name = 'ipos' AND f.field_name = 'issueSize' AND f.row_key = '' AND f.source IN ('NSE', 'BSE')
     ORDER BY i.open_date DESC NULLS LAST, i.slug`));
  return rows.map((r) => ({
    ipoId: String(r.ipoId),
    slug: String(r.slug),
    status: String(r.status),
    offeringType: (r.offeringType as string | null) ?? null,
    stored: (r.stored as string | null) ?? null,
    source: String(r.source),
    verifierUrl: (r.verifierUrl as string | null) ?? null,
    openYear: (r.openYear as number | null) ?? null,
    fresh: (r.fresh as string | null) ?? null,
    ofs: (r.ofs as string | null) ?? null,
    held: r.protected === true || scraperWriteBlockedRaw(r as never).blocked,
    receipts: (r.receipts as SizeReceipt[] | null) ?? [],
    websiteReadings: websiteReadingsOf(r.witnesses),
    sameOfferSizes: ((r.sameOfferSizes as string[] | null) ?? []).map(Number),
  }));
}

export function websiteReadingsOf(witnesses: unknown): number[] {
  if (!Array.isArray(witnesses)) return [];
  return witnesses.filter((w) => w?.source === 'CHITTORGARH' && Number(w.value) > 0).map((w) => Number(w.value));
}

export type ApplyOutcome = 'WRITTEN' | 'BLANKED' | 'HELD' | 'CHANGED';

/**
 * One row, one transaction, under the field-hold lock: refuses if the value or its provenance moved since it was
 * planned. A blank retires the exchange provenance row and reopens the plan row so the next source is asked.
 */
export async function applyExchangeSizeRepair(
  database: typeof db,
  redis: ConstructorParameters<typeof IPORepository>[1],
  row: PlannedRow,
  decision: Exclude<ExchangeSizeDecision, { action: 'KEEP' }>,
): Promise<ApplyOutcome> {
  return database.transaction(async (txRaw) => {
    const tx = txRaw as unknown as typeof db;
    const hold = (await lockAndReadFieldHolds(tx as never, [row.ipoId], 'ipos')).get(row.ipoId);
    if (!hold || hold.hidden || hold.writeBlocked || hold.protectedFields.has('issueSize')) return 'HELD';
    const now = rowsOf<{ stored: string | null; source: string | null }>(await tx.execute(sql`
      SELECT i.issue_size::text AS stored, f.source::text AS source FROM ipos i
        JOIN field_sources f ON f.ipo_id = i.id AND f.table_name = 'ipos' AND f.field_name = 'issueSize' AND f.row_key = ''
       WHERE i.id = ${row.ipoId}::uuid FOR UPDATE`))[0];
    if (!now || now.stored !== row.stored || now.source !== row.source) return 'CHANGED';
    const value = decision.action === 'WRITE' ? decision.value : null;
    assertNotHeld(await new IPORepository(tx, redis).applyIssueSizeRepair(row.ipoId, value), row.ipoId);
    const cause = `${REPAIR_TOOL}: ${row.source} stored shares offered x floor price (${row.stored ?? 'null'}) as the issue size (OD-263); ${
      decision.action === 'WRITE' ? `replaced by the ${decision.docType} figure` : `blanked (${decision.reason})`}.`;
    await tx.execute(sql`
      WITH gone AS (
        DELETE FROM field_sources WHERE ipo_id = ${row.ipoId}::uuid AND table_name = 'ipos' AND row_key = '' AND field_name = 'issueSize'
        RETURNING *)
      INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
      SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
    if (decision.action === 'WRITE') {
      await tx.insert(schema.fieldSources).values({
        ipoId: row.ipoId, tableName: 'ipos', fieldName: 'issueSize', source: 'DRHP', confidence: 100,
        previousValue: row.stored, previousSource: row.source as never, updatedBy: REPAIR_TOOL,
        dataLineage: { tool: REPAIR_TOOL, documentId: decision.documentId, documentType: decision.docType } as never,
      });
      return 'WRITTEN';
    }
    await tx.execute(sql`
      UPDATE ipo_field_plan SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
       WHERE ipo_id = ${row.ipoId}::uuid AND table_name = 'ipos' AND row_key = '' AND field_name = 'issue_size' AND state <> 'PENDING'`);
    return 'BLANKED';
  });
}
