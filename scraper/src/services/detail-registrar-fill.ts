/**
 * A17 / OD-187 / OD-201, live path: fill a BLANK `ipos.registrar` (and, behind `ENABLE_DETAIL_LOT_FILL`, a BLANK
 * `ipos.lot_size`) of a CLOSED or LISTED IPO from what its own Chittorgarh detail page prints. The field walk reads
 * that page for live-window IPOs only (an IPO listed outside the live window is re-asked only by the closed-IPO job),
 * so a value the offer document did not give stayed blank for ever. The daily closed-row reconcile calls this pass.
 * The tool name stays `detail-registrar-fill` so lineage rows already written stay readable.
 *
 * Fill only: a stored value is never replaced (OD-57 puts the document first; Chittorgarh may only fill a blank).
 * An admin-held or write-locked value, a blank another source's provenance owns, and (lot size) a blank a document
 * receipt covers are all kept. One page read serves both fields. Registrar: read through the field walk's own
 * extractor and cleaned by `sanitizeRegistrar`. Lot size: a financial-decision number, so it needs a settled band,
 * one unambiguous anchored value, and the lot x cap check (`lotEconomicsViolation`, spec §1.2 row 4) to pass.
 * At most `MAX_REGISTRAR_PAGE_READS` pages a run.
 *
 * OD-243 (amends OD-236 and OD-184): behind the same flag the page also fills a blank `ipos.face_value` (any row
 * status) and a blank lot size of an UPCOMING or OPEN row, because no DOC, BSE or NSE value exists yet for a live
 * IPO whose price band is out. Same rules: blank only, never replace, the same guards, a face value only if it is
 * a whole rupee from 1 to 10 (OD-260); a later DOC, BSE or NSE value outranks the fill through the normal write door (CHITTORGARH is
 * the last rank for both fields). Registrar stays CLOSED/LISTED only.
 */
import { isEquityFaceValue } from '../utils/fabricated-face-value.js';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository, IPORepository, RegistrarRepository } from '@ipodhan/shared/repositories';
import { resolveRegistrarId } from '@ipodhan/shared/utils/registrar-matcher';
import { HeldByAdminError } from '@ipodhan/shared/services/field-hold';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import logger from '../utils/logger.js';
import type { PageJudge } from './page-link-gate.js';
import { extractFaceValueDecimalFromDetailHtml, extractRegistrarFromDetailHtml } from '../scrapers/chittorgarh-detail-fields.js';
import { sanitizeRegistrar } from '../utils/validators.js';
import { lotEconomicsViolation } from '../utils/data-validation.js';
import { chittorgarhPageIdOf } from './issue-size-report82-catch-up.js';
import { requireSkipSlugs } from './unsafe-link-slugs.js';
import { webClaim } from './write-source-claims.js';

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as unknown as Redis;
/** The detail page is Chittorgarh's own statement; the same trust as its list and band. */
const DETAIL_CONFIDENCE = 60;
export const REGISTRAR_FILL_TOOL = 'detail-registrar-fill';
export const MAX_REGISTRAR_PAGE_READS = 40;
/** After this many page reads fail in a row the pass stops reading: the source is refusing or down. */
export const MAX_REGISTRAR_CONSECUTIVE_FAILURES = 3;
const PAGE_READ_GAP_MS = 1500;
/** Upper bound of a plausible lot, the same bound the live detail extractor uses. */
const MAX_LOT = 100_000;

export type RegistrarVerdict = 'FILL' | 'KEEP_STORED' | 'KEEP_HELD' | 'NO_PAGE_ID' | 'DUPLICATE_PAGE_ID' | 'KEEP_OTHER_SOURCE' | 'PAGE_NO_REGISTRAR' | 'FETCH_FAILED';

export interface RegistrarFillInput {
  stored: string | null;
  held: boolean;
  /**
   * Source of the field's provenance row (null = none). Only ADMIN keeps a fill out: a blank an admin cleared is a
   * person's decision. Another source's row on a BLANK field names a value that is not stored, so it owns nothing
   * (OD-131, OD-201 as amended by OD-223).
   */
  registrarSource: string | null;
  hasPageId: boolean;
  duplicatePageId: boolean;
  /** The registrar the page printed after cleaning; null when it prints none; undefined when the page was not read. */
  page: string | null | undefined | 'FETCH_FAILED';
}

