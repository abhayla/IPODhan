/**
 * D94 / OD-296: the one door that writes a Chittorgarh figure into a document-figure column. Each cycle, behind
 * `ENABLE_CHITTORGARH_VALUE_FILL`, a few current IPOs (open, upcoming, closed in the last 30 days) have their page
 * read; `chittorgarh-value-fill-plan.ts` decides, and every written value carries the fill's mark, URL and fetch time.
 */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { FieldSourcesRepository, FinancialDataRepository } from '@ipodhan/shared/repositories';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { loadFigureEvidence } from '@ipodhan/shared/repositories/final-figure-evidence';
import * as schema from '@ipodhan/shared/db/schema';
import { readDatabaseNow } from '@ipodhan/shared/db/database-clock';
import { CHITTORGARH_FILL_METHOD } from '@ipodhan/shared/utils/chittorgarh-fill';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import {
  readChittorgarhFinancialData,
  readChittorgarhFinancialPeriods,
  readChittorgarhKpiPeriods,
} from '../scrapers/chittorgarh-detail-financials.js';
import { readChittorgarhIssuerPageName } from '../scrapers/chittorgarh-detail-issuer-contact.js';
import { makePageJudge } from './page-link-gate.js';
import {
  planChittorgarhFill,
  provenanceKey,
  type FillCell,
  type FillPlan,
  type FillPlanInput,
  type StoredProvenance,
} from './chittorgarh-value-fill-plan.js';

export const VALUE_FILL_PAGES_PER_CYCLE = 25;
export const VALUE_FILL_REREAD_SECONDS = 6 * 60 * 60;
export const VALUE_FILL_RETRY_SECONDS = 60 * 60;

export interface ValueFillCandidate {
  ipoId: string;
  slug: string;
  companyName: string;
  verifierUrl: string;
}

export type ValueFillStored = Pick<
  FillPlanInput,
  'statements' | 'financialData' | 'provenance' | 'receipts' | 'finalDocumentFiled' | 'adminHeld'
>;

