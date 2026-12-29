/**
 * E-kpi-part-year-return: name the full fiscal year behind each stored period figure, from the IPO's own Chittorgarh
 * page, and replace a stored part-year figure with the full year the page prints. Runs every scraper cycle, a few
 * pages at a time, only for open, upcoming and closed-in-the-last-7-days issues (requirement 1.17); older ones wait
 * for the one combined scan. A figure it cannot prove stays unstamped and is not shown.
 */
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { FieldSourcesRepository } from '@ipodhan/shared/repositories';
import { getFinancialDataKey } from '@ipodhan/shared/cache/cache-keys';
import * as schema from '@ipodhan/shared/db/schema';
import { PERIOD_FIELDS, isAdminFinal, provenYear, sameFigure, type KpiPeriods, type PeriodField, type PeriodStatementRow } from '@ipodhan/shared/utils/kpi-period';
import { readChittorgarhKpiPeriods, type KpiPeriodRead } from '../scrapers/chittorgarh-detail-financials.js';
import { readChittorgarhIssuerPageName } from '../scrapers/chittorgarh-detail-issuer-contact.js';
import { makePageJudge } from './page-link-gate.js';
import { ChittorgarhPageNotAsked } from './chittorgarh-page-reader.js';
import { isSameCompanyPageName } from './chittorgarh-page-name.js';
import { inRereadWindow } from './reread-window.js';

export const KPI_PERIOD_PAGES_PER_CYCLE = 25;
export const KPI_PERIOD_REREAD_MS = 20 * 60 * 60 * 1000;
/** A page that failed is asked again after this, behind the rows never read. */
export const KPI_PERIOD_RETRY_MS = 2 * 60 * 60 * 1000;
const COLUMN: Record<PeriodField, string> = {
  roe: 'roe', ronw: 'ronw', debtToEquity: 'debt_to_equity', preIpoEps: 'pre_ipo_eps', postIpoEps: 'post_ipo_eps', eps: 'eps', peRatio: 'pe_ratio',
};

export interface KpiPeriodDecision {
  /** Stamps to merge into `kpi_periods`, keyed by column. */
  stamps: KpiPeriods;
  /** Stored part-year or outdated page values to replace with the page's full-year value. */
  replace: Partial<Record<PeriodField, number>>;
}

/**
 * A value with no source record is unproven (OD-304), so the page's full-year figure may replace these ratios whatever
 * is stored. Earnings per share and P/E are not in the list: the source computes them, and OD-296 does not take them.
 */
const UNSOURCED_REPLACEABLE: ReadonlySet<PeriodField> = new Set(['roe', 'ronw']);

/** A stored figure and who gave it; `filed` when a document receipt of the IPO carries the same number. */
export type StoredKpi = Partial<Record<PeriodField, { value: number | null; source: string | null; filed?: boolean }>>;

/**
 * The one decision, pure. A stored value equal to the page's full-year cell is stamped. A different value is replaced
 * when the page itself wrote it (source CHITTORGARH), or nothing proves it: no source is recorded and it is a ratio or
 * it equals the page's part-year cell. A value an offer document's statements print for their latest full year, a
 * value with a document source or a document receipt, and an admin value are never replaced. Debt to equity takes
 * nothing from the page, not even its year (OD-334): the page's "Debt/Equity" is net debt to equity on some issues.
 */