/** The one decision, pure. The pass and any future repair call this, never a copy. */
export function decideRegistrarFill(i: RegistrarFillInput): RegistrarVerdict {
  if (String(i.stored ?? '').trim() !== '') return 'KEEP_STORED';
  if (i.held) return 'KEEP_HELD';
  if (i.registrarSource === 'ADMIN') return 'KEEP_OTHER_SOURCE';
  if (!i.hasPageId) return 'NO_PAGE_ID';
  if (i.duplicatePageId) return 'DUPLICATE_PAGE_ID';
  if (i.page === 'FETCH_FAILED') return 'FETCH_FAILED';
  if (i.page === undefined || i.page === null || i.page.trim() === '') return 'PAGE_NO_REGISTRAR';
  return 'FILL';
}

/** Whether the page must be read for the registrar: a blank, writable registrar with one unshared page id. */
export const isRegistrarCandidate = (i: Omit<RegistrarFillInput, 'page'>): boolean =>
  decideRegistrarFill({ ...i, page: 'x' }) === 'FILL';

export function registrarFromDetailHtml(html: string): string | null {
  return sanitizeRegistrar(extractRegistrarFromDetailHtml(html));
}

export type LotVerdict = 'FILL' | 'KEEP_STORED' | 'KEEP_HELD' | 'KEEP_OTHER_SOURCE' | 'KEEP_DOCUMENT' | 'NO_SEGMENT' | 'NO_PAGE_ID' | 'DUPLICATE_PAGE_ID' | 'NO_BAND' | 'FETCH_FAILED' | 'PAGE_NO_LOT' | 'LOT_ECONOMICS_REFUSED';

export interface LotFillInput {
  stored: number | null;
  held: boolean;
  /** Provenance source of the lot (null = none); only ADMIN keeps a blank lot out, as for the registrar (OD-223). */
  lotSource: string | null;
  /** A document receipt for lot_size exists: the document (rank 1) owns the answer, a blank it left is its decision. */
  documentReceipt: boolean;
  /** OD-201 + OD-236: an SME or MAINBOARD row is filled (the lot x cap window of its own segment still applies); a row with no segment is not. */
  segment: string | null;
  hasPageId: boolean;
  duplicatePageId: boolean;
  /** The settled band cap; the lot is only meaningful against it. */
  priceRangeMax: number | null;
  /** The lot the page printed; null when it prints none or prints conflicting values; undefined when not read. */
  page: number | null | undefined | 'FETCH_FAILED';
  /** True when lot x cap breaks the spec §1.2 row 4 window for the row's segment. */
  economicsViolated: boolean;
}

export function decideLotFill(i: LotFillInput): LotVerdict {
  if (i.stored !== null && i.stored > 0) return 'KEEP_STORED';
  if (i.held) return 'KEEP_HELD';
  if (i.lotSource === 'ADMIN') return 'KEEP_OTHER_SOURCE';
  if (i.documentReceipt) return 'KEEP_DOCUMENT';
  if (i.segment !== 'SME' && i.segment !== 'MAINBOARD') return 'NO_SEGMENT';
  if (!i.hasPageId) return 'NO_PAGE_ID';
  if (i.duplicatePageId) return 'DUPLICATE_PAGE_ID';
  if (i.priceRangeMax === null || !(i.priceRangeMax > 0)) return 'NO_BAND';
  if (i.page === 'FETCH_FAILED') return 'FETCH_FAILED';
  if (i.page === undefined || i.page === null) return 'PAGE_NO_LOT';
  if (i.economicsViolated) return 'LOT_ECONOMICS_REFUSED';
  return 'FILL';
}

/** Whether the page must be read for the lot (everything before the page is judged). */
export const isLotCandidate = (i: Omit<LotFillInput, 'page' | 'economicsViolated'>): boolean =>
  decideLotFill({ ...i, page: 1, economicsViolated: false }) === 'FILL';

export type FaceValueVerdict = 'FILL' | 'KEEP_STORED' | 'KEEP_HELD' | 'KEEP_OTHER_SOURCE' | 'KEEP_DOCUMENT' | 'NO_PAGE_ID' | 'DUPLICATE_PAGE_ID' | 'FETCH_FAILED' | 'PAGE_NO_FACE_VALUE' | 'FACE_VALUE_NOT_ALLOWED';

