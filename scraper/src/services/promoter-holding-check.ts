/**
 * OD-308: a stored promoter holding the documents have not proven is kept only when Chittorgarh's figure for the same
 * column is within 0.5 points. Chittorgarh's figure is never shown or stored as ours. Runs in every slot: it decides
 * only whether to keep our own figure.
 */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { FieldSourcesRepository } from '@ipodhan/shared/repositories';
import type * as schema from '@ipodhan/shared/db/schema';
import {
  holdingMarkFor,
  isHoldingProven,
  type HoldingCheckMark,
} from '@ipodhan/shared/utils/promoter-holding-check';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { readChittorgarhFinancialData } from '../scrapers/chittorgarh-detail-financials.js';
import { readChittorgarhIssuerPageName } from '../scrapers/chittorgarh-detail-issuer-contact.js';

export const HOLDING_TOLERANCE_POINTS = 0.5;
export const HOLDING_MAX_TRIES = 3;
export const HOLDING_PAGES_PER_CYCLE = 25;
export const HOLDING_RETRY_SECONDS = 6 * 60 * 60;

export const HOLDING_COLUMNS = ['promoterHoldingPreIssue', 'promoterHoldingPostIssue'] as const;
export type HoldingColumn = (typeof HOLDING_COLUMNS)[number];

export interface StoredHolding {
  value: string | null;
  source: string | null;
  lineage: unknown;
}

export interface HoldingCandidate {
  ipoId: string;
  slug: string;
  companyName: string;
  verifierUrl: string | null;
  openDate: string | null;
  columns: Record<HoldingColumn, StoredHolding>;
}

/** Columns still waiting for a verdict: stored, unproven, not an admin's, not already judged on this value. */
export function pendingHoldingColumns(c: HoldingCandidate): HoldingColumn[] {
  return HOLDING_COLUMNS.filter((column) => {
    const s = c.columns[column];
    if (s.value === null || s.source === 'ADMIN' || isHoldingProven(s.lineage)) return false;
    const mark = holdingMarkFor(s.lineage, s.value);
    return !mark || mark.verdict === 'PENDING';
  });
}

/**
 * Pure. `page` is Chittorgarh's two figures, or null when its page could not be found. An unproven holding before
 * the issue decides both columns (one table gave both); a holding after the issue left alone is compared with its own.
 */
export function decideHoldingCheck(
  c: HoldingCandidate,
  page: { url: string; figures: Partial<Record<HoldingColumn, number>> } | null,
  at: string
): Array<{ column: HoldingColumn; mark: HoldingCheckMark }> {
  const pending = pendingHoldingColumns(c);
  if (pending.length === 0) return [];
  const judge = pending[0];
  const compared = page?.figures[judge] ?? null;
  const agrees =
    compared !== null && Math.abs(Number(c.columns[judge].value) - compared) <= HOLDING_TOLERANCE_POINTS + 1e-9;
  return pending.map((column) => {
    const value = c.columns[column].value as string;
    const tries = (holdingMarkFor(c.columns[column].lineage, value)?.tries ?? 0) + 1;
    const verdict =
      compared === null ? (tries >= HOLDING_MAX_TRIES ? 'NO_PAGE' : 'PENDING') : agrees ? 'AGREES' : 'DIFFERS';
    return { column, mark: { verdict, value, tries, compared, url: page?.url ?? null, at } };
  });
}

export interface HoldingCheckDeps {
  loadCandidates(): Promise<HoldingCandidate[]>;
  triedRecently(ipoId: string): Promise<boolean>;
  markTried(ipoId: string): Promise<void>;
  /** The page's address in Chittorgarh's year-wise IPO list, or null when the list has no such company. */
  listedUrl(c: HoldingCandidate): Promise<string | null>;
  fetchHtml(url: string): Promise<string>;
  write(c: HoldingCandidate, marks: Array<{ column: HoldingColumn; mark: HoldingCheckMark }>): Promise<void>;
  now(): string;
  logger: { info(o: object, m: string): void; warn(o: object, m: string): void };
}

/** A 404 or 410 says the page is not there; any other failure says nothing. */
const isGone = (err: unknown) => err instanceof Error && /HTTP (404|410)$/.test(err.message);

/**
 * The IPO's own page: its stored link first, then the list. A page naming another company, or a link that is gone,
 * is not found. An answer with no issuer name (a block page, a redesign) says nothing: it is a failed read.
 */
