/**
 * READ-ONLY: does NSE or BSE list each IPO whose LISTED status rests on the 30-day rule alone?
 * (floor check d_listed_by_aged_rule_only: LISTED, no listing price, no exchange-stated listing date.)
 * Row E-listed-no-price-source-absent. Run by .github/workflows/listing-existence-readings.yml on the VPS
 * runner (the cloud container cannot reach nseindia.com). Writes nothing: one READ ONLY transaction, rolled
 * back; the exchange masters are read with GET. No GMP column is selected (OD-172).
 *
 *   npx tsx scripts/read-listing-existence.ts --expect-db ipodhan
 */
// repair-tool-exempt: 2026-12-16 read-only reading: BEGIN READ ONLY, one constant SELECT, always ROLLBACK, no write path
import '../../scripts/lib/alias-preflight-auto.mjs';
import { configureUtcTimestampParsing } from '@ipodhan/shared';
import { createUtcPool } from '../../scripts/lib/pg-utc.mjs';
import { fetchNseEquityMasters, fetchNseTrustMasterRows } from '../src/scrapers/nse-equity-master.js';
import { fetchBseScripMaster, type BseScripRow } from '../src/scrapers/bse-scrip-master.js';
import { MIN_NSE_ROWS_PER_BOARD, buildNseIndex, buildBseIndex, nseListIsUp, bseListIsUp, existenceInput, LISTING_CHECK_OFFERING_TYPES_SQL, type ExistenceCandidate as Candidate } from '../src/services/listing-existence-match.js';
import { hitConflict, listingExistenceVerdict } from '../src/services/listing-existence-verdict.js';

configureUtcTimestampParsing();

/** err.message plus the pg or network code and the wrapped cause (signal-ownership R6). */
function describeError(e: unknown): string {
  const err = e as { message?: string; code?: string; cause?: { message?: string; code?: string } };
  const cause = err.cause ? ` cause=${err.cause.code ?? 'n/a'} ${err.cause.message ?? ''}` : '';
  return `${err.message ?? String(e)} (code ${err.code ?? 'n/a'})${cause}`;
}

/**
 * aged (default): the rows the daily job reads, as far as they are LISTED (the job's predicate, OD-264 kinds).
 * all: every LISTED IPO, REIT and InvIT, for a found / not found / undetermined count over the whole set.
 */
const candidatesSql = (all: boolean) => `
  SELECT i.slug, i.company_name, i.symbol, i.isin, i.bse_scrip_code, i.segment::text AS segment,
         to_char(i.open_date, 'YYYY-MM-DD') AS open_date, to_char(i.close_date, 'YYYY-MM-DD') AS close_date,
         to_char(i.listing_date, 'YYYY-MM-DD') AS listing_date, fs.source::text AS listing_date_source, i.offering_type::text AS offering_type
    FROM ipos i
    LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
   WHERE i.status = 'LISTED' AND i.hidden_at IS NULL AND i.offering_type IN ${LISTING_CHECK_OFFERING_TYPES_SQL}
     ${all ? '' : `AND NOT (COALESCE(i.listing_price_historical, 0) > 0
              OR EXISTS (SELECT 1 FROM listing_performance lp WHERE lp.ipo_id = i.id AND COALESCE(lp.listing_price, 0) > 0))
     AND COALESCE(fs.source::text, '') NOT IN ('NSE', 'BSE')
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fs.witnesses) = 'array' THEN fs.witnesses ELSE '[]'::jsonb END) w
                      WHERE w->>'source' IN ('NSE', 'BSE') AND left(w->>'value', 10) = to_char(i.listing_date, 'YYYY-MM-DD'))`}
   ORDER BY i.close_date DESC`;