export interface FaceValueFillInput {
  stored: number | null;
  held: boolean;
  /** Provenance source of the face value (null = none); only ADMIN keeps a blank out (OD-223 reading). */
  faceSource: string | null;
  /** A document receipt for face_value exists: the document (rank 1) owns the answer. */
  documentReceipt: boolean;
  hasPageId: boolean;
  duplicatePageId: boolean;
  /** The face value the page printed; null when it prints none; undefined when not read. */
  page: number | null | undefined | 'FETCH_FAILED';
}

/** OD-243: the one decision for a blank face value, shared by the daily pass and any repair. */
export function decideFaceValueFill(i: FaceValueFillInput): FaceValueVerdict {
  if (i.stored !== null && i.stored > 0) return 'KEEP_STORED';
  if (i.held) return 'KEEP_HELD';
  if (i.faceSource === 'ADMIN') return 'KEEP_OTHER_SOURCE';
  if (i.documentReceipt) return 'KEEP_DOCUMENT';
  if (!i.hasPageId) return 'NO_PAGE_ID';
  if (i.duplicatePageId) return 'DUPLICATE_PAGE_ID';
  if (i.page === 'FETCH_FAILED') return 'FETCH_FAILED';
  if (i.page === undefined || i.page === null) return 'PAGE_NO_FACE_VALUE';
  if (!isEquityFaceValue(i.page)) return 'FACE_VALUE_NOT_ALLOWED';
  return 'FILL';
}

export const isFaceValueCandidate = (i: Omit<FaceValueFillInput, 'page'>): boolean =>
  decideFaceValueFill({ ...i, page: 1 }) === 'FILL';

export type LotReplaceVerdict = 'REPLACE' | 'NOT_STORED' | 'KEEP_IN_WINDOW' | 'KEEP_BAND_UNSETTLED' | 'KEEP_HELD' | 'KEEP_OTHER_SOURCE' | 'KEEP_DOCUMENT' | 'NO_PAGE_ID' | 'DUPLICATE_PAGE_ID' | 'FETCH_FAILED' | 'PAGE_NO_LOT' | 'PAGE_SAME' | 'STILL_OUT_OF_WINDOW';

export interface LotReplaceInput {
  stored: number | null;
  /** True when stored lot x stored cap breaks the SEBI window for the row's segment (false when there is no cap). */
  storedViolates: boolean;
  held: boolean;
  /** Provenance source of the stored lot: only 'CHITTORGARH' or no provenance row at all (OD-217) is ever replaced; any other source is kept. */
  lotSource: string | null;
  /** True when the stored cap equals the stored face value: that band is a mis-filed face value (A25b), so the window test against it proves nothing. */
  capIsFaceValue?: boolean;
  documentReceipt: boolean;
  hasPageId: boolean;
  duplicatePageId: boolean;
  /** The lot the page printed; null when it prints none or conflicting values; undefined when not read. */
  page: number | null | undefined | 'FETCH_FAILED';
  /** True when the page lot x the stored cap breaks the window. */
  pageViolates: boolean;
}

/**
 * OD-207: a lot Chittorgarh itself wrote, which breaks the SEBI window, is replaced by the lot its own detail page
 * prints when that one passes the window. OD-217 adds a lot with NO provenance row (no writer can be named, so nothing
 * backs it). The one decision for the daily pass; nothing else replaces a stored lot.
 */
export function decideLotReplace(i: LotReplaceInput): LotReplaceVerdict {
  if (i.stored === null || !(i.stored > 0)) return 'NOT_STORED';
  if (!i.storedViolates) return 'KEEP_IN_WINDOW';
  if (i.held) return 'KEEP_HELD';
  if (i.lotSource !== 'CHITTORGARH' && i.lotSource !== null) return 'KEEP_OTHER_SOURCE';
  if (i.capIsFaceValue) return 'KEEP_BAND_UNSETTLED';
  if (i.documentReceipt) return 'KEEP_DOCUMENT';
  if (!i.hasPageId) return 'NO_PAGE_ID';
  if (i.duplicatePageId) return 'DUPLICATE_PAGE_ID';
  if (i.page === 'FETCH_FAILED') return 'FETCH_FAILED';
  if (i.page === undefined || i.page === null) return 'PAGE_NO_LOT';
  if (i.page === i.stored) return 'PAGE_SAME';
  if (i.pageViolates) return 'STILL_OUT_OF_WINDOW';
  return 'REPLACE';
}

/** Whether the page must be read to judge a replacement (everything before the page is judged). */
export const isLotReplaceCandidate = (i: Omit<LotReplaceInput, 'page' | 'pageViolates'>): boolean =>
  decideLotReplace({ ...i, page: (i.stored ?? 0) + 1, pageViolates: false }) === 'REPLACE';