async function findPage(deps: HoldingCheckDeps, c: HoldingCandidate) {
  const want = normalizeCompanyNameForMatching(c.companyName);
  const own = async (url: string | null) => {
    if (!url?.startsWith('https://www.chittorgarh.com/ipo/')) return null;
    let html: string;
    try {
      html = await deps.fetchHtml(url);
    } catch (err) {
      if (isGone(err)) return null;
      throw err;
    }
    const name = readChittorgarhIssuerPageName(html);
    if (!name) throw new Error(`chittorgarh page ${url} answered with no issuer name`);
    if (normalizeCompanyNameForMatching(name) !== want) return null;
    const reads = readChittorgarhFinancialData(html);
    const figures: Partial<Record<HoldingColumn, number>> = {};
    for (const column of HOLDING_COLUMNS) {
      const read = reads.get(column);
      if (read && 'value' in read) figures[column] = Number(read.value);
    }
    return { url, figures };
  };
  let unread: unknown;
  try {
    const stored = await own(c.verifierUrl);
    if (stored) return stored;
  } catch (err) {
    unread = err;
  }
  const listed = await own(await deps.listedUrl(c));
  if (listed) return listed;
  if (unread) throw unread;
  return null;
}

const PROOF_PAGES = 3;

const wasCompared = (c: HoldingCandidate) =>
  HOLDING_COLUMNS.some(
    (column) => (c.columns[column].lineage as { holdingCheck?: { compared?: number | null } } | null)?.holdingCheck?.compared != null
  );

/**
 * A missing page or figure may be the site's new layout, not the IPO. It is believed only while a page already
 * compared is still found in the list and still gives a holding figure.
 */
async function siteStillReads(deps: HoldingCheckDeps, known: HoldingCandidate[]): Promise<boolean> {
  for (const c of known.filter((k) => k.openDate).slice(0, PROOF_PAGES)) {
    try {
      const page = await findPage(deps, { ...c, verifierUrl: null });
      if (page && Object.keys(page.figures).length > 0) return true;
    } catch (err) {
      deps.logger.warn({ slug: c.slug, err }, 'promoter holding check: proof page not read');
    }
  }
  return false;
}

