/**
 * OD-388: a withdrawn IPO is marked WITHDRAWN without a person. An issue pulled after bidding drops off both exchange
 * boards, so the board readers never see the withdrawal (Twinkle Papers and Sri Priyanka showed as listed).
 * Rule: services/withdrawal-decision.ts. An admin's status is never touched.
 */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { db } from '@ipodhan/shared/db';
import { FieldSourcesRepository, IPORepository, getRedisClient } from '@ipodhan/shared';
import { hasListingEvidence } from '@ipodhan/shared/utils/ipo-status-ladder';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import logger from '../../utils/logger.js';
import { fetchNseEquityMasters, type NseMasterRow } from '../../scrapers/nse-equity-master.js';
import { fetchBseScripMaster, type BseScripRow } from '../../scrapers/bse-scrip-master.js';
import { fetchChittorgarhDetailHtml } from '../../scrapers/chittorgarh-detail-sector.js';
import { readChittorgarhWithdrawn } from '../../scrapers/chittorgarh-detail-offer.js';
import { listingExistenceVerdict } from '../../services/listing-existence-verdict.js';
import { buildNseIndex, buildBseIndex, existenceInput, nseListIsUp, bseListIsUp, type ExistenceCandidate } from '../../services/listing-existence-match.js';
import { makePageJudge, readListPages, type PageJudge } from '../../services/page-link-gate.js';
import { webClaim, exchangeSiteUrl } from '../../services/write-source-claims.js';
import type { WriteClaim } from '@ipodhan/shared/repositories';
import { recordTouched } from '../../services/touched-ipos-tracker.js';
import { AUTO_WITHDRAWAL_METHOD, mayLiftWithdrawal, mayWithdraw, withdrawalBlocker } from '../../services/withdrawal-decision.js';
import { invalidateIPOCaches } from '../../services/cache-invalidator.js';

export interface WithdrawalCandidate extends ExistenceCandidate {
  id: string;
  status: string;
  verifier_url: string | null;
  listing_price: string | number | null;
  witnesses: unknown;
  /** `data_lineage.method` of the stored status. */
  status_method: string | null;
}

const RECHECK_DAYS_AFTER_CLOSE = 7;

/**
 * Past listing date with no price and no exchange-stated date, plus every status this job wrote itself. Only issues
 * closed within the last 7 IST days (D177): older rows are not re-judged. A LISTED row is never walked back.
 */
const candidatesSql = () => sql`
  SELECT i.id::text AS id, i.slug, i.company_name, i.symbol, i.isin, i.bse_scrip_code, i.segment::text AS segment,
         i.offering_type::text AS offering_type, i.status::text AS status, i.verifier_url,
         to_char(i.open_date, 'YYYY-MM-DD') AS open_date, to_char(i.close_date, 'YYYY-MM-DD') AS close_date,
         to_char(i.listing_date, 'YYYY-MM-DD') AS listing_date, ld.source::text AS listing_date_source, ld.witnesses,
         COALESCE(NULLIF(i.listing_price_historical, 0), lp.listing_price) AS listing_price,
         st.data_lineage->>'method' AS status_method
    FROM ipos i
    LEFT JOIN field_sources ld ON ld.ipo_id = i.id AND ld.table_name = 'ipos' AND ld.field_name = 'listingDate' AND ld.row_key = ''
    LEFT JOIN field_sources st ON st.ipo_id = i.id AND st.table_name = 'ipos' AND st.field_name = 'status' AND st.row_key = ''
    LEFT JOIN listing_performance lp ON lp.ipo_id = i.id
   WHERE i.hidden_at IS NULL AND i.offering_type = 'IPO'
     AND i.close_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - ${sql.raw(String(RECHECK_DAYS_AFTER_CLOSE))}
     AND ((i.status::text IN ('UPCOMING', 'OPEN', 'CLOSED')
           AND i.listing_date < (now() AT TIME ZONE 'Asia/Kolkata')::date
           AND COALESCE(i.listing_price_historical, 0) = 0 AND COALESCE(lp.listing_price, 0) = 0
           AND COALESCE(ld.source::text, '') NOT IN ('NSE', 'BSE'))
       OR (i.status::text = 'WITHDRAWN' AND st.source::text = 'CHITTORGARH' AND st.data_lineage->>'method' = ${AUTO_WITHDRAWAL_METHOD}))
   ORDER BY i.listing_date DESC`;