const ANCHORED_LOT =/<a[^>]*title="Lot Size"[^>]*>\s*Lot Size\s*<\/a>\s*<\/span>\s*<\/td>\s*<td[^>]*>\s*<span[^>]*>\s*([\d,]+)\s*Shares\s*<\/span>/gi;
/** OD-236: the key-stats list the live page prints today (captured 16 Dec 2026): label and value are sibling spans of one `ipo-stat` item. */
const ANCHORED_LOT_STAT = /<a[^>]*title="Lot Size"[^>]*>\s*Lot Size\s*<\/a>\s*<\/span>\s*<\/span>\s*<span[^>]*class="ipo-stat__value"[^>]*>\s*([\d,]+)\s*Shares\s*<\/span>/gi;

/**
 * The lot size the page prints in its key-details row, nothing looser: only the anchored "Lot Size" label
 * followed by its own value cell. A page with no such row, or with two different values, gives null (a looser
 * match can latch onto a market-maker or FAQ figure). A lot of 1 is the "unknown" placeholder and is refused.
 */
export function lotSizeFromDetailHtml(html: string): number | null {
  const seen = new Set<number>();
  for (const m of [...html.matchAll(ANCHORED_LOT), ...html.matchAll(ANCHORED_LOT_STAT)]) {
    const lot = parseInt(m[1].replace(/,/g, ''), 10);
    if (Number.isFinite(lot) && lot > 1 && lot <= MAX_LOT) seen.add(lot);
    else return null;
  }
  return seen.size === 1 ? [...seen][0] : null;
}

export interface RegistrarFillRow {
  id: string; slug: string; status: string; registrar: string | null; verifierUrl: string | null; protectedField: boolean; registrarSource: string | null;
  lotSize: number | null; priceRangeMax: number | null; faceValue: number | null; segment: string | null; listingExchanges: ('NSE' | 'BSE')[] | null;
  lotSource: string | null; lotProtected: boolean; lotReceipt: boolean;
  faceSource: string | null; faceProtected: boolean; faceReceipt: boolean;
  [lockFact: string]: unknown;
}
export interface RegistrarFillDeps {
  db: Db;
  redis: Redis | null;
  apply: boolean;
  caller: string;
  /** Flag `ENABLE_DETAIL_LOT_FILL`: when set, a blank lot size is filled too. Off: registrar only. */
  fillLotSize?: boolean;
  /** E1674: rows whose stored link failed the link check are not read or written. Required: a missing set throws. */
  skipSlugs: ReadonlySet<string>;
  fetchDetailHtml: (url: string) => Promise<string>;
  /** The page judge (OD-252): a page it refuses gives nothing. */
  pageIsOwn: PageJudge;
  pageGapMs?: number;
  onDecision?: (row: RegistrarFillRow, field: 'registrar' | 'lotSize' | 'faceValue', verdict: RegistrarVerdict | LotVerdict | LotReplaceVerdict | FaceValueVerdict, value: string | number | null) => void;
  onError?: (row: RegistrarFillRow, error: unknown) => void;
}
export interface RegistrarFillResult {
  rows: number; counts: Record<string, number>; pagesRead: number; written: number; writtenSlugs: string[];
  changedSinceRead: number; failed: number; failedSlugs: string[]; readCapReached: boolean; unreadCandidates: number;
  fetchFailed: number; fetchFailedSlugs: string[]; fetchAborted: boolean;
}

