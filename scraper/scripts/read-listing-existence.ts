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
import { fetchNseEquityMasters, type NseMasterRow } from '../src/scrapers/nse-equity-master.js';
import { fetchBseScripMaster, type BseScripRow } from '../src/scrapers/bse-scrip-master.js';
import { normalizeCompanyName } from '../src/scrapers/exchange-segment-oracle.js';
import { hitConflict, listingExistenceVerdict, type ExchangeHit } from '../src/services/listing-existence-verdict.js';

configureUtcTimestampParsing();

const MIN_NSE_ROWS_PER_BOARD = 50;

/** err.message plus the pg or network code and the wrapped cause (signal-ownership R6). */
function describeError(e: unknown): string {
  const err = e as { message?: string; code?: string; cause?: { message?: string; code?: string } };
  const cause = err.cause ? ` cause=${err.cause.code ?? 'n/a'} ${err.cause.message ?? ''}` : '';
  return `${err.message ?? String(e)} (code ${err.code ?? 'n/a'})${cause}`;
}

/** Same predicate as scripts/audit-detection-floor.mjs checkD_listedByAgedRuleOnly + scripts/lib/detection-floor-checks.mjs. */
const CANDIDATES_SQL = `
  SELECT i.slug, i.company_name, i.symbol, i.isin, i.bse_scrip_code, i.segment::text AS segment,
         to_char(i.open_date, 'YYYY-MM-DD') AS open_date, to_char(i.close_date, 'YYYY-MM-DD') AS close_date,
         to_char(i.listing_date, 'YYYY-MM-DD') AS listing_date, fs.source::text AS listing_date_source
    FROM ipos i
    LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
   WHERE i.status = 'LISTED' AND i.hidden_at IS NULL AND i.offering_type = 'IPO'
     AND NOT (COALESCE(i.listing_price_historical, 0) > 0
              OR EXISTS (SELECT 1 FROM listing_performance lp WHERE lp.ipo_id = i.id AND COALESCE(lp.listing_price, 0) > 0))
     AND COALESCE(fs.source::text, '') NOT IN ('NSE', 'BSE')
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fs.witnesses) = 'array' THEN fs.witnesses ELSE '[]'::jsonb END) w
                      WHERE w->>'source' IN ('NSE', 'BSE') AND left(w->>'value', 10) = to_char(i.listing_date, 'YYYY-MM-DD'))
   ORDER BY i.close_date DESC`;

interface Candidate {
  slug: string; company_name: string; symbol: string | null; isin: string | null; bse_scrip_code: string | null;
  segment: string | null; open_date: string | null; close_date: string | null; listing_date: string | null; listing_date_source: string | null;
}

const byKey = <T>(rows: T[], keyOf: (r: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = keyOf(r); if (k) m.set(k, [...(m.get(k) ?? []), r]); }
  return m;
};
const onlyOne = <T>(arr: T[] | undefined): T | null => (arr && arr.length === 1 ? arr[0] : null);

function nseHitFor(c: Candidate, rows: NseMasterRow[], idx: { sym: Map<string, NseMasterRow[]>; isin: Map<string, NseMasterRow[]>; name: Map<string, NseMasterRow[]> }): (ExchangeHit & { symbol: string; board: string }) | null {
  const mk = (r: NseMasterRow, by: ExchangeHit['by']) => ({ by, name: r.name, listingIso: r.listingIso, symbol: r.symbol, board: r.board });
  const s = c.symbol ? onlyOne(idx.sym.get(c.symbol.toUpperCase())) : null;
  if (s) return mk(s, 'symbol');
  const i = c.isin ? onlyOne(idx.isin.get(c.isin.toUpperCase())) : null;
  if (i) return mk(i, 'isin');
  const n = onlyOne(idx.name.get(normalizeCompanyName(c.company_name)));
  return n ? mk(n, 'name') : null;
}