export interface ValueFillDeps {
  loadCandidates(): Promise<ValueFillCandidate[]>;
  /** True when this IPO was read recently. */
  recentlyRead(ipoId: string): Promise<boolean>;
  markRead(ipoId: string, seconds: number): Promise<void>;
  fetchHtml(url: string): Promise<string>;
  pageIsOwn(ipoId: string, url: string, html: string): Promise<boolean>;
  loadStored(ipoId: string): Promise<ValueFillStored>;
  write(c: ValueFillCandidate, plan: FillPlan): Promise<void>;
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
  for (const c of all) {
    if (await deps.recentlyRead(c.ipoId)) continue;
    if (s.read >= pagesPerCycle) {
      s.deferred++;
      continue;
    }
    s.read++;
    try {
      const html = await deps.fetchHtml(c.verifierUrl);
      const name = readChittorgarhIssuerPageName(html);
      const own = !!name && normalizeCompanyNameForMatching(name) === normalizeCompanyNameForMatching(c.companyName)
        && (await deps.pageIsOwn(c.ipoId, c.verifierUrl, html));
      if (!own) {
        s.notOwnPage.push(c.slug);
      } else {
        const plan = planChittorgarhFill({
          table: readChittorgarhFinancialPeriods(html),
          reads: readChittorgarhFinancialData(html),
          kpi: readChittorgarhKpiPeriods(html),
          ...(await deps.loadStored(c.ipoId)),
        });
        await deps.write(c, plan);
        const cells = cellsOf(plan);
        s.filled += cells.filter((x) => x.value !== null && !x.same).length;
        s.cleared += cells.filter((x) => x.value === null).length;
        if (plan.skipped.length > 0) deps.logger.info({ slug: c.slug, skipped: plan.skipped }, 'chittorgarh value fill: left blank');
      }
      await deps.markRead(c.ipoId, VALUE_FILL_REREAD_SECONDS);
    } catch (err) {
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

/** Live wiring: database, admin holds (inside the repositories), provenance and cache. The decisions are above. */
export function makeChittorgarhValueFillDeps(args: {
  db: NodePgDatabase<typeof schema>;
  redis: Redis;
  fetchHtml: (url: string) => Promise<string>;
  logger: ValueFillDeps['logger'];
}): ValueFillDeps {
  const { db, redis } = args;
  const fieldSources = new FieldSourcesRepository(db, redis);
  const statements = new FinancialStatementsRepository(db, redis);
  const financialData = new FinancialDataRepository(db, redis);
  const memo = (ipoId: string) => `chittorgarh-value-fill:${ipoId}`;
  const rowsOf = async (query: ReturnType<typeof sql>) => (await db.execute(query)).rows as Array<Record<string, unknown>>;

  const mark = async (c: ValueFillCandidate, tableName: string, rowKey: string, cell: FillCell, fetchedAt: string) => {
    if (cell.value === null) return;
    await fieldSources.trackFieldUpdate({
      ipoId: c.ipoId, tableName, rowKey, fieldName: cell.column, source: 'CHITTORGARH', confidence: 60,
      dataLineage: { method: CHITTORGARH_FILL_METHOD, value: cell.value, url: c.verifierUrl, fetchedAt },
      updatedBy: 'CHITTORGARH_VALUE_FILL',
    } as never);
  };
  const changes = (cells: FillCell[]) => Object.fromEntries(cells.filter((x) => !x.same).map((x) => [x.column, x.value]));

  return {
    async loadCandidates() {
      return (await rowsOf(sql`
        select id::text as "ipoId", slug, company_name as "companyName", verifier_url as "verifierUrl"
          from ${schema.ipos}
         where verifier_url like 'https://www.chittorgarh.com/ipo/%' and hidden_at is null
           and (status::text in ('OPEN','UPCOMING') or close_date >= (now() at time zone 'Asia/Kolkata')::date - 30)
         order by (status::text = 'OPEN') desc, coalesce(close_date, open_date) desc nulls last`)) as unknown as ValueFillCandidate[];
    },
    // Redis is best effort: unreadable means read the page again.
    recentlyRead: async (ipoId) => redis.get(memo(ipoId)).then((v) => v !== null, () => false),
    markRead: async (ipoId, seconds) => {
      await redis.set(memo(ipoId), '1', 'EX', seconds).catch((err) => args.logger.warn({ ipoId, err }, 'chittorgarh value fill: memo not set'));
    },
    fetchHtml: args.fetchHtml,
    pageIsOwn: makePageJudge(db as never),
    async loadStored(ipoId) {
      const [data] = await rowsOf(sql`select to_jsonb(f) as row from financial_data f where f.ipo_id = ${ipoId}::uuid`);
      const stored = await statements.listByIpo(ipoId);
      const sources = await rowsOf(sql`
        select table_name, coalesce(row_key, '') as row_key, field_name, source::text as source,
               data_lineage->>'method' as method, data_lineage->>'value' as value
          from field_sources where ipo_id = ${ipoId}::uuid and table_name in ('financial_data', 'financial_statements')`);
      const provenance = new Map<string, StoredProvenance>(
        sources.map((r) => {
          const marked = r.method === CHITTORGARH_FILL_METHOD;
          return [
            provenanceKey(String(r.table_name), String(r.row_key), String(r.field_name)),
            { source: String(r.source), marked, ...(marked ? { markedValue: String(r.value) } : {}) },
          ];
        })
      );
      const evidence = await loadFigureEvidence(db, ipoId);
      // `to_jsonb` names columns in snake case; the plan reads property names.
      const row = data?.row as Record<string, unknown> | undefined;
      const camel = row
        ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase()), v as string | number | null]))
        : null;
      return {
        statements: stored,
        financialData: camel,
        provenance,
        receipts: evidence.receipts,
        finalDocumentFiled: evidence.documentTypes.some((t) => t === 'RHP' || t === 'PROSPECTUS'),
        adminHeld: evidence.adminHeld,
      };
    },
    async write(c, plan) {
      const fetchedAt = (await readDatabaseNow(db)).toISOString();
      // The mark goes first: a value write that then fails leaves a mark that matches nothing.
      for (const fill of plan.statements) {
        for (const cell of fill.cells) await mark(c, 'financial_statements', fill.rowKey, cell, fetchedAt);
        const patch = changes(fill.cells);
        if (Object.keys(patch).length === 0) continue;
        await statements.upsert(
          {
            ipoId: c.ipoId, fiscalYear: fill.fiscalYear, basis: fill.basis, unit: fill.unit,
            ...(fill.isNewRow ? { periodEnd: fill.periodEnd, isConsolidated: fill.isConsolidated } : {}),
            ...patch,
          } as never,
          'CHITTORGARH'
        );
      }
      for (const cell of plan.financialData) await mark(c, 'financial_data', '', cell, fetchedAt);
      const patch = changes(plan.financialData);
      if (Object.keys(patch).length > 0) await financialData.upsert({ ipoId: c.ipoId, ...patch } as never);
      await financialData.stampKpiPeriods(c.ipoId, plan.kpiStamps);
    },
    logger: args.logger,
  };
}