export function decideKpiPeriods(
  stored: StoredKpi,
  periods: KpiPeriods | null,
  page: KpiPeriodRead,
  statements: readonly PeriodStatementRow[] = []
): KpiPeriodDecision {
  const out: KpiPeriodDecision = { stamps: {}, replace: {} };
  // A page whose full year is older than the document's cannot correct anything.
  const documentIsNewer = statements.some((r) => r.fiscalYear > page.fiscalYear && (!r.periodEnd || r.periodEnd.slice(5, 7) === '03'));
  for (const field of PERIOD_FIELDS) {
    const s = stored[field];
    const full = page.full[field];
    if (!s || s.value === null) continue;
    if (s.source === 'ADMIN') {
      // Debt to equity an admin saved before it needed a year carries no stamp; it is final (OD-102), so stamp it.
      if (field === 'debtToEquity' && !isAdminFinal(field, s.value, periods)) out.stamps[field] = { fy: null, v: s.value };
      continue;
    }
    if (field === 'debtToEquity') continue;
    if (full === undefined || isAdminFinal(field, s.value, periods)) continue;
    if (provenYear(field, s.value, periods, statements) !== null) continue;
    if (sameFigure(s.value, full)) {
      out.stamps[field] = { fy: page.fiscalYear, v: s.value };
      continue;
    }
    const partYear = field === 'roe' || field === 'ronw' ? page.partYear[field] ?? [] : [];
    const unproven =
      s.source === null && (UNSOURCED_REPLACEABLE.has(field) || partYear.some((p) => sameFigure(p, s.value!)));
    if (s.filed || documentIsNewer || !(s.source === 'CHITTORGARH' || unproven)) continue;
    out.replace[field] = full;
    out.stamps[field] = { fy: page.fiscalYear, v: full };
  }
  return out;
}

export interface KpiPeriodCandidate {
  ipoId: string;
  slug: string;
  companyName: string;
  verifierUrl: string;
  status: string;
  closeDate: string | null;
  stored: StoredKpi;
  periods: KpiPeriods | null;
  statements?: readonly PeriodStatementRow[];
}

export interface KpiPeriodFillDeps {
  loadCandidates(): Promise<KpiPeriodCandidate[]>;
  fetchHtml(url: string): Promise<string>;
  pageIsOwn(ipoId: string, url: string, html: string): Promise<boolean>;
  /** Writes the replacements and stamps (with `checkedAt`) together; returns the replaced columns. */
  save(c: KpiPeriodCandidate, decision: KpiPeriodDecision, checkedAt: number): Promise<PeriodField[]>;
  logger: { info(o: object, m: string): void; warn(o: object, m: string): void };
  now?: () => number;
}

export interface KpiPeriodFillSummary {
  candidates: number;
  read: number;
  stamped: number;
  replaced: Array<{ slug: string; fields: PeriodField[] }>;
  unproven: string[];
  failed: Array<{ slug: string; cause: string }>;
  deferred: number;
  systemicFailure: boolean;
}

const unprovenRow = (c: KpiPeriodCandidate): boolean =>
  PERIOD_FIELDS.some((f) => {
    // Only an admin's debt to equity can still get a stamp here, so any other one is no reason to read the page.
    if (f === 'debtToEquity' && c.stored[f]?.source !== 'ADMIN') return false;
    const v = c.stored[f]?.value;
    return v !== null && v !== undefined && provenYear(f, v, c.periods, c.statements) === null && !isAdminFinal(f, v, c.periods);
  });

