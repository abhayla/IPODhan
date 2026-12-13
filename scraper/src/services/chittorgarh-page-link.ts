/**
 * OD-182 / OD-185, live path (OD-187): give a stored IPO row that holds no Chittorgarh page link its
 * link, from the rows of Chittorgarh's IPO list (report 82). The daily cycle calls this once a day for
 * every status; the manual tool `scripts/link-chittorgarh-page-from-report82.ts` calls the same pass.
 *
 * Why it is not left to the list scraper: that scraper writes the link only while an IPO is UPCOMING
 * or OPEN and matched by it. A row first stored from an exchange, or matched after the issue closed,
 * never got one, and every page-id-keyed reader (issue size, dates, price band, fills) passed it by.
 *
 * Writes identity only: `ipos.verifier_url` (admin hold honoured) and the CG_PAGE_ID source key
 * (OD-85), one transaction per row. No field value is written here.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared';
import { recordSourceKeys } from '@ipodhan/shared/repositories';
import { foldCompanyIdentity } from '@ipodhan/shared/utils/company-identity-fold';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { extractHrefFromAnchor, extractTextFromAnchor } from '../scrapers/chittorgarh-scraper.js';
import { openDateFromRecord } from '../scrapers/chittorgarh-report82-fields.js';
import {
  PAGE_LINK_TOOL, collectReportPages, planPageLinks, windowAgreement,
  type PageLinkDecision, type ReportPage, type StoredRow,
} from './chittorgarh-page-link-plan.js';

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const isoDay = (raw: unknown): string | null => (typeof raw === 'string' ? /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(raw.trim())?.[1] ?? null : null);

export interface PageLinkChange { table: string; rowKey: string; field: string; before: string | null; after: string | null }

/** List rows reduced to pages (name, link, open and close date). */
export function reportPagesOf(records: ReadonlyArray<Record<string, unknown>>): ReportPage[] {
  return collectReportPages(records, { href: extractHrefFromAnchor, text: extractTextFromAnchor, openDate: openDateFromRecord, closeDate: (r) => isoDay(r['~IssueCloseDate']) });
}

/** Every stored row (linked, hidden and non-IPO too: they say which pages are taken or contested). */
export async function loadPageLinkRows(db: Db): Promise<StoredRow[]> {
  const raw = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT i.id::text AS id, i.slug, i.company_name AS "companyName", i.status::text AS status,
             i.open_date::text AS "openDate", i.close_date::text AS "closeDate", i.verifier_url AS "verifierUrl",
             ${scraperWriteBlockSqlColumns()},
             EXISTS (SELECT 1 FROM field_protection_metadata p
                      WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = 'verifierUrl' AND p.is_protected) AS protected,
             (i.offering_type = 'IPO' AND i.hidden_at IS NULL) AS "inScope"
        FROM ipos i
       ORDER BY i.slug`)
  );
  return raw.map((r) => ({
    id: String(r.id),
    slug: String(r.slug),
    companyName: String(r.companyName ?? ''),
    status: String(r.status),
    openDate: r.openDate ? String(r.openDate).slice(0, 10) : null,
    closeDate: r.closeDate ? String(r.closeDate).slice(0, 10) : null,
    verifierUrl: (r.verifierUrl as string | null) ?? null,
    held: Boolean(r.protected) || scraperWriteBlockedRaw(r as never).blocked,
    inScope: Boolean(r.inScope),
  }));
}

export async function loadPageLinkKeys(db: Db): Promise<{ bound: Map<string, string>; rowsWithKey: Set<string> }> {
  const res = rowsOf<{ ipoId: string; value: string | null }>(
    await db.execute(sql`SELECT ipo_id::text AS "ipoId", binding_value AS value FROM ipo_source_keys
      WHERE source = 'CHITTORGARH' AND key_type = 'CG_PAGE_ID'`)
  );
  return {
    bound: new Map(res.filter((r) => r.value).map((r) => [r.value as string, r.ipoId])),
    rowsWithKey: new Set(res.map((r) => r.ipoId)),
  };
}

/** One row, one transaction: re-read under lock, bind the key (refuses a page another row holds), write the link. */
export async function applyPageLink(db: Db, row: StoredRow, page: ReportPage, redis: unknown): Promise<PageLinkChange[] | null> {
  return db.transaction(async (tx) => {
    const cur = rowsOf<{ verifierUrl: string | null; openDate: string | null; closeDate: string | null; status: string; live: boolean }>(
      await tx.execute(sql`SELECT verifier_url AS "verifierUrl", open_date::text AS "openDate", close_date::text AS "closeDate", status::text AS status,
        (offering_type = 'IPO' AND hidden_at IS NULL) AS live FROM ipos WHERE id = ${row.id} FOR UPDATE`)
    )[0];
    if (!cur || !cur.live || cur.verifierUrl || cur.status !== row.status || (cur.openDate ?? '').slice(0, 10) !== row.openDate) return null;
    // The plan was made on the stored window; a window that moved since is planned again on the next run.
    if (!windowAgreement({ openDate: row.openDate, closeDate: cur.closeDate ? cur.closeDate.slice(0, 10) : null }, page)) return null;
    // Same shapes `chittorgarhPageId` accepts: the id may end the URL or be followed by / ? #.
    const taken = rowsOf<{ id: string }>(
      await tx.execute(sql`SELECT id::text AS id FROM ipos WHERE id <> ${row.id} AND verifier_url ~* ${`chittorgarh\\.com/ipo/[^/?#]+/${page.pageId}([/?#]|$)`} LIMIT 1`)
    );
    const ownKey = rowsOf<{ id: string }>(
      await tx.execute(sql`SELECT id::text AS id FROM ipo_source_keys WHERE ipo_id = ${row.id} AND source = 'CHITTORGARH' AND key_type = 'CG_PAGE_ID' LIMIT 1`)
    );
    if (taken.length > 0 || ownKey.length > 0) return null;
    const keys = await recordSourceKeys(
      tx as never,
      row.id,
      [{ source: 'CHITTORGARH', keyType: 'CG_PAGE_ID', keyValue: page.pageId, recordOpenDate: page.openDate }],
      { boundVia: 'NAME', boundBy: PAGE_LINK_TOOL }
    );
    await new IPORepository(tx as never, redis as never).updateDocumentSourceHints(row.id, { verifierUrl: page.url });
    const now = rowsOf<{ verifierUrl: string | null }>(await tx.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE id = ${row.id}`))[0];
    // An admin hold drops the link silently; the key must not stay bound without it.
    if (now?.verifierUrl !== page.url) throw new Error(`page link of ${row.slug} was not stored (held by an admin); nothing written`);
    return [
      { table: 'ipos', rowKey: row.id, field: 'verifier_url', before: cur.verifierUrl, after: page.url },
      ...keys.insertedIds.map((id) => ({ table: 'ipo_source_keys', rowKey: id, field: '(row)', before: null, after: `CHITTORGARH CG_PAGE_ID ${page.pageId}` })),
    ];
  });
}

