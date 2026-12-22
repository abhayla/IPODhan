/**
 * Reads the two official readings a typo-twin merge needs (OD-254(b)): BSE's scrip master (ISIN -> name) and the
 * source field_sources records for each candidate row's ISIN. The decision is planTypoTwins; this only reads.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { fieldSources } from '@ipodhan/shared/db/schema';
import type { fetchBseScripMaster } from '../scrapers/bse-scrip-master.js';
import { planTypoTwins, type TwinProof, type TypoTwinRow } from './typo-twin-plan.js';
import logger from '../utils/logger.js';

/** null = the proof could not be read, so every typo pair is held. Nothing is fetched when there is no candidate. */
export async function readTwinProof(
  db: { select: (...a: any[]) => any },
  rows: TypoTwinRow[],
  fetchMaster: typeof fetchBseScripMaster
): Promise<TwinProof | null> {
  const ids = planTypoTwins(rows).pairs.flatMap((p) => [p.keepId, p.dropId]);
  if (ids.length === 0) return null;
  try {
    const master = await fetchMaster();
    const sources = (await db
      .select({ ipoId: fieldSources.ipoId, source: fieldSources.source, lineage: fieldSources.dataLineage })
      .from(fieldSources)
      .where(and(inArray(fieldSources.ipoId, ids), eq(fieldSources.tableName, 'ipos'), eq(fieldSources.fieldName, 'isin')))) as Array<{ ipoId: string; source: string; lineage: { method?: string } | null }>;
    return {
      officialNameByIsin: new Map([...master.byIsin].map(([isin, row]) => [isin, row.name])),
      // An ISIN our key fill copied from this same scrip master is the one list read twice, not a second reading.
      isinSource: new Map(sources.filter((s) => s.lineage?.method !== 'BSE_SCRIP_MASTER').map((s) => [s.ipoId, s.source])),
    };
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : String(error) }, '[typo-twins] proof not read, every pair is held');
    return null;
  }
}
