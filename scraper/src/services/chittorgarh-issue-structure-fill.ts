/**
 * E-cg-fill-structure / D94: share structure, reservation, market maker, refund and credit dates and
 * objective amounts from the IPO's own Chittorgarh page, the last-ranked source. Reads open and
 * upcoming issues and those closed in the last month; rows are read again daily so a changed page is followed.
 * Older issues are postponed (owner, 24 Dec 2026).
 */
import type { Redis } from 'ioredis';
import { sql, eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { readDatabaseNow } from '@ipodhan/shared/db/database-clock';
import { IPORepository } from '@ipodhan/shared';
import { IpoValuationRepository } from '@ipodhan/shared/repositories/ipo-valuation-repository';
import { gateNewFieldWrite } from '@ipodhan/shared/write-path';
import { CHITTORGARH_FILL_METHOD } from '@ipodhan/shared/utils/chittorgarh-fill';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { readChittorgarhIssueStructure } from '../scrapers/chittorgarh-detail-issue-structure.js';
import { readChittorgarhSellers } from '../scrapers/chittorgarh-detail-sellers.js';
import { sellerFingerprint } from './chittorgarh-sellers-plan.js';
import { rowKeyForName } from '@ipodhan/shared/utils/company-name-normalizer';
import { readChittorgarhIssuerPageName } from '../scrapers/chittorgarh-detail-issuer-contact.js';
import { makePageJudge } from './page-link-gate.js';
import { ChittorgarhPageNotAsked } from './chittorgarh-page-reader.js';
import { loadRefusedNumbers } from './chittorgarh-document-refusals.js';
import { lockStoredRows, storedFingerprint } from './chittorgarh-fill-guard.js';
import { invalidateIPOCaches } from './cache-invalidator.js';
import { readChittorgarhAnchor } from '../scrapers/chittorgarh-detail-anchor.js';
import { planAnchorFill, anchorFingerprint, type AnchorContext, type AnchorFill } from './chittorgarh-anchor-plan.js';
import type { ReportPage } from './chittorgarh-page-link-plan.js';
import {
  impossibleTimetableDate,
  planIssueStructureFill,
  reservationFingerprint,
  type ColumnPlan,
  type LastWritten,
  type StoredStructure,
} from './chittorgarh-issue-structure-plan.js';
import { loadFilingPages } from './chittorgarh-filing-pages.js';
import type { FilingPages } from './chittorgarh-filing-proof.js';
import type { DotsContext } from './chittorgarh-dots-reservation.js';
import { hasUncheckedCorrigendum } from './unchecked-corrigendum.js';
import { isSameCompanyPageName } from './chittorgarh-page-name.js';

export const STRUCTURE_FILL_BY = 'CHITTORGARH_ISSUE_STRUCTURE_FILL';
export const STRUCTURE_PAGES_PER_CYCLE = 25;
/** "Closed in the last month". */
export const RECENTLY_CLOSED_DAYS = 31;
const CONFIDENCE = 70;
const OBJECTIVE_AMOUNTS = 'objectivesAmount';
const REREAD_AFTER_MS = 20 * 60 * 60 * 1000;
const TRIED_MEMO_SECONDS = 90 * 24 * 60 * 60;
/** A page that could not be read comes due again after this, not after the re-read window (R-group14 W2). */
const FAILED_RETRY_MS = 2 * 60 * 60 * 1000;

export interface StructureCandidate {
  id: string;
  slug: string;
  companyName: string;
  verifierUrl: string;
  /** Open or upcoming. */
  current?: boolean;
}

export interface StructureFillDeps {
  loadCandidates(): Promise<StructureCandidate[]>;
  lastTriedAt(ipoId: string): Promise<number | null>;
  markTried(ipoId: string, at: number): Promise<void>;
  now?: () => number;
  fetchHtml(url: string): Promise<string>;
  pageIsOwn(ipoId: string, url: string, html: string): Promise<boolean>;
  loadStored(ipoId: string): Promise<{ stored: StoredStructure; last: LastWritten; anchor: AnchorContext; dots?: DotsContext; snapshot?: string }>;
  /** D104: the IPO's own RHP or prospectus text. */
  loadFilingPages(ipoId: string): Promise<FilingPages>;
  /** OD-306: the text of the newest of those filings alone. */
  loadNewestFilingPages(ipoId: string): Promise<FilingPages>;
  /**
   * Writes the plan under admin holds, with a CHITTORGARH source row per value. Returns `table.column` written, or
   * null when the stored rows are no longer the ones `snapshot` was taken from: nothing is written.
   */
  apply(candidate: StructureCandidate, plan: ColumnPlan & { anchor: AnchorFill | null }, snapshot?: string): Promise<string[] | null>;
  logger: { info(o: unknown, m: string): void; warn(o: unknown, m: string): void };
}

export interface StructureFillSummary {
  candidates: number;
  read: number;
  filledIds: string[];
  written: Record<string, number>;
  refused: Array<{ slug: string; reason: string }>;
  identityMismatch: string[];
  failed: Array<{ slug: string; cause: string }>;
  systemicFailure: boolean;
}

/** The new-field write check (D53/D55): a value that fails is left out of the plan. */
export function gatePlan(plan: ColumnPlan, stored: StoredStructure, ipoId: string, companyName: string): string[] {
  const impossible: string[] = [];
  for (const column of ['initiationOfRefundsDate', 'creditOfSharesDate'] as const) {
    const why = impossibleTimetableDate(column, plan.ipo_details[column], stored.ipos);
    if (why === null) continue;
    delete plan.ipo_details[column];
    impossible.push(`${column}: ${why}`);
  }
  const values: Record<string, unknown> = { ...plan.ipo_details };
  if (plan.ipos.companyWebsite) values.companyWebsite = plan.ipos.companyWebsite;
  // An empty set takes this job's own rows back; there is no value to check.
  if (plan.reservationSet?.length) values.reservation = plan.reservationSet;
  if (plan.sellerSet?.length) values.sellingShareholders = plan.sellerSet;
  const gate = gateNewFieldWrite({ door: 'cg-issue-structure-fill', source: 'CHITTORGARH', ipoId, values, context: {
    companyName,
    // Refund and credit dates are ordered against these (D16, D60); the refund date is this write's, else the stored one.
    closeDate: stored.ipos.closeDate ?? null,
    allotmentDate: stored.ipos.allotmentDate ?? null,
    refundDate: (plan.ipo_details.initiationOfRefundsDate ?? stored.details?.initiationOfRefundsDate ?? null) as string | null,
  } });
  for (const field of gate.refused) {
    delete plan.ipo_details[field];
    if (field === 'companyWebsite') delete plan.ipos.companyWebsite;
    if (field === 'reservation') plan.reservationSet = null;
    if (field === 'sellingShareholders') plan.sellerSet = null;
  }
  return [...impossible, ...gate.findings.filter((f) => gate.refused.includes(f.field)).map((f) => `${f.field}: ${f.message}`)];
}

export async function runIssueStructureFillJob(
  deps: StructureFillDeps,
  opts: { pagesPerCycle?: number } = {}
): Promise<StructureFillSummary> {
  const cap = opts.pagesPerCycle ?? STRUCTURE_PAGES_PER_CYCLE;
  const now = deps.now ?? Date.now;
  const s: StructureFillSummary = {
    candidates: 0, read: 0, filledIds: [], written: {}, refused: [], identityMismatch: [], failed: [], systemicFailure: false,
  };
  const all = await deps.loadCandidates();
  s.candidates = all.length;
  const due = (await Promise.all(all.map(async (c) => ({ c, last: (await deps.lastTriedAt(c.id)) ?? 0 }))))
    .filter((r) => now() - r.last >= REREAD_AFTER_MS)
    // Open and upcoming first, then least recently tried.
    .sort((a, b) => Number(b.c.current ?? false) - Number(a.c.current ?? false) || a.last - b.last);
  for (const { c } of due) {
    if (s.read >= cap) break;
    s.read++;
    try {
      let html: string;
      try {
        html = await deps.fetchHtml(c.verifierUrl);
      } catch (err) {
        // Not a read: due again shortly, behind the rows never asked for.
        if (!(err instanceof ChittorgarhPageNotAsked)) await deps.markTried(c.id, now() - REREAD_AFTER_MS + FAILED_RETRY_MS);
        throw err;
      }
      await deps.markTried(c.id, now());
      const pageName = readChittorgarhIssuerPageName(html);
      if (!isSameCompanyPageName(pageName, c.companyName) || !(await deps.pageIsOwn(c.id, c.verifierUrl, html))) {
        s.identityMismatch.push(`${c.slug}~${pageName}`);
        continue;
      }
      const page = readChittorgarhIssueStructure(html);
      const { stored, last, anchor, dots, snapshot } = await deps.loadStored(c.id);
      const sellers = readChittorgarhSellers(html);
      const anchorPlan = planAnchorFill(readChittorgarhAnchor(html), anchor);
      const filings = await deps.loadFilingPages(c.id);
      const newest = await deps.loadNewestFilingPages(c.id);
      const plan = { ...planIssueStructureFill(page, stored, last, sellers, filings, dots, newest), anchor: anchorPlan.write };
      const reasons = [...page.refused, ...sellers.refused, ...plan.disagreements, ...gatePlan(plan, stored, c.id, c.companyName), ...(anchorPlan.refused ? [anchorPlan.refused] : [])];
      for (const reason of reasons) s.refused.push({ slug: c.slug, reason });
      const wrote = await deps.apply(c, plan, snapshot);
      if (wrote === null) {
        // Another writer got there first: due again on the next cycle.
        await deps.markTried(c.id, 0);
        deps.logger.info({ slug: c.slug }, 'issue structure fill: stored values changed since they were read');
        continue;
      }
      if (wrote.length === 0) continue;
      s.filledIds.push(c.id);
      for (const key of wrote) s.written[key] = (s.written[key] ?? 0) + 1;
    } catch (err) {
      if (err instanceof ChittorgarhPageNotAsked) {
        s.read--;
        continue;
      }
      s.failed.push({ slug: c.slug, cause: err instanceof Error ? err.message : String(err) });
      deps.logger.warn({ ipoId: c.id, slug: c.slug, source: 'CHITTORGARH', err }, 'issue structure fill: failed');
    }
  }
  s.systemicFailure = s.read >= 3 && s.failed.length * 2 >= s.read;
  deps.logger.info({ ...s, filledIds: s.filledIds.length }, 'issue structure fill complete');
  return s;
}

/** D106: what the dots checks need beside the page. Exchange readings carry a scope; a Chittorgarh one does not. */
async function readDotsContext(
  dbx: any,
  ipoId: string,
  percentages: DotsContext['percentages'],
  offer: { priceCap: number | null; lotSize: number | null }
): Promise<DotsContext> {
  const [flags] = (await dbx.execute(sql`
    select exists(select 1 from field_extraction_failures f
                   where f.ipo_id = ${ipoId}::uuid and f.table_name = 'ipo_details' and f.field_name = 'qibSharesOffered'
                     and f.rule_id = 'NOT_PRINTED' and f.resolved_at is null
                     and f.cause ~ '^(RHP|PROSPECTUS) rsv_qib: category_counts_printed_blank$') as "printedBlank",
           exists(select 1 from documents d
                   where d.ipo_id = ${ipoId}::uuid and d.is_active is not false and d.type::text = 'PROSPECTUS') as "finalProspectus",
           (select s.shares_offered from subscriptions s
             where s.ipo_id = ${ipoId}::uuid and s.scope is not null and s.shares_offered > 0
             order by s.timestamp desc limit 1) as "exchangeOffered",
           (select s.employee_shares_offered from subscriptions s
             where s.ipo_id = ${ipoId}::uuid and s.scope is not null and s.shares_offered > 0
             order by s.timestamp desc limit 1) as "exchangeEmployee"`)).rows as Array<{ printedBlank: boolean; finalProspectus: boolean; exchangeOffered: string | number | null; exchangeEmployee: string | number | null }>;
  return {
    printedBlank: flags?.printedBlank === true,
    finalProspectus: flags?.finalProspectus === true,
    uncheckedCorrigendum: await hasUncheckedCorrigendum(dbx, ipoId),
    percentages,
    ...offer,
    exchangeOffered: flags?.exchangeOffered == null ? null : Number(flags.exchangeOffered),
    exchangeEmployee: flags?.exchangeEmployee == null ? null : Number(flags.exchangeEmployee),
  };
}

/** Uncached, on the connection given: the decision and the check inside the write read the same way (W3). */
async function readStored(dbx: any, ipoId: string) {
  const [ipo] = await dbx.select().from(schema.ipos).where(eq(schema.ipos.id, ipoId));
  const [details] = await dbx.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, ipoId));
  const valuations = await dbx.select().from(schema.ipoValuation).where(eq(schema.ipoValuation.ipoId, ipoId));
  const reservation = await dbx.select().from(schema.ipoReservation).where(eq(schema.ipoReservation.ipoId, ipoId));
  // The row the page reads (web printed-valuation.ts).
  const valuation = valuations.find((v: any) => v.pricingEvent === 'PROSPECTUS') ?? valuations[0] ?? null;
  const receipted = await dbx.execute(
    sql`select r.table_name as "table", r.field_name as field, r.value, d.type::text as "docType", d.is_active as "isActive"
          from document_field_receipts r join documents d on d.id = r.document_id
         where d.ipo_id = ${ipoId}::uuid and r.table_name in ('ipos', 'ipo_details', 'ipo_valuation')
           and (r.table_name <> 'ipo_valuation' or r.row_key = ${valuation?.pricingEvent ?? 'PRICE_BAND_AD'})
         -- The plan takes the first receipt of a document type, so the newest document of a type comes first.
         order by d.is_active desc, coalesce(d.filing_date, d.created_at::date) desc, d.sequence_number desc, d.created_at desc, d.id`
  );
  const stored: StoredStructure = {
    receipts: receipted.rows as NonNullable<StoredStructure['receipts']>,
    ipos: { objectives: ipo.objectives, companyName: ipo.companyName, companyWebsite: ipo.companyWebsite, closeDate: ipo.closeDate, allotmentDate: ipo.allotmentDate },
    details: details ?? null,
    valuation,
    reservation,
    sellers: await dbx.select().from(schema.ipoSellingShareholders).where(eq(schema.ipoSellingShareholders.ipoId, ipoId)),
  };
  const written = new Map<string, unknown>();
  // Not the repository's cached read: ownership is decided on what is stored now.
  const remember = async (table: string, field: string, rowKey = '') => {
    const [prior] = (await dbx.execute(
      sql`select source::text as source, data_lineage as lineage from field_sources
           where ipo_id = ${ipoId}::uuid and table_name = ${table} and field_name = ${field} and row_key = ${rowKey}`
    )).rows as Array<{ source: string; lineage: { method?: string; value?: string; serials?: number[] } | null }>;
    const lineage = prior?.lineage;
    if (prior?.source !== 'CHITTORGARH' || lineage?.method !== CHITTORGARH_FILL_METHOD) return;
    const key = table === 'ipo_reservation' && rowKey ? `${table}.${field}:${rowKey}` : `${table}.${field}`;
    written.set(key, field === OBJECTIVE_AMOUNTS ? { json: lineage.value, serials: lineage.serials ?? [] } : lineage.value);
  };
  await remember('ipos', OBJECTIVE_AMOUNTS);
  await remember('ipos', 'companyWebsite');
  for (const f of ['sharesPreIssue', 'sharesPostIssue', 'qibSharesOffered', 'niiSharesOffered', 'retailSharesOffered', 'employeeSharesOffered', 'retailMaxAllottees', 'marketMakerShares', 'marketMakerName', 'initiationOfRefundsDate', 'creditOfSharesDate']) await remember('ipo_details', f);
  if (valuation) for (const f of ['totalSharesAtCap', 'freshSharesAtCap', 'ofsShares']) await remember('ipo_valuation', f, valuation.pricingEvent);
  await remember('ipo_reservation', 'rows');
  for (const row of reservation) await remember('ipo_reservation', 'maxAllottees', row.category);
  await remember('ipo_selling_shareholders', 'rows');
  await remember('anchor_investors', 'row');
  const [anchorRow] = await dbx.select().from(schema.anchorInvestors).where(eq(schema.anchorInvestors.ipoId, ipoId));
  const anchor: AnchorContext = {
    stored: anchorRow ?? null,
    lastWritten: written.get('anchor_investors.row') as string | undefined,
    priceMin: ipo.priceRangeMin,
    priceMax: ipo.priceRangeMax,
    openDate: ipo.openDate,
  };
  stored.refusals = await loadRefusedNumbers(dbx, ipoId);
  const dots = await readDotsContext(dbx, ipoId, (details?.allocationPct ?? null) as DotsContext['percentages'], {
    priceCap: ipo.priceRangeMax ?? null,
    lotSize: ipo.lotSize ?? null,
  });
  const last: LastWritten = (table, field) => written.get(`${table}.${field}`);
  return { stored, anchor, last, dots, snapshot: storedFingerprint({ stored, written, anchor, dots }) };
}