const protectedExpr = (field: string) => sql.raw(
  `EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = '${field}' AND p.is_protected)`
);
const selectRow = () => sql`
  SELECT i.id::text AS id, i.slug, i.status::text AS status, i.registrar, i.verifier_url AS "verifierUrl",
         i.lot_size AS "lotSize", i.price_range_max AS "priceRangeMax", i.face_value AS "faceValue", i.segment::text AS segment, i.listing_exchanges AS "listingExchanges",
         ${scraperWriteBlockSqlColumns()},
         fs.source::text AS "registrarSource", fl.source::text AS "lotSource", ff.source::text AS "faceSource",
         ${protectedExpr('registrar')} AS "protectedField", ${protectedExpr('lotSize')} AS "lotProtected", ${protectedExpr('faceValue')} AS "faceProtected",
         EXISTS (SELECT 1 FROM document_field_receipts r JOIN documents d ON d.id = r.document_id WHERE d.ipo_id = i.id AND d.is_active AND r.table_name = 'ipos' AND r.field_name IN ('lot_size', 'lotSize')) AS "lotReceipt",
         EXISTS (SELECT 1 FROM document_field_receipts r JOIN documents d ON d.id = r.document_id WHERE d.ipo_id = i.id AND d.is_active AND r.table_name = 'ipos' AND r.field_name IN ('face_value', 'faceValue')) AS "faceReceipt"
    FROM ipos i
    LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'registrar' AND fs.row_key = ''
    LEFT JOIN field_sources fl ON fl.ipo_id = i.id AND fl.table_name = 'ipos' AND fl.field_name = 'lotSize' AND fl.row_key = ''
    LEFT JOIN field_sources ff ON ff.ipo_id = i.id AND ff.table_name = 'ipos' AND ff.field_name = 'faceValue' AND ff.row_key = ''
   WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL`;

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const locked = (row: RegistrarFillRow) => scraperWriteBlockedRaw(row as never).blocked;
const registrarInput = (row: RegistrarFillRow, duplicate: boolean, page: RegistrarFillInput['page']): RegistrarFillInput => ({
  stored: row.registrar, held: locked(row) || row.protectedField, registrarSource: row.registrarSource,
  hasPageId: !!chittorgarhPageIdOf(row.verifierUrl), duplicatePageId: duplicate, page,
});
const faceInput = (row: RegistrarFillRow, duplicate: boolean, page: FaceValueFillInput['page']): FaceValueFillInput => ({
  stored: num(row.faceValue), held: locked(row) || row.faceProtected, faceSource: row.faceSource, documentReceipt: row.faceReceipt,
  hasPageId: !!chittorgarhPageIdOf(row.verifierUrl), duplicatePageId: duplicate, page,
});
const violates = (row: RegistrarFillRow, lot: number): boolean =>
  lotEconomicsViolation({ lotSize: lot, priceRangeMax: num(row.priceRangeMax), segment: row.segment, listingExchanges: row.listingExchanges, offeringType: 'IPO' }) !== null;
const lotInput = (row: RegistrarFillRow, duplicate: boolean, page: LotFillInput['page']): LotFillInput => ({
  stored: num(row.lotSize), held: locked(row) || row.lotProtected, lotSource: row.lotSource, documentReceipt: row.lotReceipt, segment: row.segment,
  hasPageId: !!chittorgarhPageIdOf(row.verifierUrl), duplicatePageId: duplicate, priceRangeMax: num(row.priceRangeMax), page,
  economicsViolated: typeof page === 'number' ? violates(row, page) : false,
});

const lotReplaceInput = (row: RegistrarFillRow, duplicate: boolean, page: LotReplaceInput['page']): LotReplaceInput => ({
  stored: num(row.lotSize), storedViolates: num(row.lotSize) !== null && violates(row, num(row.lotSize) as number),
  held: locked(row) || row.lotProtected, lotSource: row.lotSource, documentReceipt: row.lotReceipt,
  capIsFaceValue: num(row.priceRangeMax) !== null && num(row.priceRangeMax) === num(row.faceValue),
  hasPageId: !!chittorgarhPageIdOf(row.verifierUrl), duplicatePageId: duplicate, page,
  pageViolates: typeof page === 'number' ? violates(row, page) : false,
});

async function resolveId(db: Db, redis: Redis | null, name: string): Promise<string | null> {
  try {
    const all = await new RegistrarRepository(db, redis ?? NO_CACHE).findAll(false);
    return resolveRegistrarId(name, all.map((r) => ({ id: r.id, name: r.name, shortName: r.shortName })));
  } catch (e) {
    logger.warn({ name, error: e instanceof Error ? e.message : String(e) }, 'Registrar fill: registrarId resolution failed (non-fatal)');
    return null;
  }
}

interface Planned { registrar: string | null; lot: number | null; lotReplace: boolean; faceValue: number | null }

export function registrarFillWriteOptions(caller: string, pageUrl: string | null, readAt: string) {
  return { honourProtection: { source: caller }, door: 'ipo-repository.update:fill' as const, claim: webClaim('CHITTORGARH', pageUrl, readAt) };
}

