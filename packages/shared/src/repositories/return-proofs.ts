// Its own module because the score reads it from a client bundle: nothing here may import a repository or service.
import { and, eq, exists, gte, inArray, isNull, notLike, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { documentFetchState, documentFieldReceipts, documents } from '../db/schema';
import type * as schema from '../db/schema';
import { REPLACED_BYTES_MARK, RETURNS_READER_SINCE, type ReturnProof } from '../utils/stated-returns';

/**
 * E-reread-blanks-ratios: receipts are written only by a passed read, so a later read that fails or is
 * refused does not take them back. PENDING stays out: it is how a document is queued as not yet read.
 */
const READ_HAS_BEEN_TRIED = ['COMPLETED', 'FAILED', 'IN_PROGRESS', 'MANUAL_REVIEW'] as const;
/** The one failure that proves the file is another company's, so what it printed proves nothing here. */
const ANOTHER_IPOS_DOCUMENT = '%document_belongs_to_another_ipo%';

/** The proofs of many IPOs in one query; each row names its IPO. */
export async function loadReturnProofs(
  executor: NodePgDatabase<typeof schema>,
  ipoIds: readonly string[]
): Promise<(ReturnProof & { ipoId: string })[]> {
  if (ipoIds.length === 0) return [];
  return executor
    .select({
      ipoId: documents.ipoId,
      rowKey: documentFieldReceipts.rowKey,
      fieldName: documentFieldReceipts.fieldName,
      value: documentFieldReceipts.value,
    })
    .from(documentFieldReceipts)
    .innerJoin(documents, eq(documents.id, documentFieldReceipts.documentId))
    .where(
      and(
        inArray(documents.ipoId, [...ipoIds]),
        eq(documents.isActive, true),
        or(
          inArray(documents.extractionStatus, [...READ_HAS_BEEN_TRIED]),
          // Queued again only because the file was replaced: the older figure stays until it is read.
          and(eq(documents.extractionStatus, 'PENDING'), eq(documentFieldReceipts.sourceText, REPLACED_BYTES_MARK))
        ),
        or(isNull(documents.extractionError), notLike(documents.extractionError, ANOTHER_IPOS_DOCUMENT)),
        eq(documentFieldReceipts.tableName, 'financial_statements'),
        inArray(documentFieldReceipts.fieldName, ['roe', 'ronw']),
        // The reader version is kept per document type, and its one row may point at another copy. A
        // ratios advert read as the price band ad is stamped on that type's row, found by the id.
        exists(
          executor
            .select({ id: documentFetchState.id })
            .from(documentFetchState)
            .where(
              and(
                eq(documentFetchState.ipoId, documents.ipoId),
                or(eq(documentFetchState.docType, documents.type), eq(documentFetchState.documentId, documents.id)),
                gte(documentFetchState.extractorVersion, RETURNS_READER_SINCE)
              )
            )
        )
      )
    ) as Promise<(ReturnProof & { ipoId: string })[]>;
}
