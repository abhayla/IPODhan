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
import { planLinkedPageChecks, type LinkedPageDecision } from './linked-page-check.js';
import { judgeLinkedChecks, scorePageOf, subjectOf } from './page-link-judge.js';
import { loadIdentityRules } from './identity-db.js';
import { pickLink, type IdentityRules } from '@ipodhan/shared/write-path';
import { planMissingRows, type MissingRowDecision } from './missing-row-plan.js';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared';
import { recordSourceKeys } from '@ipodhan/shared/repositories';
import { CREDIBLE_SOURCES } from './timetable-dates-report82-catch-up.js';
import { foldListIdentity } from './list-name-fold.js';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { extractHrefFromAnchor, extractTextFromAnchor } from '../scrapers/chittorgarh-scraper.js';
import { openDateFromRecord } from '../scrapers/chittorgarh-report82-fields.js';
import { recordDocumentSourceHints } from './data-persister.js';
import {
  PAGE_LINK_TOOL, OD211_STATUSES, collectReportPages, planPageLinks, windowAgreement,
  type PageLinkDecision, type ReportPage, type StoredRow,
} from './chittorgarh-page-link-plan.js';

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const isoDay = (raw: unknown): string | null => (typeof raw === 'string' ? /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(raw.trim())?.[1] ?? null : null);

export interface PageLinkChange { table: string; rowKey: string; field: string; before: string | null; after: string | null }

function scoreExtrasOf(r: Record<string, unknown>): Pick<ReportPage, 'altName' | 'listingDate' | 'issueSize'> {
  const alt = typeof r['~compare_name'] === 'string' ? r['~compare_name'].replace(/\s+IPO\s*$/i, '').trim() : '';
  const listing = isoDay(r['~ListingDate']);
  const crore = Number(r['Issue Amount (Rs.cr.)']);
  return { ...(alt ? { altName: alt } : {}), ...(listing ? { listingDate: listing } : {}), ...(Number.isFinite(crore) && crore > 0 ? { issueSize: Math.round(crore * 1e7) } : {}) };
}

/** List rows reduced to pages (name, link, open and close date). */
export function reportPagesOf(records: ReadonlyArray<Record<string, unknown>>): ReportPage[] {
  return collectReportPages(records, { href: extractHrefFromAnchor, text: extractTextFromAnchor, openDate: openDateFromRecord, closeDate: (r) => isoDay(r['~IssueCloseDate']), isin: (r) => (typeof r['~isin'] === 'string' ? r['~isin'] : null), extra: scoreExtrasOf });
}

/** Every stored row (linked, hidden and non-IPO too: they say which pages are taken or contested). */
export async function loadPageLinkRows(db: Db): Promise<StoredRow[]> {
  const raw = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT i.id::text AS id, i.slug, i.company_name AS "companyName", i.status::text AS status,
             i.open_date::text AS "openDate", i.close_date::text AS "closeDate", i.verifier_url AS "verifierUrl", i.isin AS isin,
             i.listing_date::text AS "listingDate", i.segment::text AS segment, i.issue_size::float8 AS "issueSize",
             ${scraperWriteBlockSqlColumns()},
             EXISTS (SELECT 1 FROM field_protection_metadata p
                      WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = 'verifierUrl' AND p.is_protected) AS protected,
             (i.offering_type = 'IPO' AND i.hidden_at IS NULL) AS "inScope",
             ${openDateUnwitnessedSql(sql`i.id`)} AS "openDateUnwitnessed"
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
    isin: (r.isin as string | null) ?? null,
    listingDate: r.listingDate ? String(r.listingDate).slice(0, 10) : null,
    segment: (r.segment as string | null) ?? null,
    issueSize: typeof r.issueSize === 'number' ? r.issueSize : null,
    held: Boolean(r.protected) || scraperWriteBlockedRaw(r as never).blocked,
    inScope: Boolean(r.inScope),
    openDateUnwitnessed: Boolean(r.openDateUnwitnessed),
  }));
}

