/**
 * OD-308: a stored promoter holding the documents have not proven is kept only when Chittorgarh's figure for the same
 * column is within 0.5 points. A proven one is never blanked: a difference raises an alarm (OD-324). Chittorgarh's
 * figure is never shown or stored as ours. Runs in every slot: it decides only about our own figure.
 */
import { chittorgarhFetch, readChittorgarhReport } from '../scrapers/nse-host-guard.js';
import { makeNamedPageCheck, makePageJudge } from './page-link-gate.js';
import { pageIdOfLink } from './chittorgarh-page-link-plan.js';
import { sqlRows } from './identity-db.js';
import { noteJobRemark } from './job-run-record.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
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

/** A page the judge did not pass for this IPO: kept beside the holding check's mark, never part of it (2A.5). */
export interface HoldingRefusal {
  value: string;
  url: string;
  at: string;
  times: number;
  /** This refusal has already failed a run, so it does not fail another. */
  alarmed?: true;
}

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
  closeDate: string | null;
  status: string;
  columns: Record<HoldingColumn, StoredHolding>;
}

/** Columns still to be compared: stored, not an admin's, not already judged on this value. */
export function pendingHoldingColumns(c: HoldingCandidate): HoldingColumn[] {
  return HOLDING_COLUMNS.filter((column) => {
    const s = c.columns[column];
    if (s.value === null || s.source === 'ADMIN') return false;
    const mark = holdingMarkFor(s.lineage, s.value);
    return !mark || mark.verdict === 'PENDING';
  });
}

const isProven = (c: HoldingCandidate, column: HoldingColumn) => isHoldingProven(c.columns[column].lineage);

/** Whose figure decides `column`: its own when proven, else the first unproven one (before the issue decides both). */
function judgedBy(c: HoldingCandidate, column: HoldingColumn): HoldingColumn {
  return isProven(c, column) ? column : pendingHoldingColumns(c).find((p) => !isProven(c, p))!;
}

/** Pure. `page` is Chittorgarh's two figures, or null when its page could not be found. */
export function decideHoldingCheck(
  c: HoldingCandidate,
  page: { url: string; figures: Partial<Record<HoldingColumn, number>> } | null,
  at: string
): Array<{ column: HoldingColumn; mark: HoldingCheckMark }> {
  return pendingHoldingColumns(c).map((column) => {
    const judge = judgedBy(c, column);
    const compared = page?.figures[judge] ?? null;
    const agrees =
      compared !== null && Math.abs(Number(c.columns[judge].value) - compared) <= HOLDING_TOLERANCE_POINTS + 1e-9;
    const value = c.columns[column].value as string;
    const tries = (holdingMarkFor(c.columns[column].lineage, value)?.tries ?? 0) + 1;
    const verdict =
      compared === null ? (tries >= HOLDING_MAX_TRIES ? 'NO_PAGE' : 'PENDING') : agrees ? 'AGREES' : 'DIFFERS';
    return { column, mark: { verdict, value, tries, compared, url: page?.url ?? null, at } };
  });
}

type RefusalRecords = Array<{ column: HoldingColumn; refusal: HoldingRefusal }>;

/** Pure. A refused page was never compared, so it is not a try and gives no verdict. */
export function recordHoldingRefusal(c: HoldingCandidate, url: string, at: string): RefusalRecords {
  return pendingHoldingColumns(c).map((column) => {
    const value = c.columns[column].value as string;
    const last = (c.columns[column].lineage as { holdingRefusal?: HoldingRefusal } | null)?.holdingRefusal;
    const same = last && Number(last.value) === Number(value) ? last : undefined;
    const alarmed = same?.alarmed ? { alarmed: same.alarmed } : {};
    return { column, refusal: { value, url, at, times: (same?.times ?? 0) + 1, ...alarmed } };
  });
}

export interface HoldingCheckDeps {
  loadCandidates(): Promise<HoldingCandidate[]>;
  triedRecently(ipoId: string): Promise<boolean>;
  markTried(ipoId: string): Promise<void>;
  /** The page's address in Chittorgarh's year-wise IPO list, or null when the list has no such company. */
  listedUrl(c: HoldingCandidate): Promise<string | null>;
  fetchHtml(url: string): Promise<string>;
  /** The page judge (OD-252). False = this page gives no figure for this IPO. */
  pageIsOwn(ipoId: string, url: string, html: string): Promise<boolean>;
  write(c: HoldingCandidate, marks: Array<{ column: HoldingColumn; mark: HoldingCheckMark }>): Promise<void>;
  writeRefusal(c: HoldingCandidate, refusals: RefusalRecords): Promise<void>;
  now(): string;
  logger: { info(o: object, m: string): void; warn(o: object, m: string): void };
}

/** A 404 or 410 says the page is not there; any other failure says nothing. */
const isGone = (err: unknown) => err instanceof Error && /HTTP (404|410)$/.test(err.message);