async function main(): Promise<number> {
  const flagAt = process.argv.indexOf('--expect-db');
  const expectDb = flagAt >= 0 ? process.argv[flagAt + 1] : undefined;
  if (!expectDb || expectDb.startsWith('--')) { console.log('REFUSED: --expect-db <name> is required'); return 2; }
  const all = process.argv.includes('--all-listed');
  if (!process.env.DATABASE_URL) { console.log('REFUSED: DATABASE_URL not set'); return 2; }

  const nse = await fetchNseEquityMasters();
  const nseBoards = { MAIN: nse.rows.filter((r) => r.board === 'MAIN').length, SME: nse.rows.filter((r) => r.board === 'SME').length };
  const nseUp = nseListIsUp(nse.rows);
  let bseRows: BseScripRow[] = [];
  let bseStatus = 'ok';
  try { bseRows = (await fetchBseScripMaster()).rows; } catch (e) { bseStatus = `UNAVAILABLE ${describeError(e)}`; }
  const bseUp = bseStatus === 'ok' && bseListIsUp(bseRows);
  console.log(`NSE masters: rows=${JSON.stringify(nseBoards)} up=${nseUp} (a board under ${MIN_NSE_ROWS_PER_BOARD} rows counts as unavailable)`);
  console.log(`BSE master: rows=${bseRows.length} status=${bseStatus}`);

  const trustRows = await fetchNseTrustMasterRows();
  console.log(`NSE REIT and InvIT lists: rows=${trustRows.length}`);
  const nseRows = [...nse.rows, ...trustRows];
  const nseIdx = buildNseIndex(nseRows);
  const bseIdx = buildBseIndex(bseRows);

  const pool = createUtcPool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '30s'");
    const db = (await client.query('SELECT current_database() AS db')).rows[0].db as string;
    console.log(`connected database: ${db}`);
    if (db !== expectDb) { console.log(`REFUSED: expected database ${expectDb}, got ${db}`); return 2; }
    const rows = (await client.query(candidatesSql(all))).rows as Candidate[];
    console.log(`CANDIDATES count=${rows.length} (${all ? 'every LISTED IPO, REIT and InvIT' : 'LISTED, no listing price, no exchange-stated listing date'})`);
    const tally: Record<string, number> = {};
    for (const c of rows) {
      const input = existenceInput(c, nseRows, nseIdx, bseIdx, { nseUp, bseUp });
      const { nse: nHit, bse: bHit } = input;
      const { verdict, conflicts } = listingExistenceVerdict(input);
      // An NSE hit with no parsable listing date is not date-confirmed either (same as a BSE-only hit).
      const nseConfirmed = nHit != null && nHit.listingIso !== '' && hitConflict(input, nHit) === null;
      tally[verdict] = (tally[verdict] ?? 0) + 1;
      // Over every listed row only the rows to check by hand are printed; the counts are in SUMMARY.
      if (all && verdict === 'FOUND_ON_EXCHANGE') continue;
      console.log(`CANDIDATE ${JSON.stringify({
        slug: c.slug, name: c.company_name, segment: c.segment, symbol: c.symbol, isin: c.isin, bse_scrip_code: c.bse_scrip_code,
        open_date: c.open_date, close_date: c.close_date, stored_listing_date: c.listing_date, listing_date_source: c.listing_date_source,
        nse: nHit && { by: nHit.by, name: nHit.name, symbol: nHit.symbol, board: nHit.board, listing_date: nHit.listingIso },
        bse: bHit && { by: bHit.by, name: bHit.name, code: bHit.code, group: bHit.group },
        conflicts, verdict,
        // BSE rows carry no listing date, so a BSE-only FOUND is not date-checked: read it by hand.
        found_basis: verdict === 'FOUND_ON_EXCHANGE' && !nseConfirmed ? 'unconfirmed_date_bse_only_or_nse_date_unparsed' : undefined,
      })}`);
    }
    console.log(`SUMMARY ${JSON.stringify(tally)} nse_up=${nseUp} bse_up=${bseUp} (the exchange lists hold only currently active securities: a suspended, delisted or renamed issue reads NOT_FOUND, so NOT_FOUND is evidence, not proof the issue was cancelled)`);
    return 0;
  } catch (err) {
    console.log(`READING FAILED: ${describeError(err)}`);
    return 1;
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end().catch(() => undefined);
  }
}

main().then((rc) => { process.exitCode = rc; });
