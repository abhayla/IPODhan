/**
 * D94 / OD-296: the one door that writes a Chittorgarh figure into a document-figure column. Each cycle, behind
 * `ENABLE_CHITTORGARH_VALUE_FILL`, a few current IPOs (open, upcoming, closed in the last 30 days) have their page
 * read: open and upcoming first, then those never read, then the longest unread (and, on their own budget, older IPOs holding an unproven figure, OD-309); `chittorgarh-value-fill-plan.ts` decides, and every written value carries the fill's mark, URL and fetch time.
 */
import { eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { FieldSourcesRepository, FinancialDataRepository } from '@ipodhan/shared/repositories';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { loadFigureEvidence } from '@ipodhan/shared/repositories/final-figure-evidence';
import * as schema from '@ipodhan/shared/db/schema';
import { readDatabaseNow } from '@ipodhan/shared/db/database-clock';
import { getFinancialDataKey } from '@ipodhan/shared/cache/cache-keys';
import { CHITTORGARH_FILL_METHOD } from '@ipodhan/shared/utils/chittorgarh-fill';
import {
  readChittorgarhFinancialData,
  readChittorgarhFinancialPeriods,
  readChittorgarhKpiPeriods,
} from '../scrapers/chittorgarh-detail-financials.js';
import { readChittorgarhIssuerPageName } from '../scrapers/chittorgarh-detail-issuer-contact.js';
import { makePageJudge } from './page-link-gate.js';
import { ChittorgarhPageNotAsked } from './chittorgarh-page-reader.js';
import { loadRefusedNumbers } from './chittorgarh-document-refusals.js';
import { hasSecondSourceSql } from './identity-db.js';
import { readDetailPage } from './page-link-judge.js';
import { partYearBlanks } from './part-year-copy.js';
import { lockStoredRows, storedFingerprint } from './chittorgarh-fill-guard.js';
import { invalidateIPOCaches } from './cache-invalidator.js';
import {
  planChittorgarhFill,
  provenanceKey,
  REPROVE_COLUMNS,
  type FillCell,
  type FillPlan,
  type FillPlanInput,
  type StoredProvenance,
} from './chittorgarh-value-fill-plan.js';
import { hiddenDraftCells } from './chittorgarh-hidden-drafts.js';
import { isSameCompanyPageName } from './chittorgarh-page-name.js';

export const VALUE_FILL_PAGES_PER_CYCLE = 25;
/** OD-309: pages a cycle for older IPOs holding unproven figures, so the window IPOs cannot starve them. */
export const VALUE_FILL_BACKLOG_PAGES_PER_CYCLE = 10;
export const VALUE_FILL_REREAD_SECONDS = 6 * 60 * 60;
export const VALUE_FILL_RETRY_SECONDS = 60 * 60;
/** How long a read is remembered: far longer than the gap between cycles, so the queue moves on. */
export const VALUE_FILL_MEMO_SECONDS = 90 * 24 * 60 * 60;

/** Epoch milliseconds. */
export interface ValueFillRead {
  readAt: number;
  dueAt: number;
}

export interface ValueFillCandidate {
  ipoId: string;
  slug: string;
  companyName: string;
  verifierUrl: string;
  /** Open or upcoming. */
  current: boolean;
  /** Outside the fill window: only its older unproven `financial_data` copies are corrected. */
  backlog?: boolean;
  /** No statement figure from a final document, so the page's financial table may be empty. */
  noTable?: boolean;
}

export type ValueFillStored = Pick<
  FillPlanInput,
  'statements' | 'financialData' | 'provenance' | 'receipts' | 'finalDocumentFiled' | 'adminHeld' | 'refusals' | 'hiddenDrafts'
>;

export interface ValueFillDeps {
  loadCandidates(): Promise<ValueFillCandidate[]>;
  lastRead(ipoId: string): Promise<ValueFillRead | null>;
  /** `seconds` until it is due again. */
  markRead(ipoId: string, seconds: number): Promise<void>;
  now?: () => number;
  fetchHtml(url: string): Promise<string>;
  pageIsOwn(ipoId: string, url: string, html: string): Promise<boolean>;
  /** D107: blank-only on a page that may not write; answers how many figures were blanked. */
  blankPartYearCopies?(c: ValueFillCandidate, html: string): Promise<number>;
  loadStored(ipoId: string): Promise<ValueFillStored>;
  /** False when the stored rows are no longer the ones the plan was decided on: nothing is written. */
  write(c: ValueFillCandidate, plan: FillPlan, decidedOn: ValueFillStored): Promise<boolean | void>;
  logger: { info(o: object, m: string): void; warn(o: object, m: string): void };
}

export interface ValueFillSummary {
  candidates: number;
  read: number;
  filled: number;
  cleared: number;
  notOwnPage: string[];
  failed: Array<{ slug: string; cause: string }>;
  deferred: number;
  systemicFailure: boolean;
}

const cellsOf = (plan: FillPlan): FillCell[] => [...plan.financialData, ...plan.statements.flatMap((s) => s.cells)];

export async function runChittorgarhValueFill(
  deps: ValueFillDeps,
  pagesPerCycle = VALUE_FILL_PAGES_PER_CYCLE
): Promise<ValueFillSummary> {
  const s: ValueFillSummary = { candidates: 0, read: 0, filled: 0, cleared: 0, notOwnPage: [], failed: [], deferred: 0, systemicFailure: false };
  const all = await deps.loadCandidates();
  s.candidates = all.length;
  const now = (deps.now ?? Date.now)();
  const reads = await Promise.all(all.map(async (c) => ({ c, last: await deps.lastRead(c.ipoId) })));
  // A table that may be empty goes first, once: after its first read it queues like the rest, so one the page
  // cannot fill does not take a slot every cycle. Then open and upcoming; then never read before re-reads, oldest
  // first. Ties keep the database's order.
  const first = (r: { c: ValueFillCandidate; last: ValueFillRead | null }) => Number(!r.last && !!r.c.noTable && !r.c.backlog);
  const due = reads
    // A backlog read is remembered far longer than a window read; once the IPO is in the window that mark is void.
    .filter(({ c, last }) => !last || last.dueAt <= now || (!c.backlog && last.dueAt - last.readAt > VALUE_FILL_REREAD_SECONDS * 1000))
    .sort((a, b) => first(b) - first(a) || Number(b.c.current) - Number(a.c.current) || (a.last?.readAt ?? -1) - (b.last?.readAt ?? -1));
  const left = { window: pagesPerCycle, backlog: VALUE_FILL_BACKLOG_PAGES_PER_CYCLE };
  for (const { c } of due) {
    const budget = c.backlog ? 'backlog' : 'window';
    if (left[budget] <= 0) {
      s.deferred++;
      continue;
    }
    left[budget]--;
    s.read++;
    try {
      const html = await deps.fetchHtml(c.verifierUrl);
      const name = readChittorgarhIssuerPageName(html);
      const named = isSameCompanyPageName(name, c.companyName);
      const own = named && (await deps.pageIsOwn(c.ipoId, c.verifierUrl, html));
      if (!own) {
        s.notOwnPage.push(c.slug);
        // D107: a page that may not write may still take back a figure that is its part-year column.
        if (named) s.cleared += (await deps.blankPartYearCopies?.(c, html)) ?? 0;
      } else {
        const stored = await deps.loadStored(c.ipoId);
        const plan = planChittorgarhFill({
          table: readChittorgarhFinancialPeriods(html),
          reads: readChittorgarhFinancialData(html),
          kpi: readChittorgarhKpiPeriods(html),
          ...stored,
          reproveOnly: c.backlog,
        });
        if ((await deps.write(c, plan, stored)) === false) {
          // Another writer got there first: not marked read, so the next cycle decides again.
          s.deferred++;
          deps.logger.info({ slug: c.slug }, 'chittorgarh value fill: stored figures changed since they were read');
          continue;
        }
        const cells = cellsOf(plan);
        s.filled += cells.filter((x) => x.value !== null && !x.same).length;
        s.cleared += cells.filter((x) => x.value === null).length;
        if (plan.skipped.length > 0) deps.logger.info({ slug: c.slug, skipped: plan.skipped }, 'chittorgarh value fill: left blank');
      }
      // An older IPO is settled by one read: what it leaves stays unsourced, so it must not come round again soon.
      await deps.markRead(c.ipoId, c.backlog ? VALUE_FILL_MEMO_SECONDS : VALUE_FILL_REREAD_SECONDS);
    } catch (err) {
      if (err instanceof ChittorgarhPageNotAsked) {
        s.read--;
        left[budget]++;
        s.deferred++;
        continue;
      }
      const cause = (err as { cause?: { message?: string; code?: string } } | undefined)?.cause;
      s.failed.push({ slug: c.slug, cause: `${err instanceof Error ? err.message : String(err)}${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})` : ''}` });
      deps.logger.warn({ ipoId: c.ipoId, slug: c.slug, err }, 'chittorgarh value fill: failed');
      await deps.markRead(c.ipoId, VALUE_FILL_RETRY_SECONDS);
    }
  }
  s.systemicFailure = s.read >= 3 && s.failed.length * 2 >= s.read;
  deps.logger.info({ ...s, failed: s.failed.map((f) => `${f.slug}: ${f.cause}`) }, 'chittorgarh value fill complete');
  return s;
}

const rowsOf = async (dbx: NodePgDatabase<typeof schema>, query: ReturnType<typeof sql>) => (await dbx.execute(query)).rows as Array<Record<string, unknown>>;

/** Uncached, on the connection given: the decision and the check inside the write read the same way (W3). */
async function readStored(dbx: NodePgDatabase<typeof schema>, ipoId: string): Promise<ValueFillStored> {
  const [data] = await rowsOf(dbx, sql`select to_jsonb(f) as row from financial_data f where f.ipo_id = ${ipoId}::uuid`);
  const stored = await dbx.select().from(schema.financialStatements).where(eq(schema.financialStatements.ipoId, ipoId));
  const sources = await rowsOf(dbx, sql`
    select table_name, coalesce(row_key, '') as row_key, field_name, source::text as source,
           data_lineage->>'method' as method, data_lineage->>'value' as value, data_lineage->>'docType' as doc_type
      from field_sources where ipo_id = ${ipoId}::uuid and table_name in ('financial_data', 'financial_statements')`);
  const provenance = new Map<string, StoredProvenance>(
    sources.map((r) => {
      const marked = r.method === CHITTORGARH_FILL_METHOD;
      return [
        provenanceKey(String(r.table_name), String(r.row_key), String(r.field_name)),
        { source: String(r.source), marked, ...(marked ? { markedValue: String(r.value) } : {}), ...(r.method === PART_YEAR_BLANK_METHOD ? { blanked: true } : {}) },
      ];
    })
  );
  const evidence = await loadFigureEvidence(dbx, ipoId);
  // `to_jsonb` names columns in snake case; the plan reads property names.
  const row = data?.row as Record<string, unknown> | undefined;
  const camel = row
    ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase()), v as string | number | null]))
    : null;
  return {
    statements: stored as never,
    financialData: camel,
    provenance,
    receipts: evidence.receipts,
    finalDocumentFiled: evidence.documentTypes.some((t) => t === 'RHP' || t === 'PROSPECTUS'),
    adminHeld: evidence.adminHeld,
    refusals: await loadRefusedNumbers(dbx, ipoId),
    hiddenDrafts: hiddenDraftCells({
      statements: stored as never,
      financialData: camel,
      evidence,
      sources: new Map(sources.map((r) => [
        provenanceKey(String(r.table_name), String(r.row_key), String(r.field_name)),
        { source: String(r.source), docType: r.doc_type == null ? null : String(r.doc_type) },
      ])),
    }),
  };
  }

/** A `financial_data` figure with no source record (or an unmarked Chittorgarh one) and no document receipt (OD-309). */
const holdsUnprovenFigure = (): ReturnType<typeof sql> => sql`exists (
  select 1 from financial_data
    cross join lateral (values ${sql.join(
      REPROVE_COLUMNS.map((c) => sql`(${c}::text, ${(schema.financialData as unknown as Record<string, unknown>)[c]})`),
      sql`, `
    )}) as v(col, val)
   where financial_data.ipo_id = ${schema.ipos.id} and v.val is not null
     and not exists (select 1 from field_sources s
          where s.ipo_id = financial_data.ipo_id and s.table_name = 'financial_data' and coalesce(s.row_key, '') = '' and s.field_name = v.col
            and (s.source::text <> 'CHITTORGARH' or s.data_lineage->>'method' = ${CHITTORGARH_FILL_METHOD}))
     and not exists (select 1 from document_field_receipts r join documents d on d.id = r.document_id
          where d.ipo_id = financial_data.ipo_id and r.table_name = 'financial_data' and r.field_name = v.col
            and case when r.value ~ '^-?[0-9]+([.][0-9]+)?$' then round(r.value::numeric, 2) = v.val end))`;

/** OD-325: live IPOs with an unproven figure and no page link, which the fill above can therefore never reach. */
export async function loadUnlinkedUnprovenIpoIds(db: NodePgDatabase<typeof schema>): Promise<Set<string>> {
  const rows = await rowsOf(db, sql`
    select id::text as id from ${schema.ipos}
     where verifier_url is null and hidden_at is null and offering_type = 'IPO' and ${holdsUnprovenFigure()}`);
  return new Set(rows.map((r) => String(r.id)));
}

/** Live wiring: database, admin holds (inside the repositories), provenance and cache. The decisions are above. */
export function makeChittorgarhValueFillDeps(args: {
  db: NodePgDatabase<typeof schema>;
  redis: Redis;
  fetchHtml: (url: string) => Promise<string>;
  logger: ValueFillDeps['logger'];
}): ValueFillDeps {
  const { db, redis } = args;
  const fieldSources = new FieldSourcesRepository(db, redis);
  const memo = (ipoId: string) => `chittorgarh-value-fill:${ipoId}`;

  const mark = async (sources: FieldSourcesRepository, c: ValueFillCandidate, tableName: string, rowKey: string, cell: FillCell, fetchedAt: string) => {
    if (cell.value === null) return;
    await sources.trackFieldUpdate({
      ipoId: c.ipoId, tableName, rowKey, fieldName: cell.column, source: 'CHITTORGARH', confidence: 60,
      dataLineage: { method: CHITTORGARH_FILL_METHOD, value: cell.value, url: c.verifierUrl, fetchedAt },
      updatedBy: 'CHITTORGARH_VALUE_FILL',
    } as never);
  };
  const changes = (cells: FillCell[]) => Object.fromEntries(cells.filter((x) => !x.same).map((x) => [x.column, x.value]));

  const deps: ValueFillDeps = {
    async loadCandidates() {
      const inWindow = sql`(status::text in ('OPEN','UPCOMING') or close_date >= (now() at time zone 'Asia/Kolkata')::date - 30)`;
      return (await rowsOf(db, sql`
        select id::text as "ipoId", slug, company_name as "companyName", verifier_url as "verifierUrl",
               status::text in ('OPEN','UPCOMING') as current, (${inWindow}) is not true as backlog,
               not exists (select 1 from document_field_receipts r join documents d on d.id = r.document_id
                            where d.ipo_id = ${schema.ipos.id} and r.table_name = 'financial_statements'
                              and r.value is not null and d.is_active is not false and d.type::text <> 'DRHP') as "noTable"
          from ${schema.ipos}
         where verifier_url like 'https://www.chittorgarh.com/ipo/%' and hidden_at is null
           and (${inWindow} or ${holdsUnprovenFigure()} or exists (select 1 from field_sources s
                 where s.ipo_id = ${schema.ipos.id} and s.table_name = 'financial_data' and s.data_lineage->>'method' = ${PART_YEAR_BLANK_METHOD}))
         order by (status::text = 'OPEN') desc, coalesce(close_date, open_date) desc nulls last`)) as unknown as ValueFillCandidate[];
    },
    // Redis is best effort: unreadable means read the page again.
    lastRead: async (ipoId) =>
      redis.get(memo(ipoId)).then(
        (v) => {
          const [readAt, dueAt] = String(v ?? '').split(':').map(Number);
          // app-clock-ok: Redis memo times, compared only with other app-clock times
          return readAt && dueAt ? { readAt, dueAt } : null;
        },
        () => null
      ),
    markRead: async (ipoId, seconds) => {
      const at = Date.now();
      await redis.set(memo(ipoId), `${at}:${at + seconds * 1000}`, 'EX', VALUE_FILL_MEMO_SECONDS).catch((err) => args.logger.warn({ ipoId, err }, 'chittorgarh value fill: memo not set'));
    },
    fetchHtml: args.fetchHtml,
    pageIsOwn: makePageJudge(db as never),
    loadStored: (ipoId) => readStored(db, ipoId),
    async write(c, plan, decidedOn) {
      if (cellsOf(plan).length === 0 && Object.keys(plan.kpiStamps).length === 0) return true;
      const wrote = await db.transaction(async (tx: any) => {
        await lockStoredRows(tx, c.ipoId, ['financial_statements', 'financial_data']);
        if (storedFingerprint(await readStored(tx, c.ipoId)) !== storedFingerprint(decidedOn)) return false;
        const sources = fieldSources.withDb(tx);
        const statements = new FinancialStatementsRepository(tx, redis);
        const financialData = new FinancialDataRepository(tx, redis);
        const fetchedAt = (await readDatabaseNow(tx)).toISOString();
        // The mark goes first: a value write that then fails leaves a mark that matches nothing.
        for (const fill of plan.statements) {
          for (const cell of fill.cells) await mark(sources, c, 'financial_statements', fill.rowKey, cell, fetchedAt);
          const patch = changes(fill.cells);
          if (Object.keys(patch).length === 0) continue;
          if (fill.isNewRow && fill.isConsolidated !== null) {
            // Marked as ours, so this flag never counts as the document's basis later (W8).
            await mark(sources, c, 'financial_statements', fill.rowKey, { column: 'isConsolidated', value: String(fill.isConsolidated) }, fetchedAt);
          }
          await statements.upsert(
            {
              ipoId: c.ipoId, fiscalYear: fill.fiscalYear, basis: fill.basis, unit: fill.unit,
              ...(fill.isNewRow ? { periodEnd: fill.periodEnd, isConsolidated: fill.isConsolidated } : {}),
              ...patch,
            } as never,
            'CHITTORGARH'
          );
        }
        for (const cell of plan.financialData) {
          await mark(sources, c, 'financial_data', '', cell, fetchedAt);
          if ('previous' in cell) {
            // D107: the old value is kept with the blank so it can be put back.
            await sources.trackFieldUpdate({
              ipoId: c.ipoId, tableName: 'financial_data', rowKey: '', fieldName: cell.column, source: 'CHITTORGARH', confidence: 0,
              dataLineage: { method: PART_YEAR_BLANK_METHOD, previousValue: cell.previous, url: c.verifierUrl, fetchedAt },
              updatedBy: 'CHITTORGARH_VALUE_FILL',
            } as never);
          }
        }
        const patch = changes(plan.financialData);
        if (Object.keys(patch).length > 0) await financialData.upsert({ ipoId: c.ipoId, ...patch } as never);
        await financialData.stampKpiPeriods(c.ipoId, plan.kpiStamps);
        return true;
      });
      // After the commit: a page read during the transaction would have cached the old figures again.
      if (wrote) {
        await new FinancialStatementsRepository(db, redis).invalidate(c.ipoId);
        await redis.del(getFinancialDataKey(c.ipoId)).catch((err) => args.logger.warn({ ipoId: c.ipoId, err }, 'chittorgarh value fill: cache not cleared'));
        await invalidateIPOCaches(redis, c.ipoId, c.slug);
      }
      return wrote;
    },
    async blankPartYearCopies(c, html) {
      const [row] = await rowsOf(db, sql`
        select i.open_date::text as "openDate", ${hasSecondSourceSql('i')} as second from ipos i where i.id = ${c.ipoId}::uuid`);
      const openDate = readDetailPage(html)?.openDate;
      if (!row || row.second === true || !openDate || openDate !== String(row.openDate ?? '').slice(0, 10)) return 0;
      const stored = await deps.loadStored(c.ipoId);
      const blanks = partYearBlanks(readChittorgarhFinancialPeriods(html), stored);
      if (blanks.length === 0) return 0;
      const plan: FillPlan = { statements: [], kpiStamps: {}, skipped: [], financialData: blanks.map((b) => ({ ...b, value: null })) };
      if (!(await deps.write(c, plan, stored))) return 0;
      args.logger.warn({ ipoId: c.ipoId, slug: c.slug, url: c.verifierUrl, blanked: blanks }, 'chittorgarh value fill: part-year copies blanked (D107)');
      return blanks.length;
    },
    logger: args.logger,
  };
  return deps;
}

export const PART_YEAR_BLANK_METHOD = 'CHITTORGARH_PART_YEAR_BLANK';