async function applyRow(deps: RegistrarFillDeps, row: RegistrarFillRow, planned: Planned, pageId: string, readAt: string): Promise<boolean> {
  const registrarId = planned.registrar ? await resolveId(deps.db, deps.redis, planned.registrar) : null;
  const changed = await deps.db.transaction(async (tx) => {
    if (!rowsOf(await tx.execute(sql`SELECT id FROM ipos WHERE id = ${row.id} FOR UPDATE`))[0]) return false;
    await tx.execute(sql`SELECT id FROM field_sources WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND field_name IN ('registrar', 'lotSize', 'faceValue') AND row_key = '' FOR UPDATE`);
    const cur = rowsOf<RegistrarFillRow>(await tx.execute(sql`${selectRow()} AND i.id = ${row.id}`))[0];
    if (!cur || chittorgarhPageIdOf(cur.verifierUrl) !== pageId) return false;
    // Decide again under the row lock; a field that is no longer a FILL drops out of the write.
    const registrar = planned.registrar !== null && decideRegistrarFill(registrarInput(cur, false, planned.registrar)) === 'FILL' ? planned.registrar : null;
    const lotVerdict = planned.lot === null || deps.fillLotSize !== true ? null
      : planned.lotReplace ? decideLotReplace(lotReplaceInput(cur, false, planned.lot)) : decideLotFill(lotInput(cur, false, planned.lot));
    const lot = lotVerdict === 'FILL' || lotVerdict === 'REPLACE' ? planned.lot : null;
    const replacedLot = lot !== null && planned.lotReplace ? num(cur.lotSize) : null;
    const faceValue = planned.faceValue !== null && deps.fillLotSize === true && decideFaceValueFill(faceInput(cur, false, planned.faceValue)) === 'FILL' ? planned.faceValue : null;
    if (registrar === null && lot === null && faceValue === null) return false;
    const patch: Record<string, unknown> = {};
    if (registrar !== null) { patch.registrar = registrar; if (registrarId) patch.registrarId = registrarId; }
    if (lot !== null) patch.lotSize = lot;
    if (faceValue !== null) patch.faceValue = faceValue;
    const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(row.id, patch as never, registrarFillWriteOptions(deps.caller, cur.verifierUrl, readAt));
    if (dropped.length > 0) throw new HeldByAdminError(row.id, dropped);
    const stamp = async (fieldName: string, incoming: string, od: string, previous: string | null = null, method = 'CHITTORGARH_DETAIL_PAGE') => {
      // app-clock-ok: readAt is a lineage note, not an ordering timestamp
      const lineage = { tool: REGISTRAR_FILL_TOOL, caller: deps.caller, od, method, pageId, readAt };
      const stamped = await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
        ipoId: row.id, tableName: 'ipos', fieldName, source: 'CHITTORGARH', confidence: DETAIL_CONFIDENCE,
        previousValue: previous, incomingValue: incoming, dataLineage: lineage, updatedBy: deps.caller,
      });
      if (!stamped) throw new Error(`provenance row of ${row.slug} ${fieldName} was not written; nothing written`);
    };
    if (registrar !== null) await stamp('registrar', registrar, 'OD-187');
    if (lot !== null && replacedLot !== null) await stamp('lotSize', String(lot), cur.lotSource === null ? 'OD-217' : 'OD-207', String(replacedLot), cur.lotSource === null ? 'CHITTORGARH_DETAIL_PAGE_REPLACE_UNTRACKED' : 'CHITTORGARH_DETAIL_PAGE_REPLACE');
    else if (lot !== null) await stamp('lotSize', String(lot), cur.status === 'UPCOMING' || cur.status === 'OPEN' ? 'OD-243' : 'OD-201');
    if (faceValue !== null) await stamp('faceValue', String(faceValue), 'OD-243');
    return true;
  }).catch((e) => {
    if (e instanceof HeldByAdminError) return false;
    throw e;
  });
  if (changed && deps.redis) {
    await new IPORepository(deps.db, deps.redis).invalidateIpoCache(row.id, row.slug).catch((e) =>
      logger.warn({ slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e) }, 'Registrar fill: cache invalidation failed (non-fatal)')
    );
  }
  return changed;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The whole pass: every CLOSED or LISTED row with a blank registrar (or lot, when on), the page read once for the writable ones. */