export async function runPromoterHoldingCheck(deps: HoldingCheckDeps, pagesPerCycle = HOLDING_PAGES_PER_CYCLE) {
  const summary = { waiting: 0, checked: 0, agrees: 0, differs: 0, noPage: 0, pending: 0, failed: [] as string[] };
  const candidates = await deps.loadCandidates();
  const known = candidates.filter(wasCompared);
  const unseen: Array<{ c: HoldingCandidate; marks: ReturnType<typeof decideHoldingCheck> }> = [];
  const record = async (c: HoldingCandidate, marks: ReturnType<typeof decideHoldingCheck>) => {
    await deps.write(c, marks);
    const { verdict } = marks[0].mark;
    summary[verdict === 'AGREES' ? 'agrees' : verdict === 'DIFFERS' ? 'differs' : verdict === 'NO_PAGE' ? 'noPage' : 'pending']++;
  };
  for (const c of candidates) {
    if (pendingHoldingColumns(c).length === 0) continue;
    summary.waiting++;
    if (summary.checked >= pagesPerCycle || (await deps.triedRecently(c.ipoId))) continue;
    summary.checked++;
    let page: Awaited<ReturnType<typeof findPage>>;
    try {
      page = await findPage(deps, c);
    } catch (err) {
      // A failed read is not a try: the value keeps its count and is asked again after the retry wait.
      const cause = (err as { cause?: { message?: string; code?: string } }).cause;
      summary.failed.push(`${c.slug}: ${err instanceof Error ? err.message : String(err)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
      await deps.markTried(c.ipoId);
      continue;
    }
    const marks = decideHoldingCheck(c, page, deps.now());
    if (marks[0].mark.compared === null) {
      await deps.markTried(c.ipoId);
      unseen.push({ c, marks });
      continue;
    }
    known.unshift(c);
    await record(c, marks);
  }
  if (unseen.length > 0) {
    if (await siteStillReads(deps, known)) {
      for (const { c, marks } of unseen) await record(c, marks);
    } else {
      summary.failed.push(
        `${unseen.length} with no holding figure not counted, no compared page still reads: ${unseen.map((u) => u.c.slug).join(', ')}`
      );
    }
  }
  deps.logger.info(summary, 'promoter holding check complete');
  return summary;
}

export function holdingCheckStepResult(summary: { checked: number; failed: string[] }): { success: boolean; errors?: string[] } {
  if (summary.failed.length === 0) return { success: true };
  return { success: false, errors: [`promoter holding check: problems in a cycle of ${summary.checked} reads`, ...summary.failed] };
}

const LIST_URL = 'https://webnodejs.chittorgarh.com/cloud/report/data-read/118';

/** Live wiring: database, provenance, cache and Chittorgarh. The decisions are above. */
export function makePromoterHoldingCheckDeps(args: {
  db: NodePgDatabase<typeof schema>;
  redis: Redis;
  fetchHtml: (url: string) => Promise<string>;
  logger: HoldingCheckDeps['logger'];
}): HoldingCheckDeps {
  const { db, redis } = args;
  const fieldSources = new FieldSourcesRepository(db, redis);
  const lists = new Map<number, Promise<Map<string, string>>>();
  const memo = (ipoId: string) => `promoter-holding-check:${ipoId}`;

  const loadList = async (year: number): Promise<Map<string, string>> => {
    const urls = new Map<string, string>();
    for (let page = 1; page <= 100; page++) {
      const res = await fetch(`${LIST_URL}/${page}/10/${year}/${year}-${String(year + 1).slice(2)}/0/all/0?search=&v=15-11`, {
        headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.chittorgarh.com/' },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`chittorgarh IPO list ${year} answered ${res.status}`);
      const rows = ((await res.json()) as { reportTableData?: Array<Record<string, unknown>> }).reportTableData ?? [];
      if (page === 1 && rows.length === 0) throw new Error(`chittorgarh IPO list ${year} answered with no rows`);
      const usable = rows.filter((r) => r.Company && r['~urlrewrite_folder_name'] && r['~id']);
      if (rows.length > 0 && usable.length === 0) throw new Error(`chittorgarh IPO list ${year} answered with no usable rows`);
      const before = urls.size;
      for (const r of usable) {
        urls.set(
          normalizeCompanyNameForMatching(String(r.Company)),
          `https://www.chittorgarh.com/ipo/${String(r['~urlrewrite_folder_name'])}/${String(r['~id'])}/`
        );
      }
      if (rows.length < 10 || urls.size === before) break;
    }
    return urls;
  };

  return {
    async loadCandidates() {
      const rows = (
        await db.execute(sql`
          select i.id::text as "ipoId", i.slug, i.company_name as "companyName", i.verifier_url as "verifierUrl",
                 i.open_date::text as "openDate",
                 f.promoter_holding_pre_issue::text as pre, f.promoter_holding_post_issue::text as post,
                 a.source::text as "preSource", a.data_lineage as "preLineage",
                 b.source::text as "postSource", b.data_lineage as "postLineage"
            from financial_data f
            join ipos i on i.id = f.ipo_id
            left join field_sources a on a.ipo_id = i.id and a.table_name = 'financial_data'
                 and coalesce(a.row_key, '') = '' and a.field_name = 'promoterHoldingPreIssue'
            left join field_sources b on b.ipo_id = i.id and b.table_name = 'financial_data'
                 and coalesce(b.row_key, '') = '' and b.field_name = 'promoterHoldingPostIssue'
           where i.hidden_at is null
             and (f.promoter_holding_pre_issue is not null or f.promoter_holding_post_issue is not null)
           order by (i.status::text in ('OPEN','UPCOMING','CLOSED')) desc, i.open_date desc nulls last`)
      ).rows as Array<Record<string, string | null> & { preLineage: unknown; postLineage: unknown }>;
      return rows.map((r) => ({
        ipoId: String(r.ipoId),
        slug: String(r.slug),
        companyName: String(r.companyName),
        verifierUrl: r.verifierUrl,
        openDate: r.openDate,
        columns: {
          promoterHoldingPreIssue: { value: r.pre, source: r.preSource, lineage: r.preLineage },
          promoterHoldingPostIssue: { value: r.post, source: r.postSource, lineage: r.postLineage },
        },
      }));
    },
    // Redis is best effort: unreadable means try again.
    triedRecently: async (ipoId) => redis.get(memo(ipoId)).then((v) => v !== null, () => false),
    markTried: async (ipoId) => {
      await redis.set(memo(ipoId), '1', 'EX', HOLDING_RETRY_SECONDS).catch((err) => args.logger.warn({ ipoId, err }, 'promoter holding check: memo not set'));
    },
    async listedUrl(c) {
      if (!c.openDate) return null;
      const [y, m] = c.openDate.split('-').map(Number);
      const year = m >= 4 ? y : y - 1;
      if (!lists.has(year)) lists.set(year, loadList(year));
      return (await lists.get(year)!).get(normalizeCompanyNameForMatching(c.companyName)) ?? null;
    },
    fetchHtml: args.fetchHtml,
    async write(c, marks) {
      for (const { column, mark } of marks) {
        await fieldSources.mergeLineage({
          ipoId: c.ipoId,
          tableName: 'financial_data',
          fieldName: column,
          patch: { holdingCheck: mark },
          // Used only for a value with no provenance row, whose writer nobody can trace: the lowest source at no
          // confidence, so it claims no document and outranks nothing.
          sourceIfNew: 'API_FALLBACK',
          updatedBy: 'PROMOTER_HOLDING_CHECK',
        });
      }
    },
    now: () => new Date().toISOString(),
    logger: args.logger,
  };
}