type FoundPage = { url: string; figures: Partial<Record<HoldingColumn, number>> };
type RefusedPage = { refused: string };
type PageSearch = FoundPage | RefusedPage | null;
const isRefused = (page: PageSearch): page is RefusedPage => page !== null && 'refused' in page;

/**
 * The IPO's own page: its stored link first, then the list. A page naming another company, or a link that is gone,
 * is not found. A page naming this company that the judge does not pass is refused, which is not "not found". An answer with no issuer name (a block page, a redesign) says nothing: it is a failed read.
 */
async function findPage(deps: HoldingCheckDeps, c: HoldingCandidate): Promise<PageSearch> {
  let refused: string | null = null;
  const want = normalizeCompanyNameForMatching(c.companyName);
  const own = async (url: string | null): Promise<FoundPage | null> => {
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
    if (!(await deps.pageIsOwn(c.ipoId, url, html))) {
      refused = url;
      return null;
    }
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
  return refused ? { refused } : null;
}

const PROOF_PAGES = 3;

const storedCompared = (c: HoldingCandidate, column: HoldingColumn): number | null =>
  (c.columns[column].lineage as { holdingCheck?: { compared?: number | null } } | null)?.holdingCheck?.compared ?? null;

/** A page printing one holding before and after cannot show which column is being read. */
function showsWhichColumn(figures: Partial<Record<HoldingColumn, number>>): boolean {
  const { promoterHoldingPreIssue: pre, promoterHoldingPostIssue: post } = figures;
  return pre === undefined || post === undefined || Math.abs(pre - post) > HOLDING_TOLERANCE_POINTS;
}

/**
 * A missing or differing figure may be the site's new layout, not the IPO. It is believed only while a page already
 * compared is still found in the list and still reads, in that column, the figure it gave before.
 */
async function siteStillReads(deps: HoldingCheckDeps, known: HoldingCandidate[], column: HoldingColumn): Promise<boolean> {
  // A figure after the issue equal to the one before may be a copy of it (one table judged both).
  const own = (k: HoldingCandidate): number | null => {
    const compared = storedCompared(k, column);
    const copy = column === 'promoterHoldingPostIssue' && compared === storedCompared(k, 'promoterHoldingPreIssue');
    return copy ? null : compared;
  };
  const usable = known.filter((k) => k.openDate && own(k) !== null);
  for (const c of usable.slice(0, PROOF_PAGES)) {
    try {
      const page = await findPage(deps, { ...c, verifierUrl: null });
      if (!page || isRefused(page)) continue;
      const read = page.figures[column];
      if (read === undefined || !showsWhichColumn(page.figures)) continue;
      if (Math.abs(read - own(c)!) < 0.005) return true;
    } catch (err) {
      deps.logger.warn({ slug: c.slug, err }, 'promoter holding check: proof page not read');
    }
  }
  return false;
}

type Marks = ReturnType<typeof decideHoldingCheck>;

export async function runPromoterHoldingCheck(deps: HoldingCheckDeps, pagesPerCycle = HOLDING_PAGES_PER_CYCLE) {
  const summary = {
    waiting: 0, checked: 0, agrees: 0, differs: 0, noPage: 0, pending: 0, refused: [] as string[], failed: [] as string[], alarms: [] as string[], alarmRefusals: false,
  };
  const refusedNow: Array<{ c: HoldingCandidate; refusals: RefusalRecords }> = [];
  const candidates = await deps.loadCandidates();
  const unproven = (c: HoldingCandidate) => pendingHoldingColumns(c).some((column) => !isProven(c, column));
  const waiting = candidates.filter((c) => pendingHoldingColumns(c).length > 0);
  // A holding that can still be blanked is read before one that can only raise an alarm.
  waiting.sort((a, b) => Number(unproven(b)) - Number(unproven(a)));
  /** Columns the site was seen to read in this cycle: one of our own figures agreed. */
  const read = new Set<HoldingColumn>();
  const unseen: Array<{ c: HoldingCandidate; marks: Marks }> = [];
  const record = async (c: HoldingCandidate, marks: Marks) => {
    await deps.write(c, marks);
    const { verdict } = marks[0].mark;
    summary[verdict === 'AGREES' ? 'agrees' : verdict === 'DIFFERS' ? 'differs' : verdict === 'NO_PAGE' ? 'noPage' : 'pending']++;
    for (const { column, mark } of marks) {
      if (mark.verdict === 'DIFFERS' && isProven(c, column)) {
        summary.alarms.push(
          `${c.slug}: ${column.slice('promoterHolding'.length)} ours ${mark.value}, second site ${mark.compared}; ours kept, our filing proves it`
        );
      }
    }
  };
  for (const c of waiting) {
    summary.waiting++;
    if (summary.checked >= pagesPerCycle || (await deps.triedRecently(c.ipoId))) continue;
    summary.checked++;
    let page: PageSearch;
    try {
      page = await findPage(deps, c);
    } catch (err) {
      // A failed read is not a try: the value keeps its count and is asked again after the retry wait.
      const cause = (err as { cause?: { message?: string; code?: string } }).cause;
      summary.failed.push(`${c.slug}: ${err instanceof Error ? err.message : String(err)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}`);
      await deps.markTried(c.ipoId);
      continue;
    }
    if (isRefused(page)) {
      summary.refused.push(c.slug);
      await deps.markTried(c.ipoId);
      const refusals = recordHoldingRefusal(c, page.refused, deps.now());
      await deps.writeRefusal(c, refusals);
      refusedNow.push({ c, refusals });
      continue;
    }
    const marks = decideHoldingCheck(c, page, deps.now());
    for (const m of marks) {
      if (m.mark.verdict === 'AGREES' && showsWhichColumn(page!.figures)) read.add(judgedBy(c, m.column));
    }
    // Recorded at once: an agreement, and a proven value the page gives no figure for (nothing can blank it).
    const needsNoProof = ({ column, mark }: Marks[number]) =>
      mark.verdict === 'AGREES' || (mark.compared === null && isProven(c, column));
    const sure = marks.filter(needsNoProof);
    const doubted = marks.filter((m) => !needsNoProof(m));
    if (marks.some((m) => m.mark.verdict !== 'AGREES')) await deps.markTried(c.ipoId);
    if (sure.length > 0) await record(c, sure);
    if (doubted.length > 0) unseen.push({ c, marks: doubted });
  }
  const known = candidates.filter((c) => HOLDING_COLUMNS.some((column) => storedCompared(c, column) !== null));
  const proofs = new Map<HoldingColumn, boolean>();
  const proven = async (column: HoldingColumn) => {
    if (read.has(column)) return true;
    if (!proofs.has(column)) proofs.set(column, await siteStillReads(deps, known, column));
    return proofs.get(column)!;
  };
  const uncounted: string[] = [];
  for (const { c, marks } of unseen) {
    const believed: Marks = [];
    for (const m of marks) if (await proven(judgedBy(c, m.column))) believed.push(m);
    if (believed.length > 0) await record(c, believed);
    if (believed.length < marks.length) uncounted.push(c.slug);
  }
  if (uncounted.length > 0) {
    summary.failed.push(
      `${uncounted.length} with a missing or differing figure not counted, no compared page still reads: ${uncounted.join(', ')}`
    );
  }
  // 2A.5: a run that compared nothing fails once for each refused IPO. A refusal has no last try, so failing on every
  // repeat would fail the job in every slot and use up the day's only alert for it.
  const news = (r: RefusalRecords) => r.some(({ refusal }) => !refusal.alarmed);
  if (summary.checked > 0 && summary.refused.length === summary.checked && refusedNow.some((x) => news(x.refusals))) {
    summary.alarmRefusals = true;
    for (const { c, refusals } of refusedNow) {
      await deps.writeRefusal(c, refusals.map(({ column, refusal }) => ({ column, refusal: { ...refusal, alarmed: true } })));
    }
  }
  deps.logger.info(summary, 'promoter holding check complete');
  return summary;
}

export function holdingCheckStepResult(summary: {
  checked: number;
  failed: string[];
  refused?: string[];
  alarmRefusals?: boolean;
  alarms?: string[];
}): { success: boolean; errors?: string[] } {
  // A kept value is our own, proven by the filing: a remark on a completed run, never a failed one (1.14).
  const alarms = summary.alarms ?? [];
  const refused = summary.refused ?? [];
  const allRefused = summary.checked > 0 && refused.length === summary.checked;
  // The names come first: the alert cuts a long reason.
  const uncompared = `refused, not compared (${refused.length}): ${refused.join(', ')}`;
  const remarks = alarms.length > 0 ? [`promoter holding check kept our value: ${alarms.join('; ')}`] : [];
  if (allRefused && !summary.alarmRefusals) remarks.unshift(`every page ${uncompared}`);
  if (remarks.length > 0) noteJobRemark(remarks.join('; '));
  if (summary.alarmRefusals) return { success: false, errors: [`every page ${uncompared}`, ...alarms] };
  if (summary.failed.length === 0) return { success: true };
  const named = refused.length > 0 ? [uncompared] : [];
  const problems = [...named, ...summary.failed, ...alarms];
  return { success: false, errors: [`promoter holding check: problems in a cycle of ${summary.checked} reads`, ...problems] };
}

/** 2A.5: how long after its close an IPO stays named in the digest (D177). */
const REFUSAL_LINE_DAYS_AFTER_CLOSE = 7;
/** The names' share of the digest message; the rest are counted. */
const REFUSAL_LINE_NAME_CHARS = 1150;

const refusedOnStoredValue = (c: HoldingCandidate): boolean =>
  pendingHoldingColumns(c).some((column) => {
    const refusal = (c.columns[column].lineage as { holdingRefusal?: HoldingRefusal } | null)?.holdingRefusal;
    return !isProven(c, column) && refusal !== undefined && Number(refusal.value) === Number(c.columns[column].value);
  });

/**
 * 2A.5: the 09:00 digest's line for current IPOs whose holding could not be compared because the page is refused.
 * Read from the stored state each day, never from a "told" mark: an alarm that was not delivered cannot lose a name.
 */
export async function refusedHoldingDigestLines(now: Date, load: () => Promise<HoldingCandidate[]>): Promise<string[]> {
  try {
    const since = istDayIso(new Date(now.getTime() - REFUSAL_LINE_DAYS_AFTER_CLOSE * 86_400_000));
    const names = (await load())
      .filter((c) => c.status === 'OPEN' || c.status === 'UPCOMING' || (c.closeDate !== null && c.closeDate >= since))
      .filter(refusedOnStoredValue)
      .map((c) => c.slug);
    if (names.length === 0) return [];
    let shown = 0;
    let used = 0;
    while (shown < names.length && used + names[shown].length + 2 <= REFUSAL_LINE_NAME_CHARS) used += names[shown++].length + 2;
    const rest = names.length > shown ? ` and ${names.length - shown} more` : '';
    return [`Promoter holding not compared, Chittorgarh page refused (${names.length}): ${names.slice(0, shown).join(', ')}${rest}`];
  } catch (err) {
    return [`Refused promoter holdings could not be read: ${err instanceof Error ? err.message : String(err)}`];
  }
}

/** Every stored holding of a visible IPO with its provenance, current IPOs first. */
export async function loadHoldingCandidates(db: NodePgDatabase<typeof schema>): Promise<HoldingCandidate[]> {
  const rows = (
    await db.execute(sql`
      select i.id::text as "ipoId", i.slug, i.company_name as "companyName", i.verifier_url as "verifierUrl",
             i.open_date::text as "openDate", i.close_date::text as "closeDate", i.status::text as status,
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
    closeDate: r.closeDate,
    status: String(r.status),
    columns: {
      promoterHoldingPreIssue: { value: r.pre, source: r.preSource, lineage: r.preLineage },
      promoterHoldingPostIssue: { value: r.post, source: r.postSource, lineage: r.postLineage },
    },
  }));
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
  const judge = makePageJudge(db as never);
  const namedPage = makeNamedPageCheck(db as never, undefined, undefined, undefined, args.fetchHtml);
  const lists = new Map<number, Promise<Map<string, string>>>();
  const memo = (ipoId: string) => `promoter-holding-check:${ipoId}`;
  const merge = (ipoId: string, column: HoldingColumn, patch: Record<string, unknown>) =>
    fieldSources.mergeLineage({
      ipoId,
      tableName: 'financial_data',
      fieldName: column,
      patch,
      // Used only for a value with no provenance row, whose writer nobody can trace: the lowest source at no
      // confidence, so it claims no document and outranks nothing.
      sourceIfNew: 'API_FALLBACK',
      updatedBy: 'PROMOTER_HOLDING_CHECK',
    });

  const loadList = async (year: number): Promise<Map<string, string>> => {
    const urls = new Map<string, string>();
    for (let page = 1; page <= 100; page++) {
      const res = await chittorgarhFetch(`${LIST_URL}/${page}/10/${year}/${year}-${String(year + 1).slice(2)}/0/all/0?search=&v=15-11`, {
        headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.chittorgarh.com/' },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`chittorgarh IPO list ${year} answered ${res.status}`);
      const rows = (await readChittorgarhReport<{ reportTableData: Array<Record<string, unknown>> }>(res, 'report 118'))
        .reportTableData;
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
    loadCandidates: () => loadHoldingCandidates(db),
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
    async pageIsOwn(ipoId, url, html) {
      const stored = sqlRows<{ url: string | null }>(await db.execute(sql`select verifier_url as url from ipos where id = ${ipoId}`))[0]?.url ?? null;
      // A page found in the list is judged by the name-found rule; only the stored link's page writes a verdict,
      // so reading another page never replaces what is known about the link.
      if (pageIdOfLink(stored) === pageIdOfLink(url)) return judge(ipoId, url, html);
      return namedPage(ipoId, url);
    },
    async write(c, marks) {
      for (const { column, mark } of marks) await merge(c.ipoId, column, { holdingCheck: mark });
    },
    async writeRefusal(c, refusals) {
      for (const { column, refusal } of refusals) await merge(c.ipoId, column, { holdingRefusal: refusal });
    },
    now: () => new Date().toISOString(),
    logger: args.logger,
  };
}
