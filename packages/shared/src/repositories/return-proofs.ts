// Its own module because the score reads it from a client bundle: nothing here may import a repository or service.
import { and, eq, gte, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { documentFetchState, documentFieldReceipts, documents } from '../db/schema';
import type * as schema from '../db/schema';
import { RETURNS_READER_SINCE, type ReturnProof } from '../utils/stated-returns';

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
    .innerJoin(documentFetchState, eq(documentFetchState.documentId, documents.id))
    .where(
      and(
        inArray(documents.ipoId, [...ipoIds]),
        eq(documents.isActive, true),
        eq(documents.extractionStatus, 'COMPLETED'),
        eq(documentFieldReceipts.tableName, 'financial_statements'),
        inArray(documentFieldReceipts.fieldName, ['roe', 'ronw']),
        gte(documentFetchState.extractorVersion, RETURNS_READER_SINCE)
      )
    ) as Promise<(ReturnProof & { ipoId: string })[]>;
}