export interface WithdrawalJobDeps {
  loadCandidates?: () => Promise<WithdrawalCandidate[]>;
  fetchNse?: () => Promise<NseMasterRow[]>;
  fetchBse?: () => Promise<BseScripRow[]>;
  fetchHtml?: (url: string) => Promise<string>;
  pageIsOwn?: PageJudge;
  pageUrlByName?: (companyName: string) => Promise<string | null>;
  /** Returns false when an admin hold keeps the status, or the row's status changed after it was read. */
  writeStatus?: (c: WithdrawalCandidate, status: 'WITHDRAWN' | 'CLOSED', lineage: Record<string, unknown>, claim: WriteClaim) => Promise<boolean>;
  today?: string;
}

export interface WithdrawalJobResult {
  candidates: number;
  withdrawn: string[];
  lifted: string[];
  held: string[];
  failed: string[];
  /** False when an exchange list was not read, so the day's read is not done. */
  listsRead: boolean;
}

const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as Partial<Redis> as Redis;

const isCgPage = (url: string | null): url is string => !!url && url.startsWith('https://www.chittorgarh.com/ipo/');

async function pageUrlFromList(companyName: string): Promise<string | null> {
  const want = normalizeCompanyNameForMatching(companyName);
  const hits = (await readListPages()).filter((p) => normalizeCompanyNameForMatching(p.name) === want);
  return hits.length === 1 ? hits[0].url : null;
}

async function writeStatusToDb(c: WithdrawalCandidate, status: 'WITHDRAWN' | 'CLOSED', lineage: Record<string, unknown>, claim: WriteClaim): Promise<boolean> {
  const written = await db.transaction(async (tx) => {
    // The page and list reads take seconds; a row the listing steps moved meanwhile must not be overwritten.
    const locked: any = await tx.execute(sql`SELECT status::text AS status FROM ipos WHERE id = ${c.id} FOR UPDATE`);
    const current = (locked.rows ?? locked)[0]?.status;
    if (current !== c.status) {
      logger.warn({ slug: c.slug, read: c.status, current }, '[withdrawal] status changed while being read; not written');
      return false;
    }
    const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(c.id, { status }, { honourProtection: { source: 'withdrawal-job' }, door: 'ipo-repository.update:status', claim });
    if (dropped.includes('status')) return false;
    await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
      ipoId: c.id, tableName: 'ipos', fieldName: 'status', source: 'CHITTORGARH',
      previousValue: c.status, previousSource: null, dataLineage: lineage, updatedBy: 'withdrawal-job',
    });
    return true;
  });
  if (written) {
    await invalidateIPOCaches(getRedisClient(), c.id, c.slug);
    recordTouched(c.slug);
  }
  return written;
}

async function listOrEmpty<T>(name: 'NSE' | 'BSE', fetch: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fetch();
  } catch (e) {
    const cause = (e as { cause?: { message?: string; code?: string } } | null)?.cause;
    logger.warn({ exchange: name, err: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, '[withdrawal] exchange list unavailable');
    return [];
  }
}

