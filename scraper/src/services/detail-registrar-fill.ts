/**
 * A17 / OD-187, live path: fill a BLANK `ipos.registrar` of a CLOSED or LISTED IPO from the registrar its own
 * Chittorgarh detail page prints. The field walk reads that page for live IPOs only (an IPO listed outside the
 * live window is re-asked only by the closed-IPO job), so a registrar the offer document did not give stayed blank
 * for ever (8 LISTED rows on staging, 14 Dec 2026). The daily closed-row reconcile calls this pass.
 *
 * Fill only: a stored registrar is never replaced (OD-57 puts the document first; Chittorgarh may only fill a
 * blank). An admin-held or write-locked value is kept. The page is read through the extractor the field walk uses
 * (`extractRegistrarFromDetailHtml`) and cleaned by `sanitizeRegistrar`, the same as the scraper's own writes.
 * At most `MAX_REGISTRAR_PAGE_READS` pages a run, so a night reads a few dozen.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository, IPORepository, RegistrarRepository } from '@ipodhan/shared/repositories';
import { resolveRegistrarId } from '@ipodhan/shared/utils/registrar-matcher';
import { HeldByAdminError } from '@ipodhan/shared/services/field-hold';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import logger from '../utils/logger.js';
import { extractRegistrarFromDetailHtml } from '../scrapers/chittorgarh-detail-fields.js';
import { sanitizeRegistrar } from '../utils/validators.js';
import { chittorgarhPageIdOf } from './issue-size-report82-catch-up.js';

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

export type RegistrarVerdict = 'FILL' | 'KEEP_STORED' | 'KEEP_HELD' | 'NO_PAGE_ID' | 'DUPLICATE_PAGE_ID' | 'KEEP_OTHER_SOURCE' | 'PAGE_NO_REGISTRAR' | 'FETCH_FAILED';

export interface RegistrarFillInput {
  stored: string | null;
  held: boolean;
  /** A provenance row of another source already exists for the (blank) registrar: its owner decides, never this fill. */
  otherSourceTracked: boolean;
  hasPageId: boolean;
  duplicatePageId: boolean;
  /** The registrar the page printed after cleaning; null when it prints none; undefined when the page was not read. */
  page: string | null | undefined | 'FETCH_FAILED';
}

/** The one decision, pure. The pass and any future repair call this, never a copy. */
export function decideRegistrarFill(i: RegistrarFillInput): RegistrarVerdict {
  if (String(i.stored ?? '').trim() !== '') return 'KEEP_STORED';
  if (i.held) return 'KEEP_HELD';
  if (i.otherSourceTracked) return 'KEEP_OTHER_SOURCE';
  if (!i.hasPageId) return 'NO_PAGE_ID';
  if (i.duplicatePageId) return 'DUPLICATE_PAGE_ID';
  if (i.page === 'FETCH_FAILED') return 'FETCH_FAILED';
  if (i.page === undefined || i.page === null || i.page.trim() === '') return 'PAGE_NO_REGISTRAR';
  return 'FILL';
}

/** Whether the page must be read: a blank, writable registrar with one unshared page id. */
export const isRegistrarCandidate = (i: Omit<RegistrarFillInput, 'page'>): boolean =>
  decideRegistrarFill({ ...i, page: 'x' }) === 'FILL';

export function registrarFromDetailHtml(html: string): string | null {
  return sanitizeRegistrar(extractRegistrarFromDetailHtml(html));
}

export interface RegistrarFillRow {
  id: string; slug: string; status: string; registrar: string | null; verifierUrl: string | null; protectedField: boolean; registrarSource: string | null;
  [lockFact: string]: unknown;
}
export interface RegistrarFillDeps {
  db: Db;
  redis: Redis | null;
  apply: boolean;
  caller: string;
  fetchDetailHtml: (url: string) => Promise<string>;
  pageGapMs?: number;
  onDecision?: (row: RegistrarFillRow, verdict: RegistrarVerdict, registrar: string | null) => void;
  onError?: (row: RegistrarFillRow, error: unknown) => void;
}
export interface RegistrarFillResult {
  rows: number; counts: Record<string, number>; pagesRead: number; written: number; writtenSlugs: string[];
  changedSinceRead: number; failed: number; failedSlugs: string[]; readCapReached: boolean; unreadCandidates: number;
  fetchFailed: number; fetchFailedSlugs: string[]; fetchAborted: boolean;
}

const selectRow = () => sql`
  SELECT i.id::text AS id, i.slug, i.status::text AS status, i.registrar, i.verifier_url AS "verifierUrl",
         ${scraperWriteBlockSqlColumns()},
         fs.source::text AS "registrarSource",
         EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = 'registrar' AND p.is_protected) AS "protectedField"
    FROM ipos i
    LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'registrar' AND fs.row_key = ''
   WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL`;

