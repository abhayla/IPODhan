import { eq } from 'drizzle-orm';
import { ipoDetails, ipos } from '../db/schema';
import { logger } from '../logger';
import { newFieldContext, type NewFieldContext } from './new-field-checks';
import { newFieldForDoorKey } from './new-field-registry';
import { isBlankClaim } from './new-field-rules';
import { gateNewFieldWrite, gateNewRowColumns, type NewFieldWrite, type NewFieldWriteVerdict } from './new-field-write';

/**
 * `gateNewFieldWrite` with the stored IPO facts its cross-checks need (price band, dates, sizes).
 * The read is made only when a new field is being written; if it fails, those checks are skipped.
 * Never call it with a transaction handle: a failed read would abort the caller's transaction.
 */
export async function gateStoredNewFields(db: unknown, input: NewFieldWrite & { ipoId: string }): Promise<NewFieldWriteVerdict> {
  const writesNewField = Object.entries(input.values).some(([k, v]) => newFieldForDoorKey(k) && !isBlankClaim(v));
  if (!writesNewField) return { findings: [], refused: [] };
  return gateNewFieldWrite({ ...input, context: { ...(await storedContext(db, input.ipoId)), ...input.context } });
}

// ipo_valuation columns that hold the offer's size in shares, by their name in that field.
const SHARE_PARTS: Readonly<Record<string, 'total' | 'fresh' | 'ofs'>> = { totalSharesAtCap: 'total', freshSharesAtCap: 'fresh', ofsShares: 'ofs' };

/**
 * The check for a write of single columns to a child table (the field-plan walk). `values` and the
 * returned `refused` are column properties of that table. A table with no new field refuses nothing.
 */
export async function gateStoredChildColumns(
  db: unknown,
  input: Omit<NewFieldWrite, 'context'> & { ipoId: string; table: string }
): Promise<NewFieldWriteVerdict> {
  const { table, ...write } = input;
  if (table === 'ipo_details') return gateStoredNewFields(db, write);
  if (table === 'financial_statements') return gateNewRowColumns({ ...write, key: 'financials' });
  if (table === 'peer_companies') return gateNewRowColumns({ ...write, key: 'peers' });
  if (table !== 'ipo_valuation') return { findings: [], refused: [] };
  const columns = Object.keys(write.values).filter((c) => SHARE_PARTS[c] && !isBlankClaim(write.values[c]));
  if (columns.length === 0) return { findings: [], refused: [] };
  const issueSizeShares = Object.fromEntries(columns.map((c) => [SHARE_PARTS[c], write.values[c]]));
  const verdict = await gateStoredNewFields(db, { ...write, values: { issueSizeShares } });
  return { findings: verdict.findings, refused: verdict.refused.length > 0 ? columns : [] };
}

async function storedContext(db: unknown, ipoId: string): Promise<NewFieldContext> {
  try {
    const [row] = await (db as any)
      .select({
        companyName: ipos.companyName, segment: ipos.segment, priceRangeMin: ipos.priceRangeMin, priceRangeMax: ipos.priceRangeMax, lotSize: ipos.lotSize,
        issueSize: ipos.issueSize, closeDate: ipos.closeDate, allotmentDate: ipos.allotmentDate, listingDate: ipos.listingDate,
        freshIssue: ipoDetails.freshIssue, ofsIssue: ipoDetails.ofsIssue, refundDate: ipoDetails.initiationOfRefundsDate, sharesPreIssue: ipoDetails.sharesPreIssue,
      })
      .from(ipos)
      .leftJoin(ipoDetails, eq(ipoDetails.ipoId, ipos.id))
      .where(eq(ipos.id, ipoId))
      .limit(1);
    return row ? (Object.fromEntries(Object.entries(newFieldContext(row)).filter(([, v]) => v !== null)) as NewFieldContext) : {};
  } catch (error) {
    logger.warn({ ipoId, err: error instanceof Error ? error.message : String(error) }, '[new-field gate] stored facts not read; cross-checks skipped');
    return {};
  }
}
