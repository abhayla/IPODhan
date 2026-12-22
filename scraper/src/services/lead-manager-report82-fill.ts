/**
 * E-cg-report82-lead-manager, live path: the Chittorgarh list scrape runs for UPCOMING and OPEN only, so an SME issue
 * whose lead manager was still blank at close never got it. The daily closed-row reconcile calls this pass with the
 * report 82 it already read: a BLANK lead manager list of an SME IPO that closed inside the window is filled with the
 * name the row's own Chittorgarh page id states. A stored name is never replaced; older closes are left alone
 * (owner, 2026-12-22: blank fill only for IPOs closed in the last month).
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository, IPORepository, getIntermediariesKey } from '@ipodhan/shared';
import { withFetchProvenance } from '@ipodhan/shared/write-path';
import { HeldByAdminError } from '@ipodhan/shared/services/field-hold';
import logger from '../utils/logger.js';
import { sanitizeLeadManagers } from '../utils/validators.js';
import { leftLeadManagerFromRecord } from '../scrapers/chittorgarh-report82-columns.js';
import { chittorgarhPageIdOf } from './issue-size-report82-catch-up.js';
import { REPORT82_CONFIDENCE } from './chittorgarh-issue-type-fill.js';
import { webClaim, CHITTORGARH_REPORT_82_URL } from './write-source-claims.js';

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as never;

/** Page id -> the lead manager list report 82 states; null when two rows of one page name different firms. */
export function leadManagersByPageId(records: ReadonlyArray<Record<string, unknown>>): Map<string, string[] | null> {
  const out = new Map<string, string[] | null>();
  for (const r of records) {
    const href = /href\s*=\s*['"]([^'"]+)['"]/i.exec(String(r.Company ?? ''))?.[1];
    const id = chittorgarhPageIdOf(href);
    const name = leftLeadManagerFromRecord(r);
    const names = name ? sanitizeLeadManagers([name]) : null;
    if (!id || !names) continue;
    const seen = out.get(id);
    if (seen === undefined) out.set(id, names);
    else if (seen !== null && seen.join('|') !== names.join('|')) out.set(id, null);
  }
  return out;
}

interface Row { id: string; slug: string; verifierUrl: string | null }

export interface LeadManagerFillDeps {
  db: Db;
  redis: Redis | null;
  records: ReadonlyArray<Record<string, unknown>>;
  apply: boolean;
  /** IST calendar day, yyyy-mm-dd. */
  today: string;
  /** Required: only issues that closed this many days back or fewer are touched. */
  windowDays: number;
  caller: string;
  /** E1674: rows whose stored link failed the link check are not read or written. Required: a missing set throws. */
  skipSlugs: ReadonlySet<string>;
  onError?: (row: Row, error: unknown) => void;
}

export interface LeadManagerFillResult {
  /** SME IPOs closed inside the window with no lead manager. */
  blank: number;
  /** Of those, the ones report 82 names a firm for. */
  fillable: number;
  written: number;
  writtenSlugs: string[];
  /** Blank rows the report cannot fill (no page id, shared page id, no name, or two names). */
  unfilledSlugs: string[];
  failed: number;
  failedSlugs: string[];
}

const selectCandidates = (today: string, windowDays: number) => sql`
  SELECT i.id::text AS id, i.slug, i.verifier_url AS "verifierUrl"
    FROM ipos i
   WHERE i.offering_type = 'IPO' AND i.segment = 'SME' AND i.hidden_at IS NULL
     AND i.status IN ('CLOSED', 'LISTED')
     AND i.close_date < ${today}::date AND i.close_date >= (${today}::date - ${windowDays}::int)
     AND (i.lead_managers IS NULL OR i.lead_managers::jsonb IN ('[]'::jsonb, 'null'::jsonb))`;