const heldOf = (row: RegistrarFillRow) => scraperWriteBlockedRaw(row as never).blocked || row.protectedField;
const inputOf = (row: RegistrarFillRow, duplicate: boolean, page: RegistrarFillInput['page']): RegistrarFillInput => ({
  stored: row.registrar, held: heldOf(row), otherSourceTracked: !!row.registrarSource && row.registrarSource !== 'CHITTORGARH', hasPageId: !!chittorgarhPageIdOf(row.verifierUrl), duplicatePageId: duplicate, page,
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

async function applyRow(deps: RegistrarFillDeps, row: RegistrarFillRow, registrar: string, pageId: string, readAt: string): Promise<boolean> {
  const registrarId = await resolveId(deps.db, deps.redis, registrar);
  const changed = await deps.db.transaction(async (tx) => {
    if (!rowsOf(await tx.execute(sql`SELECT id FROM ipos WHERE id = ${row.id} FOR UPDATE`))[0]) return false;
    await tx.execute(sql`SELECT id FROM field_sources WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND field_name = 'registrar' AND row_key = '' FOR UPDATE`);
    const cur = rowsOf<RegistrarFillRow>(await tx.execute(sql`${selectRow()} AND i.id = ${row.id}`))[0];
    if (!cur || chittorgarhPageIdOf(cur.verifierUrl) !== pageId) return false;
    if (decideRegistrarFill(inputOf(cur, false, registrar)) !== 'FILL') return false;
    const patch = registrarId ? { registrar, registrarId } : { registrar };
    const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(row.id, patch as never, { honourProtection: { source: deps.caller } });
    if (dropped.length > 0) throw new HeldByAdminError(row.id, dropped);
    // app-clock-ok: readAt is a lineage note, not an ordering timestamp
    const lineage = { tool: REGISTRAR_FILL_TOOL, caller: deps.caller, od: 'OD-187', method: 'CHITTORGARH_DETAIL_PAGE', pageId, readAt };
    const stamped = await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
      ipoId: row.id, tableName: 'ipos', fieldName: 'registrar', source: 'CHITTORGARH', confidence: DETAIL_CONFIDENCE,
      previousValue: null, incomingValue: registrar, dataLineage: lineage, updatedBy: deps.caller,
    });
    if (!stamped) throw new Error(`provenance row of ${row.slug} registrar was not written; nothing written`);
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

/** The whole pass: every CLOSED or LISTED row with a blank registrar, page read only for the writable ones. */
export async function runRegistrarFillPass(deps: RegistrarFillDeps): Promise<RegistrarFillResult> {
  const pageIdCount = new Map<string, number>();
  for (const r of rowsOf<{ verifierUrl: string | null }>(await deps.db.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE verifier_url IS NOT NULL`))) {
    const id = chittorgarhPageIdOf(r.verifierUrl);
    if (id) pageIdCount.set(id, (pageIdCount.get(id) ?? 0) + 1);
  }
  const rows = rowsOf<RegistrarFillRow>(await deps.db.execute(sql`${selectRow()}
    AND i.status IN ('CLOSED', 'LISTED') AND (i.registrar IS NULL OR btrim(i.registrar) = '') ORDER BY i.slug`));
  // app-clock-ok: a lineage note of when the page was read, never ordered against a database time
  const readAt = new Date().toISOString();
  // The start moves by one row a day, so a read cap cannot pin the same slice of rows every night.
  const dayNumber = Math.floor(Date.now() / 86_400_000); // app-clock-ok: rotation seed, never ordered against a database time
  const shift = rows.length > 0 ? dayNumber % rows.length : 0;
  const ordered = [...rows.slice(shift), ...rows.slice(0, shift)];
  const out: RegistrarFillResult = {
    rows: rows.length, counts: {}, pagesRead: 0, written: 0, writtenSlugs: [], changedSinceRead: 0, failed: 0, failedSlugs: [],
    readCapReached: false, unreadCandidates: 0, fetchFailed: 0, fetchFailedSlugs: [], fetchAborted: false,
  };
  let consecutiveFailures = 0;
  for (const row of ordered) {
    const pageId = chittorgarhPageIdOf(row.verifierUrl);
    const duplicate = !!pageId && (pageIdCount.get(pageId) ?? 0) > 1;
    let page: RegistrarFillInput['page'];
    if (pageId && isRegistrarCandidate(inputOf(row, duplicate, undefined))) {
      if (out.pagesRead >= MAX_REGISTRAR_PAGE_READS) { out.readCapReached = true; out.unreadCandidates++; continue; }
      if (out.fetchAborted) { out.unreadCandidates++; continue; }
      if (out.pagesRead > 0) await sleep(deps.pageGapMs ?? PAGE_READ_GAP_MS);
      out.pagesRead++;
      try {
        page = registrarFromDetailHtml(await deps.fetchDetailHtml(String(row.verifierUrl)));
        consecutiveFailures = 0;
      } catch (e) {
        consecutiveFailures++;
        out.fetchFailed++;
        out.fetchFailedSlugs.push(row.slug);
        if (consecutiveFailures >= MAX_REGISTRAR_CONSECUTIVE_FAILURES) out.fetchAborted = true;
        logger.warn({ slug: row.slug, ipoId: row.id, pageId, source: 'CHITTORGARH', error: e instanceof Error ? e.message : String(e) }, 'Registrar fill: detail page read failed');
        page = 'FETCH_FAILED';
      }
    }
    const verdict = decideRegistrarFill(inputOf(row, duplicate, page));
    out.counts[verdict] = (out.counts[verdict] ?? 0) + 1;
    deps.onDecision?.(row, verdict, typeof page === 'string' && page !== 'FETCH_FAILED' ? page : null);
    if (verdict !== 'FILL' || !pageId || !deps.apply || typeof page !== 'string') continue;
    try {
      if (await applyRow(deps, row, page, pageId, readAt)) { out.written++; out.writtenSlugs.push(row.slug); } else out.changedSinceRead++;
    } catch (e) {
      out.failed++;
      out.failedSlugs.push(row.slug);
      deps.onError?.(row, e);
    }
  }
  return out;
}
