/**
 * OD-259: a CLOSED IPO whose listing date has passed and that the NSE or BSE security list holds is recorded as
 * listed on that exchange, as a witness on the listing date. The status updater reads it (hasListingEvidence).
 *
 * Why: a listing date from a website alone never makes an IPO LISTED (OD-190), and an SME issue whose page prints
 * no listing-day price had no other evidence until 30 days later (Sobo Films, BSE 545064, stayed CLOSED).
 *
 * Positive answers only: it never writes NOT_LISTED, a value, a date or a status, so it can only add evidence.
 * The lists are fetched only when a row is waiting.
 *
 * Requirement 9.4: the same run reports once, per IPO, a listing day that passed with no listing date from
 * NSE or BSE, so a reader that goes quiet is seen.
 */
import { sql } from 'drizzle-orm';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { db } from '@ipodhan/shared/db';
import { FieldSourcesRepository, getRedisClient } from '@ipodhan/shared';
import { EXCHANGE_LISTED_OUTCOME, isExchangeListedWitness } from '@ipodhan/shared/utils/ipo-status-ladder';
import logger from '../../utils/logger.js';
import { sendOwnerAlert } from '../../services/owner-notify.js';
import { fetchNseEquityMasters, type NseMasterRow } from '../../scrapers/nse-equity-master.js';
import { fetchBseScripMaster, type BseScripRow } from '../../scrapers/bse-scrip-master.js';
import { nseHitFor, bseHitFor, buildNseIndex, buildBseIndex, isAmbiguous, bsePluralHit, type ExistenceCandidate } from '../../services/listing-existence-match.js';
import { hitConflict } from '../../services/listing-existence-verdict.js';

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

export interface SilentListingRow {
  id: string;
  slug: string;
  company_name: string;
  segment: string | null;
  listing_date: string;
  listing_date_source: string | null;
}

/** IPOs still in the 7-day window (D177) whose listing day has passed with no NSE or BSE listing date. */
export const silentListingSql = (todayIso: string) => sql`
  SELECT i.id::text AS id, i.slug, i.company_name, i.segment::text AS segment,
         to_char(i.listing_date, 'YYYY-MM-DD') AS listing_date, fs.source::text AS listing_date_source
    FROM ipos i
    LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
   WHERE i.hidden_at IS NULL AND i.offering_type = 'IPO' AND i.status IN ('CLOSED', 'LISTED')
     AND i.close_date >= ${todayIso}::date - ${SILENT_WINDOW_CLOSED_DAYS}::int
     AND i.listing_date < ${todayIso}::date
     AND COALESCE(fs.source::text, '') NOT IN ('NSE', 'BSE', 'ADMIN')
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fs.witnesses) = 'array' THEN fs.witnesses ELSE '[]'::jsonb END) w
                      WHERE w->>'source' IN ('NSE', 'BSE') AND w->>'value' IS NOT NULL)
   ORDER BY i.listing_date, i.slug`;

const SILENT_WINDOW_CLOSED_DAYS = 7;
/** Longer than the window, so one IPO is reported once. */
const SILENT_CLAIM_SECONDS = 30 * 86_400;

export interface SilentListingAlertDeps {
  env: string;
  send: typeof sendOwnerAlert;
  isClaimed: (key: string) => Promise<boolean>;
  claim: (key: string) => Promise<void>;
}

function defaultAlertDeps(): SilentListingAlertDeps {
  const redis = getRedisClient();
  return {
    env: process.env.DEPLOY_SLOT ?? 'unknown-env',
    send: sendOwnerAlert,
    isClaimed: async (key) => (await redis.exists(key)) > 0,
    claim: async (key) => {
      await redis.set(key, '1', 'EX', SILENT_CLAIM_SECONDS);
    },
  };
}

/** Returns the slugs reported now. Never throws: the alarm must not stop the witness read or the status pass. */
async function reportSilentListingReads(deps: ClosedListedWitnessDeps, now: Date): Promise<string[]> {
  try {
    const today = istDayIso(now);
    const load = deps.loadSilent ?? (async () => {
      const res: any = await db.execute(silentListingSql(today));
      return (res.rows ?? res) as SilentListingRow[];
    });
    const rows = await load();
    if (rows.length === 0) return [];
    const alert = deps.alert ?? defaultAlertDeps();
    const fresh: Array<SilentListingRow & { key: string }> = [];
    for (const row of rows) {
      const key = `listing-read-silent:${alert.env}:${row.id}`;
      if (!(await alert.isClaimed(key))) fresh.push({ ...row, key });
    }
    if (fresh.length === 0) return [];
    const out = await alert.send('P2', `[${alert.env}] No exchange listing date for ${fresh.length} IPO(s) after the listing day`, {
      body: fresh
        .map((r) => `${r.company_name} (${r.slug}, ${r.segment ?? 'segment unknown'}): listing date ${r.listing_date} from ${r.listing_date_source ?? 'no recorded source'}, nothing from NSE or BSE`)
        .join('\n'),
      type: 'listing-read-silent',
      dedupeKey: fresh.map((r) => r.key).join(','),
    });
    if (!out.sent) {
      logger.warn({ reason: out.reason, slugs: fresh.map((r) => r.slug) }, '[closed-listed] silent listing read alert not sent; retried on the next run');
      return [];
    }
    for (const row of fresh) await alert.claim(row.key);
    return fresh.map((r) => r.slug);
  } catch (e) {
    const cause = (e as { cause?: { message?: string; code?: string } } | null)?.cause;
    logger.warn({ err: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, '[closed-listed] silent listing read check failed');
    return [];
  }
}

export interface ClosedListedWitnessDeps {
  loadSilent?: () => Promise<SilentListingRow[]>;
  alert?: SilentListingAlertDeps;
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
  /** IPOs named in the silent-reader alarm sent on this run. */
  silentReported: string[];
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
  const now = deps.now ?? new Date();
  const result: ClosedListedWitnessResult = { candidates: rows.length, written: [], notFound: [], silentReported: [] };
  if (rows.length === 0) {
    result.silentReported = await reportSilentListingReads(deps, now);
    return result;
  }

  const nseRows = await listOrEmpty('NSE', deps.fetchNse ?? (async () => (await fetchNseEquityMasters()).rows));
  const bseRows = await listOrEmpty('BSE', deps.fetchBse ?? (async () => (await fetchBseScripMaster()).rows));
  const nseIdx = buildNseIndex(nseRows);
  const bseIdx = buildBseIndex(bseRows);
  const repo = deps.fieldSources ?? new FieldSourcesRepository(db, getRedisClient());
  const at = now.toISOString();

  for (const c of rows) {
    const input = { companyName: c.company_name, openDate: c.open_date, closeDate: c.close_date };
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
  result.silentReported = await reportSilentListingReads(deps, now);
  logger.info(result, '[closed-listed] exchange list read');
  return result;
}