export interface PageLinkPassDeps {
  db: Db;
  redis: unknown;
  /** Rows of report 82 for every year the caller wants judged. */
  records: ReadonlyArray<Record<string, unknown>>;
  /** False = decide and report only. */
  apply: boolean;
  /** Limits the DECISIONS to these rows; every stored row still counts as an owner or a claimant. */
  onlyIpoIds?: ReadonlySet<string>;
  onDecision?: (d: PageLinkDecision) => void;
  onError?: (d: PageLinkDecision, error: unknown) => void;
}
export interface PageLinkPassResult {
  pages: number;
  storedRows: number;
  decisions: PageLinkDecision[];
  counts: Record<string, number>;
  linked: number;
  /** Rows that changed between the plan and the write (planned again on the next run). */
  changedSinceRead: number;
  failed: number;
  /** Slugs behind `failed` and `linked` (signal-ownership R1: never a bare count). */
  failedSlugs: string[];
  linkedSlugs: string[];
  changes: PageLinkChange[];
}

/** The whole pass: plan every unlinked row against the list, then (when `apply`) write each proven link. */
export async function runPageLinkPass(deps: PageLinkPassDeps): Promise<PageLinkPassResult> {
  const pages = reportPagesOf(deps.records);
  if (pages.length === 0) throw new Error('report 82 gave no usable page; refusing to judge any row against an empty list');
  const rows = await loadPageLinkRows(deps.db);
  const keys = await loadPageLinkKeys(deps.db);
  const only = deps.onlyIpoIds;
  const decisions = planPageLinks(rows, pages, keys.bound, foldCompanyIdentity, keys.rowsWithKey).filter((d) => !only || only.size === 0 || only.has(d.row.id));
  const out: PageLinkPassResult = { pages: pages.length, storedRows: rows.length, decisions, counts: {}, linked: 0, changedSinceRead: 0, failed: 0, failedSlugs: [], linkedSlugs: [], changes: [] };
  for (const d of decisions) {
    out.counts[d.verdict] = (out.counts[d.verdict] ?? 0) + 1;
    deps.onDecision?.(d);
    if (d.verdict !== 'LINK' || !d.page) continue;
    if (!deps.apply) {
      out.changes.push({ table: 'ipos', rowKey: d.row.id, field: 'verifier_url', before: d.row.verifierUrl, after: d.page.url });
      continue;
    }
    try {
      const done = await applyPageLink(deps.db, d.row, d.page, deps.redis);
      if (!done) { out.changedSinceRead++; continue; }
      out.changes.push(...done);
      out.linked++;
      out.linkedSlugs.push(d.row.slug);
    } catch (e) {
      out.failed++;
      out.failedSlugs.push(d.row.slug);
      deps.onError?.(d, e);
    }
  }
  return out;
}