export async function runRegistrarFillPass(deps: RegistrarFillDeps): Promise<RegistrarFillResult> {
  const skipSlugs = requireSkipSlugs(deps.skipSlugs, 'registrar pass');
  const pageIdCount = new Map<string, number>();
  for (const r of rowsOf<{ verifierUrl: string | null }>(await deps.db.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE verifier_url IS NOT NULL`))) {
    const id = chittorgarhPageIdOf(r.verifierUrl);
    if (id) pageIdCount.set(id, (pageIdCount.get(id) ?? 0) + 1);
  }
  const lotOn = deps.fillLotSize === true;
  const allRows = rowsOf<RegistrarFillRow>(await deps.db.execute(sql`${selectRow()}
    AND ((i.status IN ('CLOSED', 'LISTED')
          AND ((i.registrar IS NULL OR btrim(i.registrar) = '') OR (${lotOn}::boolean AND i.segment IN ('SME', 'MAINBOARD') AND (i.lot_size IS NULL OR i.lot_size <= 0))
               OR (${lotOn}::boolean AND i.lot_size > 0 AND (fl.source::text = 'CHITTORGARH' OR fl.source IS NULL))
               OR (${lotOn}::boolean AND (i.face_value IS NULL OR i.face_value <= 0))))
         OR (i.status IN ('UPCOMING', 'OPEN') AND ${lotOn}::boolean
          AND ((i.segment IN ('SME', 'MAINBOARD') AND (i.lot_size IS NULL OR i.lot_size <= 0)) OR (i.face_value IS NULL OR i.face_value <= 0))))
    ORDER BY i.slug`));
  // OD-207: a stored Chittorgarh lot is a candidate only when it breaks the SEBI window; the SQL cannot judge that.
  const replaceCandidate = (r: RegistrarFillRow) => lotOn && isLotReplaceCandidate(lotReplaceInput(r, false, undefined));
  const live = (r: RegistrarFillRow) => r.status === 'UPCOMING' || r.status === 'OPEN';
  const blankSelected = (r: RegistrarFillRow) => (!live(r) && String(r.registrar ?? '').trim() === '')
    || (lotOn && (r.segment === 'SME' || r.segment === 'MAINBOARD') && !((num(r.lotSize) ?? 0) > 0))
    || (lotOn && !((num(r.faceValue) ?? 0) > 0));
  const rows = allRows.filter((r) => blankSelected(r) || (!live(r) && replaceCandidate(r)));
  // app-clock-ok: a lineage note of when the page was read, never ordered against a database time
  const readAt = new Date().toISOString();
  // The start moves by one row a day, so a read cap cannot pin the same slice of rows every night.
  const dayNumber = Math.floor(Date.now() / 86_400_000); // app-clock-ok: rotation seed, never ordered against a database time
  const shift = rows.length > 0 ? dayNumber % rows.length : 0;
  const rotated = [...rows.slice(shift), ...rows.slice(0, shift)];
  // Replace candidates are a bounded handful of provable violations: read them before blank fills so the shared read cap never starves them.
  // Live IPOs (UPCOMING, OPEN) go first of all: a reader is looking at them now (OD-136).
  const ordered = [...rotated.filter(live), ...rotated.filter((r) => !live(r) && replaceCandidate(r)), ...rotated.filter((r) => !live(r) && !replaceCandidate(r))];
  const out: RegistrarFillResult = {
    rows: rows.length, counts: {}, pagesRead: 0, written: 0, writtenSlugs: [], changedSinceRead: 0, failed: 0, failedSlugs: [],
    readCapReached: false, unreadCandidates: 0, fetchFailed: 0, fetchFailedSlugs: [], fetchAborted: false,
  };
  let consecutiveFailures = 0;
  for (const row of ordered) {
    if (skipSlugs.has(row.slug)) { out.counts.SKIPPED_UNSAFE_LINK = (out.counts.SKIPPED_UNSAFE_LINK ?? 0) + 1; continue; }
    const pageId = chittorgarhPageIdOf(row.verifierUrl);
    const duplicate = !!pageId && (pageIdCount.get(pageId) ?? 0) > 1;
    const wantsRegistrar = !live(row) && isRegistrarCandidate(registrarInput(row, duplicate, undefined));
    const wantsLot = lotOn && (isLotCandidate(lotInput(row, duplicate, undefined)) || (!live(row) && isLotReplaceCandidate(lotReplaceInput(row, duplicate, undefined))));
    const wantsFace = lotOn && isFaceValueCandidate(faceInput(row, duplicate, undefined));
    let html: string | 'FETCH_FAILED' | undefined;
    if (pageId && (wantsRegistrar || wantsLot || wantsFace)) {
      if (out.pagesRead >= MAX_REGISTRAR_PAGE_READS) { out.readCapReached = true; out.unreadCandidates++; continue; }
      if (out.fetchAborted) { out.unreadCandidates++; continue; }
      if (out.pagesRead > 0) await sleep(deps.pageGapMs ?? PAGE_READ_GAP_MS);
      out.pagesRead++;
      try {
        html = await deps.fetchDetailHtml(String(row.verifierUrl));
        consecutiveFailures = 0;
        if (!(await deps.pageIsOwn(row.id, String(row.verifierUrl), html))) {
          out.counts.PAGE_NOT_OWN = (out.counts.PAGE_NOT_OWN ?? 0) + 1;
          continue;
        }
      } catch (e) {
        consecutiveFailures++;
        out.fetchFailed++;
        out.fetchFailedSlugs.push(row.slug);
        if (consecutiveFailures >= MAX_REGISTRAR_CONSECUTIVE_FAILURES) out.fetchAborted = true;
        logger.warn({ slug: row.slug, ipoId: row.id, pageId, source: 'CHITTORGARH', error: e instanceof Error ? e.message : String(e) }, 'Registrar fill: detail page read failed');
        html = 'FETCH_FAILED';
      }
    }
    const count = (field: string, verdict: string) => { const k = `${field}:${verdict}`; out.counts[k] = (out.counts[k] ?? 0) + 1; };
    const planned: Planned = { registrar: null, lot: null, lotReplace: false, faceValue: null };
    if (!live(row) && String(row.registrar ?? '').trim() === '') {
      const page = html === undefined ? undefined : html === 'FETCH_FAILED' ? 'FETCH_FAILED' : registrarFromDetailHtml(html);
      const verdict = decideRegistrarFill(registrarInput(row, duplicate, page));
      count('registrar', verdict);
      if (verdict === 'FILL' && typeof page === 'string') planned.registrar = page;
      deps.onDecision?.(row, 'registrar', verdict, typeof page === 'string' && page !== 'FETCH_FAILED' ? page : null);
    }
    if (lotOn && !live(row) && (num(row.lotSize) ?? 0) > 0 && replaceCandidate(row)) {
      const page = html === undefined ? undefined : html === 'FETCH_FAILED' ? 'FETCH_FAILED' : lotSizeFromDetailHtml(html);
      const verdict = decideLotReplace(lotReplaceInput(row, duplicate, page));
      count('lotReplace', verdict);
      if (verdict === 'REPLACE' && typeof page === 'number') { planned.lot = page; planned.lotReplace = true; }
      if (verdict === 'STILL_OUT_OF_WINDOW' || verdict === 'PAGE_NO_LOT') {
        logger.warn({ slug: row.slug, ipoId: row.id, source: 'CHITTORGARH', storedLot: num(row.lotSize), pageLot: typeof page === 'number' ? page : null, verdict }, 'Lot replace: stored lot still outside the SEBI window (OD-207)');
      }
      deps.onDecision?.(row, 'lotSize', verdict, typeof page === 'number' ? page : null);
    }
    if (lotOn && !((num(row.lotSize) ?? 0) > 0)) {
      const page = html === undefined ? undefined : html === 'FETCH_FAILED' ? 'FETCH_FAILED' : lotSizeFromDetailHtml(html);
      const verdict = decideLotFill(lotInput(row, duplicate, page));
      count('lotSize', verdict);
      if (verdict === 'FILL' && typeof page === 'number') planned.lot = page;
      deps.onDecision?.(row, 'lotSize', verdict, typeof page === 'number' ? page : null);
    }
    if (lotOn && !((num(row.faceValue) ?? 0) > 0)) {
      const page = html === undefined ? undefined : html === 'FETCH_FAILED' ? 'FETCH_FAILED' : extractFaceValueDecimalFromDetailHtml(html);
      const verdict = decideFaceValueFill(faceInput(row, duplicate, page));
      count('faceValue', verdict);
      if (verdict === 'FILL' && typeof page === 'number') planned.faceValue = page;
      deps.onDecision?.(row, 'faceValue', verdict, typeof page === 'number' ? page : null);
    }
    if (!deps.apply || !pageId || (planned.registrar === null && planned.lot === null && planned.faceValue === null)) continue;
    try {
      if (await applyRow(deps, row, planned, pageId, readAt)) { out.written++; out.writtenSlugs.push(row.slug); } else out.changedSinceRead++;
    } catch (e) {
      out.failed++;
      out.failedSlugs.push(row.slug);
      deps.onError?.(row, e);
    }
  }
  return out;
}