export async function runKpiPeriodFill(deps: KpiPeriodFillDeps, pagesPerCycle = KPI_PERIOD_PAGES_PER_CYCLE): Promise<KpiPeriodFillSummary> {
  // app-clock-ok: the re-read memo and its age are both this clock; never ordered against a database time
  const now = (deps.now ?? Date.now)();
  const s: KpiPeriodFillSummary = { candidates: 0, read: 0, stamped: 0, replaced: [], unproven: [], failed: [], deferred: 0, systemicFailure: false };
  const all = (await deps.loadCandidates()).filter((c) => inRereadWindow(c, new Date(now))).filter(unprovenRow);
  s.candidates = all.length;
  const due = all
    .filter((c) => now - (c.periods?.checkedAt ?? 0) >= KPI_PERIOD_REREAD_MS)
    // Stable: never-checked rows first, else the loader's order (most recently listed first).
    .sort((a, b) => (a.periods?.checkedAt ?? 0) - (b.periods?.checkedAt ?? 0));
  for (const c of due) {
    if (s.read >= pagesPerCycle) {
      s.deferred++;
      continue;
    }
    s.read++;
    try {
      const html = await deps.fetchHtml(c.verifierUrl);
      const name = readChittorgarhIssuerPageName(html);
      const own = isSameCompanyPageName(name, c.companyName)
        && (await deps.pageIsOwn(c.ipoId, c.verifierUrl, html));
      const page = own ? readChittorgarhKpiPeriods(html) : null;
      const decision = page ? decideKpiPeriods(c.stored, c.periods, page, c.statements) : { stamps: {}, replace: {} };
      const replaced = await deps.save(c, decision, now);
      s.stamped += Object.keys(decision.stamps).length;
      if (replaced.length > 0) s.replaced.push({ slug: c.slug, fields: replaced });
      if (Object.keys(decision.stamps).length === 0) s.unproven.push(c.slug);
    } catch (err) {
      if (err instanceof ChittorgarhPageNotAsked) {
        s.read--;
        s.deferred++;
        continue;
      }
      s.failed.push({ slug: c.slug, cause: err instanceof Error ? err.message : String(err) });
      deps.logger.warn({ ipoId: c.ipoId, slug: c.slug, err }, 'kpi period fill: failed');
      try {
        // app-clock-ok: the same re-read memo, dated so the row is due again after the retry gap
        await deps.save(c, { stamps: {}, replace: {} }, now - KPI_PERIOD_REREAD_MS + KPI_PERIOD_RETRY_MS);
      } catch (saveErr) {
        deps.logger.warn({ ipoId: c.ipoId, slug: c.slug, err: saveErr }, 'kpi period fill: the failed read could not be recorded');
      }
    }
  }
  s.systemicFailure = s.read >= 3 && s.failed.length * 2 >= s.read;
  deps.logger.info({ ...s, unproven: s.unproven.length, failed: s.failed.map((f) => `${f.slug}: ${f.cause}`) }, 'kpi period fill complete');
  return s;
}

