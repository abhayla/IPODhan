/**
 * Daily listing-existence witness job (OD-234, row E-listed-no-exchange-evidence).
 *
 * For every LISTED IPO (and every CLOSED one whose listing date is about to age past 30 days, so the witness exists before the ladder promotes it) that rests on the 30-day rule alone (no listing price, no exchange-stated listing date; the
 * same predicate as floor check d_listed_by_aged_rule_only) it asks the NSE and BSE security masters whether the issue is
 * listed, with the same matching as scraper/scripts/read-listing-existence.ts (services/listing-existence-match.ts), and
 * records the answer as a witness on the listing date's field_sources row. Writes witnesses only (updateWitnessesOnly:
 * no insert, no value, no status). A list that is down or short writes nothing (fail open). Flag
 * ENABLE_LISTING_EXISTENCE_WITNESS: ON staging by the slot default, OFF prod until the owner sets it.
 */
import { db } from '@ipodhan/shared/db';
import { FieldSourcesRepository, getRedisClient } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import logger from '../../utils/logger.js';
import { fetchNseEquityMasters, fetchNseTrustMasterRows } from '../../scrapers/nse-equity-master.js';
import { fetchBseScripMaster, type BseScripRow } from '../../scrapers/bse-scrip-master.js';
import { listingExistenceVerdict } from '../../services/listing-existence-verdict.js';
import { mergeExistenceWitnesses } from '../../services/listing-existence-witness.js';
import { buildNseIndex, buildBseIndex, nseListIsUp, bseListIsUp, existenceInput, LISTING_CHECK_OFFERING_TYPES_SQL, type ExistenceCandidate } from '../../services/listing-existence-match.js';

/** Same predicate as scripts/audit-detection-floor.mjs checkD_listedByAgedRuleOnly and scraper/scripts/read-listing-existence.ts. */
const candidatesSql = () => sql`
  SELECT i.id::text AS id, i.slug, i.company_name, i.symbol, i.isin, i.bse_scrip_code, i.segment::text AS segment,
         to_char(i.open_date, 'YYYY-MM-DD') AS open_date, to_char(i.close_date, 'YYYY-MM-DD') AS close_date,
         to_char(i.listing_date, 'YYYY-MM-DD') AS listing_date, fs.source::text AS listing_date_source, i.offering_type::text AS offering_type
    FROM ipos i
    LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
   WHERE i.hidden_at IS NULL AND i.offering_type IN ${sql.raw(LISTING_CHECK_OFFERING_TYPES_SQL)}
     AND (i.status = 'LISTED' OR (i.status = 'CLOSED' AND i.listing_date <= (now() AT TIME ZONE 'Asia/Kolkata')::date - 20))
     AND NOT (COALESCE(i.listing_price_historical, 0) > 0
              OR EXISTS (SELECT 1 FROM listing_performance lp WHERE lp.ipo_id = i.id AND COALESCE(lp.listing_price, 0) > 0))
     AND COALESCE(fs.source::text, '') NOT IN ('NSE', 'BSE')
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fs.witnesses) = 'array' THEN fs.witnesses ELSE '[]'::jsonb END) w
                      WHERE w->>'source' IN ('NSE', 'BSE') AND left(w->>'value', 10) = to_char(i.listing_date, 'YYYY-MM-DD'))
   ORDER BY i.close_date DESC`;

export interface ListingExistenceJobResult {
  candidates: number;
  nseUp: boolean;
  bseUp: boolean;
  tally: Record<string, number>;
  written: string[];
  skippedNoRow: string[];
  skippedReason: string | null;
}

export async function runListingExistenceJob(opts: { fieldSources?: Pick<FieldSourcesRepository, 'updateWitnessesOnly'>; now?: Date } = {}): Promise<ListingExistenceJobResult> {
  const result: ListingExistenceJobResult = { candidates: 0, nseUp: false, bseUp: false, tally: {}, written: [], skippedNoRow: [], skippedReason: null };
  const nse = await fetchNseEquityMasters();
  let bseRows: BseScripRow[] = [];
  try {
    bseRows = (await fetchBseScripMaster()).rows;
    result.bseUp = bseListIsUp(bseRows);
  } catch (e) {
    const cause = (e as { cause?: { message?: string; code?: string } } | null)?.cause;
    logger.warn({ err: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, '[listing-existence] BSE master unavailable, nothing is written');
  }
  result.nseUp = nseListIsUp(nse.rows);
  const nseRows = [...nse.rows, ...(await fetchNseTrustMasterRows())];
  const nseIdx = buildNseIndex(nseRows);
  const bseIdx = buildBseIndex(bseRows);
  const res: any = await db.execute(candidatesSql());
  const rows = (res.rows ?? res) as (ExistenceCandidate & { id: string })[];
  result.candidates = rows.length;
  const repo = opts.fieldSources ?? new FieldSourcesRepository(db, getRedisClient());
  const nowIso = (opts.now ?? new Date()).toISOString();
  for (const c of rows) {
    const input = existenceInput(c, nseRows, nseIdx, bseIdx, { nseUp: result.nseUp, bseUp: result.bseUp });
    const { verdict, conflicts } = listingExistenceVerdict(input);
    result.tally[verdict] = (result.tally[verdict] ?? 0) + 1;
    const out = await repo.updateWitnessesOnly({
      ipoId: c.id,
      tableName: 'ipos',
      fieldName: 'listingDate',
      merge: (existing, existingVerdict) => {
        const next = mergeExistenceWitnesses(existing, verdict, nowIso);
        return next === null ? null : { witnesses: next, verdict: existingVerdict };
      },
    });
    if (out.updated) result.written.push(c.slug);
    else if (verdict === 'NOT_FOUND_ON_NSE_OR_BSE') result.skippedNoRow.push(c.slug);
    logger.info({ slug: c.slug, verdict, conflicts, written: out.updated }, '[listing-existence] read');
  }
  logger.info({ candidates: result.candidates, nseUp: result.nseUp, bseUp: result.bseUp, tally: result.tally, written: result.written, skippedNoRow: result.skippedNoRow }, '[listing-existence] cycle complete');
  return result;
}
