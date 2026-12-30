/**
 * Row E-holding-from-filing. The promoter holding before the issue, after the issue and the shares line beside
 * them are read together. When an offer document is read, a stored one it did not supply is blanked if showing
 * it would pair an old figure with a new one, or keep a figure the reader no longer stands behind: one taken
 * from a price band advert (one promoter's row), or a draft's once the final filing is read.
 */
import { sql } from 'drizzle-orm';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { incomingDocumentOutranksStored } from '../config/field-priority-matrix.js';
import { isFinalDocumentType } from './final-document-tables.js';
import type { RereadExecutor } from './reread-answer-clear.js';
import logger from '../utils/logger.js';

export const HOLDING_COLUMNS = [
  { table: 'financial_data', column: 'promoterHoldingPreIssue', sqlColumn: 'promoter_holding_pre_issue' },
  { table: 'financial_data', column: 'promoterHoldingPostIssue', sqlColumn: 'promoter_holding_post_issue' },
  { table: 'ipo_details', column: 'promoterSharesHeld', sqlColumn: 'promoter_shares_held' },
] as const;

export type HoldingColumn = (typeof HOLDING_COLUMNS)[number]['column'];

export const AWAITS_PRICE_REASON = 'post_issue_holding_awaits_price';

export interface HoldingProvenance {
  source: string | null;
  data_lineage: unknown;
}

export interface FilingShares {
  groupShares: unknown;
  totalShares: number | null;
  prePct: number | null;
}

/** Whether the filing read gives this share count itself, or its own counts and holding work out to it. */
export function filingSupportsShares(stored: unknown, filing: FilingShares): boolean {
  const shares = Number(stored);
  if (!Number.isFinite(shares) || shares <= 0) return false;
  if (Number(filing.groupShares) === shares) return true;
  if (!filing.totalShares || filing.prePct === null) return false;
  return Math.abs((shares * 100) / filing.totalShares - filing.prePct) <= 0.05;
}

/** Why a stored value this read did not write must be blanked, or null to keep it. */
export function staleHoldingReason(input: {
  column: HoldingColumn;
  docType: string;
  documentId: string | null;
  writtenNow: boolean;
  preWritten: boolean;
  stored: HoldingProvenance | undefined;
}): string | null {
  const { column, docType, documentId, writtenNow, preWritten, stored } = input;
  if (writtenNow || stored?.source === 'ADMIN') return null;
  // OD-308: no website holding is kept once an offer document is read and gives none.
  if (stored?.source === 'CHITTORGARH') return 'the offer document does not give it; a website figure is not kept';
  const lineage = (stored?.data_lineage ?? {}) as { method?: unknown; docType?: unknown; documentId?: unknown; basis?: unknown };
  const from = lineage.method === 'FILING_EXTRACTION' && typeof lineage.docType === 'string' ? lineage.docType : null;
  const fromAdvert = from === 'PRICE_BAND_AD';
  // The same filing read again: a figure it gave before stays unless that read refuses it (reread-answer-clear.ts).
  if (from && documentId && lineage.documentId === documentId) return null;
  if (from && !fromAdvert && incomingDocumentOutranksStored(from, { docType, documentId }, column, 'financial_data') === false) {
    return null;
  }
  const paired = column !== 'promoterHoldingPreIssue' && preWritten;
  if (paired) {
    return column === 'promoterHoldingPostIssue' && docType !== 'PROSPECTUS' ? AWAITS_PRICE_REASON : 'not read from the filing that gave the holding';
  }
  // An advert figure stamped with the group basis came from its total rows; an unstamped one is one person's.
  if (fromAdvert && lineage.basis !== 'PROMOTER_AND_GROUP') return 'a price band advert gives one promoter row, not the promoter group';
  if (from === 'DRHP' && isFinalDocumentType(docType)) return 'the final filing read does not give the draft figure';
  return null;
}

export async function clearStaleHolding(
  db: RereadExecutor,
  input: { ipoId: string; docType: string; documentId: string | null; written: ReadonlySet<HoldingColumn>; filingShares: FilingShares }
): Promise<HoldingColumn[]> {
  const cleared: HoldingColumn[] = [];
  await db.transaction(async (tx) => {
    for (const { table, column, sqlColumn } of HOLDING_COLUMNS) {
      const hold = (await lockAndReadFieldHolds(tx, [input.ipoId], protectionTableName(table, ''))).get(input.ipoId);
      if (!hold || hold.hidden || hold.protectedFields.has(column)) continue;
      const [row] = (
        await tx.execute(sql`
          SELECT ${sql.identifier(sqlColumn)} AS v FROM ${sql.identifier(table)} WHERE ipo_id = ${input.ipoId}::uuid LIMIT 1`)
      ).rows as Array<{ v: unknown }>;
      if (row?.v === null || row?.v === undefined) continue;
      if (column === 'promoterSharesHeld' && filingSupportsShares(row.v, input.filingShares)) continue;
      const [stored] = (
        await tx.execute(sql`
          SELECT source, data_lineage FROM field_sources
           WHERE ipo_id = ${input.ipoId}::uuid AND table_name = ${table} AND row_key = '' AND field_name = ${column}
           LIMIT 1`)
      ).rows as unknown as HoldingProvenance[];
      const reason = staleHoldingReason({
        column,
        docType: input.docType,
        documentId: input.documentId,
        writtenNow: input.written.has(column),
        preWritten: input.written.has('promoterHoldingPreIssue'),
        stored,
      });
      if (!reason) continue;
      await tx.execute(sql`
        UPDATE ${sql.identifier(table)} SET ${sql.identifier(sqlColumn)} = NULL${table === 'financial_data' ? sql`` : sql`, updated_at = now()`}
         WHERE ipo_id = ${input.ipoId}::uuid`);
      await tx.execute(sql`
        WITH gone AS (
          DELETE FROM field_sources
           WHERE ipo_id = ${input.ipoId}::uuid AND table_name = ${table} AND row_key = '' AND field_name = ${column}
          RETURNING *)
        INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
        SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${reason} FROM gone g`);
      cleared.push(column);
    }
  });
  if (cleared.length > 0) {
    logger.info({ ipoId: input.ipoId, docType: input.docType, cleared }, '[holding-stale-clear] holding figures the filing does not support are blanked');
  }
  return cleared;
}