/** Live wiring: database, admin holds, provenance and cache. The decisions are above. */
export function makeKpiPeriodFillDeps(args: {
  db: NodePgDatabase<typeof schema>;
  filterPatchUnderHold: (tx: any, ipoId: string, table: string, patch: Record<string, unknown>) => Promise<{ patch: Record<string, unknown>; hold: { hidden?: boolean } | null }>;
  redis: Redis;
  fetchHtml: (url: string) => Promise<string>;
  logger: KpiPeriodFillDeps['logger'];
}): KpiPeriodFillDeps {
  const { db } = args;
  const fieldSources = new FieldSourcesRepository(db, args.redis);
  return {
    async loadCandidates() {
      const res = await db.execute(
        sql`select i.id::text as id, i.slug, i.company_name as "companyName", i.verifier_url as "verifierUrl",
                   i.status::text as "status", i.close_date::text as "closeDate",
                   f.kpi_periods as "periods",
                   f.roe, f.ronw, f.debt_to_equity as "debtToEquity", f.pre_ipo_eps as "preIpoEps", f.post_ipo_eps as "postIpoEps", f.eps, f.pe_ratio as "peRatio",
                   (select jsonb_object_agg(s.field_name, s.source) from field_sources s
                     where s.ipo_id = i.id and s.table_name = 'financial_data' and coalesce(s.row_key, '') = '') as "sources",
                   (select jsonb_agg(jsonb_build_object('fiscalYear', st.fiscal_year, 'periodEnd', st.period_end,
                             'roe', st.roe, 'ronw', st.ronw, 'debtToEquity', st.debt_to_equity,
                             'epsBasic', st.eps_basic, 'epsDiluted', st.eps_diluted))
                      from financial_statements st where st.ipo_id = i.id) as "statements",
                   (select jsonb_agg(distinct r.field_name) from document_field_receipts r join documents d on d.id = r.document_id
                     where d.ipo_id = i.id and r.table_name = 'financial_data'
                       and case when r.value ~ '^-?[0-9]+([.][0-9]+)?$' then round(r.value::numeric, 2) = case r.field_name
                             when 'roe' then f.roe::numeric when 'ronw' then f.ronw::numeric when 'eps' then f.eps::numeric
                             when 'peRatio' then f.pe_ratio::numeric when 'preIpoEps' then f.pre_ipo_eps::numeric
                             when 'postIpoEps' then f.post_ipo_eps::numeric end end) as "filed"
            from ${schema.ipos} i join ${schema.financialData} f on f.ipo_id = i.id
            where i.verifier_url like 'https://www.chittorgarh.com/ipo/%' and i.hidden_at is null
              and coalesce(f.roe, f.ronw, f.debt_to_equity, f.pre_ipo_eps, f.post_ipo_eps, f.eps, f.pe_ratio) is not null
            order by coalesce(i.listing_date, i.open_date) desc nulls last`
      );
      return (res.rows as Array<Record<string, unknown>>).map((r) => {
        const sources = (r.sources ?? {}) as Record<string, string>;
        const filed = new Set((r.filed ?? []) as string[]);
        return {
          ipoId: String(r.id), slug: String(r.slug), companyName: String(r.companyName), verifierUrl: String(r.verifierUrl),
          status: String(r.status), closeDate: (r.closeDate ?? null) as string | null, periods: (r.periods ?? null) as KpiPeriods | null,
          statements: (r.statements ?? []) as PeriodStatementRow[],
          stored: Object.fromEntries(
            PERIOD_FIELDS.map((f) => [f, { value: r[f] === null || r[f] === undefined ? null : Number(r[f]), source: sources[f] ?? sources[COLUMN[f]] ?? null, filed: filed.has(f) }])
          ),
        };
      });
    },
    fetchHtml: args.fetchHtml,
    pageIsOwn: makePageJudge(db as never),
    async save(c, decision, checkedAt) {
      const replaced = await db.transaction(async (tx) => {
        const values = Object.fromEntries(Object.entries(decision.replace).map(([f, v]) => [f, String(v)]));
        const { patch, hold } = await args.filterPatchUnderHold(tx, c.ipoId, 'financial_data', values);
        if (hold?.hidden) return [];
        const kept = Object.keys(patch) as PeriodField[];
        // A held column keeps its value, so it gets no stamp for the page's value either.
        const stamps: KpiPeriods = { ...decision.stamps, checkedAt }; // app-clock-ok: the re-read memo, never compared with a database time
        for (const f of Object.keys(decision.replace) as PeriodField[]) if (!kept.includes(f)) delete stamps[f];
        for (const f of kept) {
          await tx.execute(sql`update financial_data set ${sql.raw(COLUMN[f])} = ${String(patch[f])} where ipo_id = ${c.ipoId}`);
        }
        await tx.execute(
          sql`update financial_data set kpi_periods = coalesce(kpi_periods, '{}'::jsonb) || ${JSON.stringify(stamps)}::jsonb where ipo_id = ${c.ipoId}`
        );
        return kept;
      });
      for (const f of replaced) {
        try {
          await fieldSources.trackFieldUpdate({
            ipoId: c.ipoId, tableName: 'financial_data', fieldName: f, source: 'CHITTORGARH', confidence: 60,
            dataLineage: { method: 'CHITTORGARH_DETAIL_PAGE', url: c.verifierUrl }, updatedBy: 'KPI_PERIOD_FILL',
          } as never);
        } catch (err) {
          args.logger.warn({ ipoId: c.ipoId, field: f, err }, 'kpi period fill: value written but its provenance row was NOT');
        }
      }
      await args.redis.del(getFinancialDataKey(c.ipoId));
      return replaced;
    },
    logger: args.logger,
  };
}