async function fillRow(deps: LeadManagerFillDeps, row: Row, names: string[], pageId: string, readAt: Date): Promise<boolean> {
  const door = 'ipo-repository.update:merge';
  const changed = await deps.db.transaction(async (tx) => {
    // Re-read under the row lock: another writer may have filled it since the candidate read.
    const [cur] = rowsOf<Row>(await tx.execute(sql`${selectCandidates(deps.today, deps.windowDays)} AND i.id = ${row.id} FOR UPDATE`));
    if (!cur || chittorgarhPageIdOf(cur.verifierUrl) !== pageId) return false;
    const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(row.id, { leadManagers: names } as never, {
      honourProtection: { source: deps.caller }, door, claim: webClaim('CHITTORGARH', CHITTORGARH_REPORT_82_URL, readAt),
    });
    if (dropped.length > 0) throw new HeldByAdminError(row.id, dropped);
    const stamped = await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
      ipoId: row.id, tableName: 'ipos', fieldName: 'leadManagers', source: 'CHITTORGARH', confidence: REPORT82_CONFIDENCE,
      previousValue: null, incomingValue: JSON.stringify(names),
      // app-clock-ok: readAt is a lineage note, not an ordering timestamp
      dataLineage: { method: 'CHITTORGARH_REPORT_82', column: 'Left Lead Manager', door, pageId, url: CHITTORGARH_REPORT_82_URL, readAt: readAt.toISOString() },
      updatedBy: deps.caller,
    });
    if (!stamped) throw new Error(`provenance row of ${row.slug} leadManagers was not written; nothing written`);
    return true;
  }).catch((e) => {
    if (e instanceof HeldByAdminError) return false;
    throw e;
  });
  if (changed && deps.redis) {
    const repo = new IPORepository(deps.db, deps.redis);
    await Promise.all([repo.invalidateIpoCache(row.id, row.slug), deps.redis.del(getIntermediariesKey(row.id))]).catch((e) =>
      logger.warn({ slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e) }, 'Lead manager fill: cache invalidation failed (non-fatal)')
    );
  }
  return changed;
}

export async function runLeadManagerFillPass(deps: LeadManagerFillDeps): Promise<LeadManagerFillResult> {
  if (!deps.skipSlugs) throw new Error('lead manager fill: skipSlugs is required');
  if (!Number.isInteger(deps.windowDays) || deps.windowDays <= 0) throw new Error('lead manager fill: windowDays is required (a positive number of days)');
  const readAt = new Date(); // app-clock-ok: the read time of the report, a provenance note only
  const byPage = leadManagersByPageId(deps.records);
  const rows = rowsOf<Row>(await deps.db.execute(sql`${selectCandidates(deps.today, deps.windowDays)} ORDER BY i.slug`));
  // Two stored rows on one page id is an identity problem: neither is filled from it.
  const pageUse = new Map<string, number>();
  for (const r of rowsOf<{ url: string }>(await deps.db.execute(sql`SELECT verifier_url AS url FROM ipos WHERE offering_type = 'IPO' AND hidden_at IS NULL AND verifier_url IS NOT NULL`))) {
    const id = chittorgarhPageIdOf(r.url);
    if (id) pageUse.set(id, (pageUse.get(id) ?? 0) + 1);
  }
  const out: LeadManagerFillResult = { blank: rows.length, fillable: 0, written: 0, writtenSlugs: [], unfilledSlugs: [], failed: 0, failedSlugs: [] };
  await withFetchProvenance({ sourceUrl: CHITTORGARH_REPORT_82_URL, fetchedAt: readAt }, async () => { // app-clock-ok: provenance read time, never ordered against a database time
    for (const row of rows) {
      if (deps.skipSlugs.has(row.slug)) { out.unfilledSlugs.push(row.slug); continue; }
      const pageId = chittorgarhPageIdOf(row.verifierUrl);
      const names = pageId && pageUse.get(pageId) === 1 ? byPage.get(pageId) : null;
      if (!pageId || !names) { out.unfilledSlugs.push(row.slug); continue; }
      out.fillable++;
      if (!deps.apply) continue;
      try {
        if (await fillRow(deps, row, names, pageId, readAt)) { out.written++; out.writtenSlugs.push(row.slug); }
      } catch (e) {
        out.failed++;
        out.failedSlugs.push(row.slug);
        deps.onError?.(row, e);
      }
    }
  });
  return out;
}