/** OD-211: no BSE, NSE or document row or witness for this IPO's open date (the same sources the dates step trusts). */
function openDateUnwitnessedSql(ipoId: ReturnType<typeof sql>) {
  const list = sql.join(CREDIBLE_SOURCES.map((c) => sql`${c}`), sql`, `);
  return sql`NOT EXISTS (SELECT 1 FROM field_sources f WHERE f.ipo_id = ${ipoId} AND f.table_name = 'ipos' AND f.field_name = 'openDate' AND f.row_key = ''
      AND (f.source::text IN (${list}) OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.witnesses::jsonb) = 'array' THEN f.witnesses::jsonb ELSE '[]'::jsonb END) w WHERE w->>'source' IN (${list}))))`;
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

/** Stands in for the cache client inside the transaction, where nothing may be dropped yet. */
const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as never;

/** Thrown inside the transaction to undo the key when the link itself was refused or dropped. */
class LinkNotStored extends Error {}

/**
 * One row, one transaction: re-read under lock, bind the key (refuses a page another row holds), write
 * the link through the shared hint writer (https chittorgarh.com only; admin hold honoured). A link
 * that the writer refused or an admin hold dropped undoes the key and returns null: not an error.
 */
export async function applyPageLink(db: Db, row: StoredRow, page: ReportPage, redis: Redis | null, boundBy: string = PAGE_LINK_TOOL): Promise<PageLinkChange[] | null> {
  let changes: PageLinkChange[] | null;
  try {
    changes = await applyPageLinkTx(db, row, page, boundBy);
  } catch (e) {
    if (e instanceof LinkNotStored) return null;
    throw e;
  }
  // After the commit, never inside it: a reader could re-cache the old row before the commit lands.
  if (changes && redis) {
    await new IPORepository(db, redis).invalidateIpoCache(row.id, row.slug);
    // The detail page's own key is not in that set; a cache failure never fails the committed write.
    await redis.del(`ipo:detail:${row.slug}`).catch(() => undefined);
  }
  return changes;
}

async function applyPageLinkTx(db: Db, row: StoredRow, page: ReportPage, boundBy: string): Promise<PageLinkChange[] | null> {
  return db.transaction(async (tx) => {
    const cur = rowsOf<{ verifierUrl: string | null; openDate: string | null; closeDate: string | null; status: string; live: boolean }>(
      await tx.execute(sql`SELECT verifier_url AS "verifierUrl", open_date::text AS "openDate", close_date::text AS "closeDate", status::text AS status,
        (offering_type = 'IPO' AND hidden_at IS NULL) AS live FROM ipos WHERE id = ${row.id} FOR UPDATE`)
    )[0];
    if (!cur || !cur.live || cur.verifierUrl || cur.status !== row.status || (cur.openDate ?? '').slice(0, 10) !== row.openDate) return null;
    // The plan was made on the stored window; a window that moved since is planned again on the next run.
    if (!windowAgreement({ openDate: row.openDate, closeDate: cur.closeDate ? cur.closeDate.slice(0, 10) : null }, page)) {
      // OD-211: the plan linked past a differing open date; re-prove its three facts under the row lock.
      const od211 = row.openDateUnwitnessed === true && OD211_STATUSES.includes(cur.status) && !!page.closeDate && (cur.closeDate ?? '').slice(0, 10) === page.closeDate;
      const stillUnwitnessed = od211 && Boolean(rowsOf<{ u: boolean }>(await tx.execute(sql`SELECT ${openDateUnwitnessedSql(sql`${row.id}::uuid`)} AS u`))[0]?.u);
      if (!stillUnwitnessed) return null;
    }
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
      { boundVia: 'NAME', boundBy }
    );
    // No cache client inside the transaction: the cache is dropped once, after the commit.
    await recordDocumentSourceHints(new IPORepository(tx, NO_CACHE), row.id, { verifierUrl: page.url });
    const now = rowsOf<{ verifierUrl: string | null }>(await tx.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE id = ${row.id}`))[0];
    // A refused link (not https chittorgarh.com) or an admin hold placed since the plan: the key must not stay bound without it.
    if (now?.verifierUrl !== page.url) throw new LinkNotStored(row.slug);
    return [
      { table: 'ipos', rowKey: row.id, field: 'verifier_url', before: cur.verifierUrl, after: page.url },
      ...keys.insertedIds.map((id) => ({ table: 'ipo_source_keys', rowKey: id, field: '(row)', before: null, after: `CHITTORGARH CG_PAGE_ID ${page.pageId}` })),
    ];
  });
}

export interface PageLinkPassDeps {
  db: Db;
  redis: Redis | null;
  /** Rows of report 82 for every year the caller wants judged. */
  records: ReadonlyArray<Record<string, unknown>>;
  /** False = decide and report only. */
  apply: boolean;
  /** Who binds the page id in `ipo_source_keys.bound_by` (the hand-run tool by default). */
  boundBy?: string;
  /** Limits the DECISIONS to these rows; every stored row still counts as an owner or a claimant. */
  onlyIpoIds?: ReadonlySet<string>;
  onDecision?: (d: PageLinkDecision) => void;
  onError?: (d: PageLinkDecision, error: unknown) => void;
  /** OD-252: reads a linked page the list no longer holds, to judge it. */
  fetchDetailHtml?: (url: string) => Promise<string>;
  /** An IST calendar day; with it the pass also names the list pages that have no stored row. */
  today?: string;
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
  /** List pages with no stored row (read only; empty when the caller gave no `today`). */
  missing: MissingRowDecision[];
  /** Rows that already carry a link, checked against the list (detection only). */
  linkedChecks: LinkedPageDecision[];
  /** OD-250 in shadow: where the score disagrees with today's exact-name rule. Read and logged, never acted on. */
  scoreShadow?: ScoreShadow;
}

export interface ScoreShadow {
  compared: number;
  agree: number;
  differ: Array<{ slug: string; today: string; score: string }>;
}

export function scoreShadowOf(decisions: readonly PageLinkDecision[], pages: readonly ReportPage[], rules: IdentityRules): ScoreShadow {
  const scored = pages.map((p) => ({ ...scorePageOf(p), pageId: p.pageId }));
  const out: ScoreShadow = { compared: 0, agree: 0, differ: [] };
  for (const d of decisions) {
    const pick = pickLink(subjectOf(d.row), scored, rules);
    const today = d.verdict === 'LINK' && d.page ? `LINK ${d.page.pageId}` : 'NO_LINK';
    const byScore = pick.verdict === 'LINK' ? `LINK ${pick.page.pageId}` : 'NO_LINK';
    out.compared++;
    if (today === byScore) out.agree++;
    else out.differ.push({ slug: d.row.slug, today: today === 'NO_LINK' ? d.verdict : today, score: pick.verdict === 'LINK' ? `${byScore} (score ${pick.score}, next ${pick.runnerUp})` : pick.verdict === 'HELD' ? `HELD ${pick.reason} (score ${pick.score}, next ${pick.runnerUp})` : pick.verdict });
  }
  return out;
}

/** The whole pass: plan every unlinked row against the list, then (when `apply`) write each proven link. */
export async function runPageLinkPass(deps: PageLinkPassDeps): Promise<PageLinkPassResult> {
  const pages = reportPagesOf(deps.records);
  if (pages.length === 0) throw new Error('report 82 gave no usable page; refusing to judge any row against an empty list');
  const rows = await loadPageLinkRows(deps.db);
  const keys = await loadPageLinkKeys(deps.db);
  const only = deps.onlyIpoIds;
  const decisions = planPageLinks(rows, pages, keys.bound, foldListIdentity, keys.rowsWithKey).filter((d) => !only || only.size === 0 || only.has(d.row.id));
  const out: PageLinkPassResult = { pages: pages.length, storedRows: rows.length, decisions, counts: {}, linked: 0, changedSinceRead: 0, failed: 0, failedSlugs: [], linkedSlugs: [], changes: [], missing: deps.today ? planMissingRows(rows, pages, foldListIdentity, deps.today) : [], linkedChecks: [] };
  out.linkedChecks = await judgeLinkedChecks({ db: deps.db, checks: planLinkedPageChecks(rows, pages, foldListIdentity), pages, apply: deps.apply, fetchDetailHtml: deps.fetchDetailHtml });
  out.scoreShadow = scoreShadowOf(decisions, pages, await loadIdentityRules(deps.db));
  for (const d of decisions) {
    out.counts[d.verdict] = (out.counts[d.verdict] ?? 0) + 1;
    deps.onDecision?.(d);
    if (d.verdict !== 'LINK' || !d.page) continue;
    if (!deps.apply) {
      out.changes.push({ table: 'ipos', rowKey: d.row.id, field: 'verifier_url', before: d.row.verifierUrl, after: d.page.url });
      continue;
    }
    try {
      const done = await applyPageLink(deps.db, d.row, d.page, deps.redis, deps.boundBy);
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