export async function runWithdrawalJob(deps: WithdrawalJobDeps = {}): Promise<WithdrawalJobResult> {
  const loadCandidates = deps.loadCandidates ?? (async () => {
    const res: any = await db.execute(candidatesSql());
    return (res.rows ?? res) as WithdrawalCandidate[];
  });
  const rows = await loadCandidates();
  const result: WithdrawalJobResult = { candidates: rows.length, withdrawn: [], lifted: [], held: [], failed: [], listsRead: true };
  if (rows.length === 0) {
    logger.info({ ...result }, '[withdrawal] read complete: no IPO to judge');
    return result;
  }

  const nseRows = await listOrEmpty('NSE', deps.fetchNse ?? (async () => (await fetchNseEquityMasters()).rows));
  const bseRows = await listOrEmpty('BSE', deps.fetchBse ?? (async () => (await fetchBseScripMaster()).rows));
  const up = { nseUp: nseListIsUp(nseRows), bseUp: bseListIsUp(bseRows) };
  result.listsRead = up.nseUp && up.bseUp;
  const nseIdx = buildNseIndex(nseRows);
  const bseIdx = buildBseIndex(bseRows);
  const today = deps.today ?? istDayIso(new Date());
  const fetchHtml = deps.fetchHtml ?? fetchChittorgarhDetailHtml;
  const pageIsOwn = deps.pageIsOwn ?? makePageJudge(db as never);
  const pageUrlByName = deps.pageUrlByName ?? pageUrlFromList;
  const writeStatus = deps.writeStatus ?? writeStatusToDb;

  for (const c of rows) {
    try {
      const input = existenceInput(c, nseRows, nseIdx, bseIdx, up);
      const { verdict } = listingExistenceVerdict(input);
      if (c.status === 'WITHDRAWN') {
        if (!mayLiftWithdrawal(c.status_method, verdict)) continue;
        // CLOSED, not LISTED: the closed-listed read and the status updater move it on the exchange record.
        const exchange = input.nse ? 'NSE' : 'BSE';
        if (await writeStatus(c, 'CLOSED', { method: 'cg-auto-withdrawal-lifted', verdict, exchange }, webClaim(exchange, exchangeSiteUrl(exchange), new Date()))) {
          logger.warn({ slug: c.slug, verdict }, '[withdrawal] automatic withdrawal lifted: an exchange list holds the issue');
          result.lifted.push(c.slug);
        } else result.held.push(c.slug);
        continue;
      }
      const facts = {
        listingDate: c.listing_date,
        today,
        hasListingEvidence: hasListingEvidence({
          listingDate: c.listing_date, listingDateSource: c.listing_date_source, listingDateWitnesses: c.witnesses,
          listingPrice: c.listing_price, openDate: c.open_date, closeDate: c.close_date, status: c.status, today,
        }),
        ...up,
        verdict,
      };
      if (withdrawalBlocker(facts) !== null) continue;
      const url = isCgPage(c.verifier_url) ? c.verifier_url : await pageUrlByName(c.company_name);
      if (!url) continue;
      const html = await fetchHtml(url);
      if (!(await pageIsOwn(c.id, url, html))) continue;
      const pageWithdrawn = readChittorgarhWithdrawn(html);
      if (!mayWithdraw({ ...facts, pageWithdrawn })) continue;
      const lineage = { method: AUTO_WITHDRAWAL_METHOD, page: url, pageWithdrawn, listingDate: c.listing_date, today, nseRows: nseRows.length, bseRows: bseRows.length, verdict };
      if (await writeStatus(c, 'WITHDRAWN', lineage, webClaim('CHITTORGARH', url, new Date()))) {
        logger.warn({ slug: c.slug, ...lineage }, '[withdrawal] status set to WITHDRAWN');
        result.withdrawn.push(c.slug);
      } else result.held.push(c.slug);
    } catch (e) {
      const cause = (e as { cause?: { message?: string; code?: string } } | null)?.cause;
      logger.warn({ slug: c.slug, err: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, '[withdrawal] row not judged');
      result.failed.push(c.slug);
    }
  }
  logger.info({ ...result, nseUp: up.nseUp, bseUp: up.bseUp }, '[withdrawal] read complete');
  return result;
}