/**
 * The stored text of the newest filing: the prospectus when one is on file, else the RHP. A newest filing with no
 * stored text gives nothing, never an older one's pages.
 */
async function loadNewestFilingPages(dbx: any, ipoId: string): Promise<FilingPages> {
  const result = (await dbx.execute(sql`
    select p.text from document_pages p join documents d on d.id = p.document_id
     where d.ipo_id = ${ipoId}::uuid and d.is_active
       and d.type::text = (select n.type::text from documents n
                            where n.ipo_id = ${ipoId}::uuid and n.is_active and n.type::text in ('RHP', 'PROSPECTUS')
                            order by (n.type::text = 'PROSPECTUS') desc limit 1)
     order by d.id, p.page_number`)) as { rows: Array<{ text: string }> };
  return result.rows.map((r) => r.text);
}

/** Live wiring. The decisions are in the plan module. */
export function makeIssueStructureFillDeps(args: {
  db: any;
  redis: Redis;
  filterPatchUnderHold: (tx: any, ipoId: string, table: string, patch: Record<string, unknown>) => Promise<{ patch: Record<string, unknown>; hold: { hidden?: boolean } | null }>;
  fieldSources: { withDb(tx: any): { trackFieldUpdate(input: never): Promise<unknown> } };
  fetchHtml: (url: string) => Promise<string>;
  listPages?: () => Promise<readonly ReportPage[]>;
  logger: StructureFillDeps['logger'];
  today?: () => string;
}): StructureFillDeps {
  const { db, redis, fieldSources } = args;
  const tried = (id: string) => `cg-issue-structure:last-tried:${id}`;

  return {
    async loadCandidates() {
      const today = args.today?.() ?? istDayIso(new Date());
      const res = await db.execute(
        sql`select id::text as id, slug, company_name as "companyName", verifier_url as "verifierUrl",
                   status::text in ('OPEN','UPCOMING') as current
            from ${schema.ipos}
            where verifier_url like 'https://www.chittorgarh.com/ipo/%'
              and status::text <> 'WITHDRAWN' and offering_type::text = 'IPO'
              and (status::text in ('OPEN','UPCOMING') or close_date >= ${today}::date - ${RECENTLY_CLOSED_DAYS}::int)
            order by open_date desc nulls first`
      );
      return res.rows as StructureCandidate[];
    },
    async lastTriedAt(id) { return Number(await redis.get(tried(id))) || null; },
    async markTried(id, at) { await redis.set(tried(id), String(at), 'EX', TRIED_MEMO_SECONDS); },
    fetchHtml: args.fetchHtml,
    pageIsOwn: makePageJudge(db, args.listPages),

    loadStored: (ipoId) => readStored(db, ipoId),
    loadFilingPages: (ipoId) => loadFilingPages(db, ipoId),
    loadNewestFilingPages: (ipoId) => loadNewestFilingPages(db, ipoId),

    async apply(c, plan, snapshot) {
      const nothing = [plan.ipos, plan.ipo_details, plan.ipo_valuation].every((p) => Object.keys(p).length === 0)
        && !plan.reservationSet && plan.reservationAllottees.length === 0 && !plan.sellerSet && !plan.anchor;
      if (nothing) return [];
      // One transaction: a value without its source row would look like someone else's and never refresh.
      const wrote: string[] | null = await db.transaction(async (tx: any) => {
        await lockStoredRows(tx, c.id, ['ipo_details', 'ipo_valuation', 'ipo_reservation', 'ipo_selling_shareholders', 'anchor_investors']);
        if (snapshot !== undefined && (await readStored(tx, c.id)).snapshot !== snapshot) return null;
        const out: string[] = [];
        const fetchedAt = (await readDatabaseNow(tx)).toISOString();
        const track = async (tableName: string, fieldName: string, value: unknown, rowKey = '', extra: Record<string, unknown> = {}) => {
          await fieldSources.withDb(tx).trackFieldUpdate({
            ipoId: c.id, tableName, rowKey, fieldName, source: 'CHITTORGARH', confidence: CONFIDENCE,
            dataLineage: { method: CHITTORGARH_FILL_METHOD, url: c.verifierUrl, fetchedAt, value: String(value), ...extra },
            updatedBy: STRUCTURE_FILL_BY,
          } as never);
          out.push(`${tableName}.${fieldName}`);
        };
        const { patch, hold } = await args.filterPatchUnderHold(tx, c.id, 'ipos', { ...plan.ipos });
        if (!hold || hold.hidden) return [];
        if (Object.keys(patch).length > 0) {
          await new IPORepository(tx, redis).update(c.id, patch as never, { honourProtection: { source: 'CHITTORGARH' } });
          // Objectives keep the document's source row: only the amounts are this job's, filed beside it.
          if (patch.objectives) await track('ipos', OBJECTIVE_AMOUNTS, JSON.stringify(patch.objectives), '', { serials: plan.objectiveSerials });
          if (patch.companyWebsite) await track('ipos', 'companyWebsite', patch.companyWebsite);
        }
        for (const [table, rowKey, values] of [['ipo_details', '', plan.ipo_details], ['ipo_valuation', plan.pricingEvent, plan.ipo_valuation]] as const) {
          if (Object.keys(values).length === 0) continue;
          const res = await new IPORepository(tx, redis).writeChildRowFields(table, c.id, rowKey, values, 'CHITTORGARH');
          if (!res.written) continue;
          for (const [field, value] of Object.entries(values)) {
            if (res.dropped.includes(field)) continue;
            // A count taken back for another offer total keeps its reason on the source row.
            await track(table, field, value, rowKey, value === null && plan.withheld[field] ? { withheld: plan.withheld[field] } : {});
          }
        }
        const reservationHeld = plan.reservationSet || plan.reservationAllottees.length > 0
          ? Object.keys((await args.filterPatchUnderHold(tx, c.id, 'ipo_reservation', { reservation: true })).patch).length === 0
          : false;
        if (plan.reservationSet && !reservationHeld) {
          await tx.delete(schema.ipoReservation).where(eq(schema.ipoReservation.ipoId, c.id));
          const rows = plan.reservationSet.length === 0 ? [] : await tx.insert(schema.ipoReservation)
            .values(plan.reservationSet.map((r) => ({ ipoId: c.id, category: r.category, shares: r.shares, maxAllottees: r.maxAllottees })))
            .returning();
          await track('ipo_reservation', 'rows', reservationFingerprint(rows));
        }
        for (const a of reservationHeld ? [] : plan.reservationAllottees) {
          await tx.update(schema.ipoReservation).set({ maxAllottees: a.maxAllottees, updatedAt: sql`now()` })
            .where(eq(schema.ipoReservation.id, a.id));
          await track('ipo_reservation', 'maxAllottees', a.maxAllottees, a.category);
        }
        const sellersHeld = plan.sellerSet
          ? Object.keys((await args.filterPatchUnderHold(tx, c.id, 'ipo_selling_shareholders', { sellingShareholders: true })).patch).length === 0
          : false;
        if (plan.sellerSet && !sellersHeld) {
          const byName = plan.sellerSet.flatMap((s) => {
            const normalizedName = rowKeyForName(s.name);
            return normalizedName ? [{ ...s, ipoId: c.id, normalizedName, amountInr: s.amountInr === null ? null : s.amountInr.toFixed(2) }] : [];
          });
          // Two names that fold to one key would drop a seller: take the whole list or none of it.
          if (byName.length === plan.sellerSet.length && new Set(byName.map((r) => r.normalizedName)).size === byName.length) {
            await tx.delete(schema.ipoSellingShareholders).where(eq(schema.ipoSellingShareholders.ipoId, c.id));
            const rows = byName.length === 0 ? [] : await tx.insert(schema.ipoSellingShareholders).values(byName).returning();
            await track('ipo_selling_shareholders', 'rows', sellerFingerprint(rows));
          }
        }
        // The row is one unit: an admin hold on any of its figures leaves it all alone.
        if (plan.anchor) {
          const open = (await args.filterPatchUnderHold(tx, c.id, 'anchor_investors', { ...plan.anchor })).patch;
          if (Object.keys(open).length === Object.keys(plan.anchor).length) {
            const [row] = await tx.select({ id: schema.anchorInvestors.id }).from(schema.anchorInvestors).where(eq(schema.anchorInvestors.ipoId, c.id));
            if (row) await tx.update(schema.anchorInvestors).set({ ...plan.anchor, updatedAt: sql`now()` as unknown as Date }).where(eq(schema.anchorInvestors.id, row.id));
            else await tx.insert(schema.anchorInvestors).values({ ipoId: c.id, ...plan.anchor });
            await track('anchor_investors', 'row', anchorFingerprint(plan.anchor));
          }
        }
        return out;
      });
      // After the commit: a page read during the transaction would have cached the old values again.
      if (wrote && wrote.length > 0) {
        await new IpoValuationRepository(db, redis).invalidate(c.id);
        await invalidateIPOCaches(redis, c.id, c.slug);
      }
      return wrote;
    },
    logger: args.logger,
  };
}