function bseHitFor(c: Candidate, idx: { isin: Map<string, BseScripRow[]>; code: Map<string, BseScripRow[]>; name: Map<string, BseScripRow[]> }): (ExchangeHit & { code: string; group: string }) | null {
  const mk = (r: BseScripRow, by: ExchangeHit['by']) => ({ by, name: r.name, code: r.scripCode, group: r.group });
  const i = c.isin ? onlyOne(idx.isin.get(c.isin.toUpperCase())) : null;
  if (i) return mk(i, 'isin');
  const k = c.bse_scrip_code ? onlyOne(idx.code.get(String(c.bse_scrip_code))) : null;
  if (k) return mk(k, 'scripcode');
  const n = onlyOne(idx.name.get(normalizeCompanyName(c.company_name)));
  return n ? mk(n, 'name') : null;
}

async function main(): Promise<number> {
  const flagAt = process.argv.indexOf('--expect-db');
  const expectDb = flagAt >= 0 ? process.argv[flagAt + 1] : undefined;
  if (!expectDb || expectDb.startsWith('--')) { console.log('REFUSED: --expect-db <name> is required'); return 2; }
  if (!process.env.DATABASE_URL) { console.log('REFUSED: DATABASE_URL not set'); return 2; }

  const nse = await fetchNseEquityMasters();
  const nseBoards = { MAIN: nse.rows.filter((r) => r.board === 'MAIN').length, SME: nse.rows.filter((r) => r.board === 'SME').length };
  const nseUp = nseBoards.MAIN >= MIN_NSE_ROWS_PER_BOARD && nseBoards.SME >= MIN_NSE_ROWS_PER_BOARD;
  let bseRows: BseScripRow[] = [];
  let bseStatus = 'ok';
  try { bseRows = (await fetchBseScripMaster()).rows; } catch (e) { bseStatus = `UNAVAILABLE ${describeError(e)}`; }
  const bseUp = bseStatus === 'ok';
  console.log(`NSE masters: rows=${JSON.stringify(nseBoards)} up=${nseUp} (a board under ${MIN_NSE_ROWS_PER_BOARD} rows counts as unavailable)`);
  console.log(`BSE master: rows=${bseRows.length} status=${bseStatus}`);

  const nseIdx = {
    sym: byKey(nse.rows, (r) => r.symbol), isin: byKey(nse.rows, (r) => r.isin),
    name: byKey(nse.rows, (r) => normalizeCompanyName(r.name)),
  };
  const bseIdx = {
    isin: byKey(bseRows, (r) => r.isin), code: byKey(bseRows, (r) => r.scripCode),
    name: byKey(bseRows, (r) => normalizeCompanyName(r.name)),
  };

  const pool = createUtcPool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '30s'");
    const db = (await client.query('SELECT current_database() AS db')).rows[0].db as string;
    console.log(`connected database: ${db}`);
    if (db !== expectDb) { console.log(`REFUSED: expected database ${expectDb}, got ${db}`); return 2; }
    const rows = (await client.query(CANDIDATES_SQL)).rows as Candidate[];
    console.log(`CANDIDATES count=${rows.length} (LISTED, no listing price, no exchange-stated listing date)`);
    const tally: Record<string, number> = {};
    for (const c of rows) {
      const nHit = nseHitFor(c, nse.rows, nseIdx);
      const bHit = bseHitFor(c, bseIdx);
      const ambiguous = [c.symbol && nseIdx.sym.get(c.symbol.toUpperCase()), c.isin && nseIdx.isin.get(c.isin.toUpperCase()), nseIdx.name.get(normalizeCompanyName(c.company_name)),
        c.isin && bseIdx.isin.get(c.isin.toUpperCase()), c.bse_scrip_code && bseIdx.code.get(String(c.bse_scrip_code)), bseIdx.name.get(normalizeCompanyName(c.company_name))]
        .some((rows) => Array.isArray(rows) && rows.length > 1);
      const input = { ambiguous, companyName: c.company_name, openDate: c.open_date, closeDate: c.close_date, nse: nHit, bse: bHit, nseUp, bseUp };
      const { verdict, conflicts } = listingExistenceVerdict(input);
      // An NSE hit with no parsable listing date is not date-confirmed either (same as a BSE-only hit).
      const nseConfirmed = nHit != null && nHit.listingIso !== '' && hitConflict(input, nHit) === null;
      tally[verdict] = (tally[verdict] ?? 0) + 1;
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
