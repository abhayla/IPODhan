/**
 * OD-259: a CLOSED IPO whose listing date has passed and that the NSE or BSE security list holds is recorded as
 * listed on that exchange, as a witness on the listing date. The status updater reads it (hasListingEvidence).
 *
 * Why: a listing date from a website alone never makes an IPO LISTED (OD-190), and an SME issue whose page prints
 * no listing-day price had no other evidence until 30 days later (Sobo Films, BSE 545064, stayed CLOSED).
 *
 * Positive answers only: it never writes NOT_LISTED, a value, a date or a status, so it can only add evidence.
 * The lists are fetched only when a row is waiting.
 */
import { sql } from 'drizzle-orm';
import { db } from '@ipodhan/shared/db';
import { FieldSourcesRepository, getRedisClient } from '@ipodhan/shared';
import { EXCHANGE_LISTED_OUTCOME, isExchangeListedWitness } from '@ipodhan/shared/utils/ipo-status-ladder';
import logger from '../../utils/logger.js';
import { fetchNseEquityMasters, type NseMasterRow } from '../../scrapers/nse-equity-master.js';
import { fetchBseScripMaster, type BseScripRow } from '../../scrapers/bse-scrip-master.js';
import { nseHitFor, bseHitFor, buildNseIndex, buildBseIndex, isAmbiguous, type ExistenceCandidate } from '../../services/listing-existence-match.js';
import { hitConflict, type ListingExistenceInput } from '../../services/listing-existence-verdict.js';
import { normalizeCompanyName } from '../../scrapers/exchange-segment-oracle.js';

export type ClosedListedCandidate = ExistenceCandidate & { id: string };

const candidatesSql = () => sql`
  SELECT i.id::text AS id, i.slug, i.company_name, i.symbol, i.isin, i.bse_scrip_code, i.segment::text AS segment,
         to_char(i.open_date, 'YYYY-MM-DD') AS open_date, to_char(i.close_date, 'YYYY-MM-DD') AS close_date,
         to_char(i.listing_date, 'YYYY-MM-DD') AS listing_date, fs.source::text AS listing_date_source
    FROM ipos i
    JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
   WHERE i.hidden_at IS NULL AND i.offering_type = 'IPO' AND i.status = 'CLOSED'
     AND i.listing_date < (now() AT TIME ZONE 'Asia/Kolkata')::date
     AND COALESCE(fs.source::text, '') NOT IN ('NSE', 'BSE')
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fs.witnesses) = 'array' THEN fs.witnesses ELSE '[]'::jsonb END) w
                      WHERE w->>'outcome' = ${EXCHANGE_LISTED_OUTCOME})
   ORDER BY i.listing_date DESC`;

/** "Sobo Films Holdings" is BSE's "SOBO Films Holding Ltd": the same name with a plural differing. */
const pluralKey = (name: string): string => normalizeCompanyName(name.replace(/([A-Za-z]{3,})s\b/gi, '$1'));

const SME_GROUPS: ReadonlySet<string> = new Set(['M', 'MT']);

/** The one BSE row whose name differs only by a plural and sits on the IPO's own board, else null. */
function bsePluralHit(c: ClosedListedCandidate, rows: BseScripRow[]) {
  const key = pluralKey(c.company_name);
  const hits = rows.filter((r) => pluralKey(r.name) === key && SME_GROUPS.has(r.group) === (c.segment === 'SME'));
  return hits.length === 1 ? { by: 'name' as const, name: hits[0].name } : null;
}

export interface ClosedListedWitnessDeps {
  loadCandidates?: () => Promise<ClosedListedCandidate[]>;
  fetchNse?: () => Promise<NseMasterRow[]>;
  fetchBse?: () => Promise<BseScripRow[]>;
  fieldSources?: Pick<FieldSourcesRepository, 'updateWitnessesOnly'>;
  now?: Date;
}

export interface ClosedListedWitnessResult {
  candidates: number;
  written: string[];
  /** Waiting rows no list holds, or whose only hit is ambiguous or names another issue. */
  notFound: string[];
}

/** An exchange list that cannot be read says nothing: the other one is still used. */
async function listOrEmpty<T>(name: 'NSE' | 'BSE', fetch: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fetch();
  } catch (e) {
    const cause = (e as { cause?: { message?: string; code?: string } } | null)?.cause;
    logger.warn({ exchange: name, err: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, '[closed-listed] exchange list unavailable');
    return [];
  }
}

export async function runClosedListedWitnessJob(deps: ClosedListedWitnessDeps = {}): Promise<ClosedListedWitnessResult> {
  const loadCandidates = deps.loadCandidates ?? (async () => {
    const res: any = await db.execute(candidatesSql());
    return (res.rows ?? res) as ClosedListedCandidate[];
  });
  const rows = await loadCandidates();
  const result: ClosedListedWitnessResult = { candidates: rows.length, written: [], notFound: [] };
  if (rows.length === 0) return result;

  const nseRows = await listOrEmpty('NSE', deps.fetchNse ?? (async () => (await fetchNseEquityMasters()).rows));
  const bseRows = await listOrEmpty('BSE', deps.fetchBse ?? (async () => (await fetchBseScripMaster()).rows));
  const nseIdx = buildNseIndex(nseRows);
  const bseIdx = buildBseIndex(bseRows);
  const repo = deps.fieldSources ?? new FieldSourcesRepository(db, getRedisClient());
  const at = (deps.now ?? new Date()).toISOString();

  for (const c of rows) {
    const input: ListingExistenceInput = { companyName: c.company_name, openDate: c.open_date, closeDate: c.close_date, nse: null, bse: null, nseUp: true, bseUp: true };
    const hits = isAmbiguous(c, nseIdx, bseIdx)
      ? []
      : ([['NSE', nseHitFor(c, nseRows, nseIdx)], ['BSE', bseHitFor(c, bseIdx) ?? bsePluralHit(c, bseRows)]] as const).filter(([, h]) => h !== null && hitConflict(input, h) === null);
    if (hits.length === 0) {
      result.notFound.push(c.slug);
      continue;
    }
    const answers = hits.map(([source]) => ({ source, value: null, outcome: EXCHANGE_LISTED_OUTCOME, at }));
    const out = await repo.updateWitnessesOnly({
      ipoId: c.id,
      tableName: 'ipos',
      fieldName: 'listingDate',
      merge: (existing, existingVerdict) => {
        const list: unknown[] = Array.isArray(existing) ? existing : [];
        if (list.some(isExchangeListedWitness)) return null;
        return { witnesses: [...list, ...answers], verdict: existingVerdict };
      },
    });
    if (out.updated) result.written.push(c.slug);
  }
  logger.info(result, '[closed-listed] exchange list read');
  return result;
}
