/**
 * OD-241 (spec Appendix A rows 61-66): fill the six `ipo_details.company_*` columns from the IPO's own
 * Chittorgarh page, rank 2 below the offer document. The same read fills a blank `ipos.sector` (field 13,
 * rank 2): the field walk asks it only through the closed job's ten IPOs a night. One job serves the live cycle and the catch-up of stored
 * rows (OD-187: one decision, two callers): a row with a blank column is read again until it is filled. The step
 * runs about once a day and is capped, so reads rotate: the least recently tried row goes first.
 *
 * Guards: fill-only (a stored value, from a document or an admin, is never touched); the page must name the same
 * company as the stored row; only what the page prints is stored; an admin hold or hidden row is left alone.
 * A document read later replaces a value filled here (filing-persister `dropIssuerOutranked`).
 */
import { gateNewFieldWrite, withoutRefused } from '@ipodhan/shared/write-path';
import { makePageJudge } from './page-link-gate.js';
import { ChittorgarhPageNotAsked } from './chittorgarh-page-reader.js';
import type { ReportPage } from './chittorgarh-page-link-plan.js';
import { sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import {
  readChittorgarhIssuerContact,
  readChittorgarhIssuerPageName,
  type IssuerContactColumn,
} from '../scrapers/chittorgarh-detail-issuer-contact.js';
import { extractSectorFromDetailHtml } from '../scrapers/chittorgarh-detail-sector.js';
import { FieldSourcesRepository, IPORepository } from '@ipodhan/shared/repositories';
import type { Redis } from 'ioredis';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { webClaim } from './write-source-claims.js';
import { isSameCompanyPageName } from './chittorgarh-page-name.js';

export const ISSUER_CONTACT_COLUMNS: readonly IssuerContactColumn[] = [
  'companyAddress', 'companyCity', 'companyState', 'companyPincode', 'companyPhone', 'companyEmail',
];
export const ISSUER_CONTACT_CONFIDENCE = 80;
export const ISSUER_CONTACT_PAGES_PER_CYCLE = 25;
/** Shorter than the daily step, so the next day may retry; a rerun on the same day reads nothing twice. */
const REREAD_AFTER_MS = 20 * 60 * 60 * 1000;
const TRIED_MEMO_SECONDS = 90 * 24 * 60 * 60;
/** A page that could not be read comes due again after this, not after the re-read window (R-group14 W2). */
const FAILED_RETRY_MS = 2 * 60 * 60 * 1000;
/** A row that lacks only a city, state, pincode, phone or email is mostly a page that prints none: ask weekly. */
const MINOR_REREAD_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const FILL_NAME = 'CHITTORGARH_ISSUER_CONTACT_FILL';
/** Share of a run's reads that other issues get while open and upcoming ones lead. */
const OTHER_ISSUES_SHARE = 0.2;

export interface IssuerContactCandidate {
  id: string;
  slug: string;
  companyName: string;
  verifierUrl: string;
  /** The columns that are blank now. */
  blank: readonly IssuerContactColumn[];
  sectorBlank?: boolean;
  /** Open or upcoming: read ahead of other issues. */
  live?: boolean;
}

export interface IssuerContactFillDeps {
  loadCandidates(): Promise<IssuerContactCandidate[]>;
  /** Epoch ms of the last read attempt; null when never tried. */
  lastTriedAt(ipoId: string): Promise<number | null>;
  markTried(ipoId: string, at: number): Promise<void>;
  now?: () => number;
  fetchHtml(url: string): Promise<string>;
  /** OD-252: the stored-link judgement of the page just read. False = write nothing from it. */
  pageIsOwn(ipoId: string, url: string, html: string): Promise<boolean>;
  /** Writes only columns that are still blank, honouring admin holds; returns the columns it wrote. */
  fillIfNull(ipoId: string, values: Partial<Record<IssuerContactColumn, string>>): Promise<IssuerContactColumn[]>;
  /** Writes `ipos.sector` only while it is blank, honouring admin holds, with its provenance row. */
  fillSector(ipoId: string, sector: string, url: string): Promise<boolean>;
  trackFieldUpdate(row: Record<string, unknown>): Promise<void>;
  logger: { info(o: unknown, m: string): void; warn(o: unknown, m: string): void };
}

export interface IssuerContactFillSummary {
  candidates: number;
  read: number;
  skippedTriedRecently: number;
  filledIds: string[];
  columnsWritten: number;
  sectorIds: string[];
  /** slug -> reason: the page named another company, printed nothing usable, or a column was refused. */
  identityMismatch: Array<{ slug: string; pageName: string | null }>;
  refused: Array<{ slug: string; column: string; reason: string }>;
  nothingPrinted: string[];
  /** Slugs whose stored page link the judge refused (OD-252). */
  linkRefused: string[];
  failed: Array<{ slug: string; cause: string }>;
  deferredToNextCycle: number;
  /** Most of this cycle's page reads failed (site down, blocked): the step fails. One dead page does not. */
  systemicFailure: boolean;
}

const rereadAfter = (c: IssuerContactCandidate): number =>
  c.live || c.sectorBlank || c.blank.includes('companyAddress') ? REREAD_AFTER_MS : MINOR_REREAD_AFTER_MS;

/**
 * A blank industry hides a reader-visible block on other IPOs' pages; a blank phone does not. So four of every
 * five other-issue reads go to rows with no industry, and contact-only rows keep the fifth.
 */
function industryFirst(rows: IssuerContactCandidate[]): IssuerContactCandidate[] {
  const noSector = rows.filter((c) => c.sectorBlank);
  const rest = rows.filter((c) => !c.sectorBlank);
  const out: IssuerContactCandidate[] = [];
  for (let i = 0, j = 0; i < noSector.length || j < rest.length; i += 4, j++) {
    out.push(...noSector.slice(i, i + 4), ...rest.slice(j, j + 1));
  }
  return out;
}

/**
 * Least recently tried first (never tried counts as oldest; ties keep the query's order). Open and upcoming issues
 * lead, but part of the cap is left for the others. Rows read within the last 20 h are left out.
 */
async function inReadOrder(all: IssuerContactCandidate[], deps: IssuerContactFillDeps, cap: number): Promise<IssuerContactCandidate[]> {
  const now = (deps.now ?? Date.now)();
  const due = (await Promise.all(all.map(async (c) => ({ c, last: (await deps.lastTriedAt(c.id)) ?? 0 }))))
    .filter((r) => now - r.last >= rereadAfter(r.c))
    .sort((a, b) => a.last - b.last)
    .map((r) => r.c);
  const live = due.filter((c) => c.live);
  const others = industryFirst(due.filter((c) => !c.live));
  const reserved = Math.floor(cap * OTHER_ISSUES_SHARE);
  const lead = cap - reserved;
  return [...live.slice(0, lead), ...others.slice(0, reserved), ...live.slice(lead), ...others.slice(reserved)];
}

export async function runIssuerContactFillJob(
  deps: IssuerContactFillDeps,
  opts: { pagesPerCycle?: number } = {}
): Promise<IssuerContactFillSummary> {
  const cap = opts.pagesPerCycle ?? ISSUER_CONTACT_PAGES_PER_CYCLE;
  const s: IssuerContactFillSummary = {
    candidates: 0, read: 0, skippedTriedRecently: 0, filledIds: [], columnsWritten: 0, sectorIds: [],
    identityMismatch: [], refused: [], nothingPrinted: [], linkRefused: [], failed: [], deferredToNextCycle: 0, systemicFailure: false,
  };
  const all = await deps.loadCandidates();
  s.candidates = all.length;
  const due = await inReadOrder(all, deps, cap);
  s.skippedTriedRecently = all.length - due.length;
  for (const c of due) {
    if (s.read >= cap) {
      s.deferredToNextCycle++;
      continue;
    }
    s.read++;
    try {
      let html: string;
      try {
        html = await deps.fetchHtml(c.verifierUrl);
      } catch (err) {
        // Not a read: due again shortly, behind the rows never asked for.
        if (!(err instanceof ChittorgarhPageNotAsked)) await deps.markTried(c.id, (deps.now ?? Date.now)() - rereadAfter(c) + FAILED_RETRY_MS);
        throw err;
      }
      // Before anything else can throw, so a write that fails still goes to the back of the queue.
      await deps.markTried(c.id, (deps.now ?? Date.now)());
      const pageName = readChittorgarhIssuerPageName(html);
      if (!isSameCompanyPageName(pageName, c.companyName)) {
        s.identityMismatch.push({ slug: c.slug, pageName });
        continue;
      }
      if (!(await deps.pageIsOwn(c.id, c.verifierUrl, html))) {
        s.linkRefused.push(c.slug);
        continue;
      }
      const values: Partial<Record<IssuerContactColumn, string>> = {};
      for (const col of c.blank) {
        const r = readChittorgarhIssuerContact(html, col);
        if ('value' in r) values[col] = String(r.value);
        else if ('refused' in r) s.refused.push({ slug: c.slug, column: col, reason: r.refused });
      }
      const sector = c.sectorBlank ? extractSectorFromDetailHtml(html) : null;
      if (sector && (await deps.fillSector(c.id, sector, c.verifierUrl))) s.sectorIds.push(c.id);
      // D56: address, phone and email are new page fields; one that fails its check is not stored.
      const gate = gateNewFieldWrite({ door: 'issuer-contact-fill', source: 'CHITTORGARH', ipoId: c.id, values, context: { companyName: c.companyName } });
      for (const f of gate.findings) if (gate.refused.includes(f.field)) s.refused.push({ slug: c.slug, column: f.field as IssuerContactColumn, reason: f.message });
      const passed = withoutRefused(values, gate.refused);
      const wrote = Object.keys(passed).length > 0 ? await deps.fillIfNull(c.id, passed) : [];
      if (wrote.length === 0) {
        if (!s.sectorIds.includes(c.id)) s.nothingPrinted.push(c.slug);
        continue;
      }
      s.filledIds.push(c.id);
      s.columnsWritten += wrote.length;
      for (const col of wrote) {
        try {
          await deps.trackFieldUpdate({
            ipoId: c.id, tableName: 'ipo_details', fieldName: col, source: 'CHITTORGARH', confidence: ISSUER_CONTACT_CONFIDENCE,
            dataLineage: { method: 'CHITTORGARH_DETAIL_PAGE', url: c.verifierUrl }, updatedBy: FILL_NAME,
          });
        } catch (err) {
          deps.logger.warn({ ipoId: c.id, col, err }, 'issuer contact fill: value written but its provenance row was NOT');
        }
      }
    } catch (err) {
      if (err instanceof ChittorgarhPageNotAsked) {
        s.read--;
        s.deferredToNextCycle++;
        continue;
      }
      s.failed.push({ slug: c.slug, cause: err instanceof Error ? err.message : String(err) });
      deps.logger.warn({ ipoId: c.id, slug: c.slug, err }, 'issuer contact fill: failed');
    }
  }
  s.systemicFailure = s.read >= 3 && s.failed.length * 2 >= s.read;
  deps.logger.info(
    { ...s, failed: s.failed.map((f) => `${f.slug}: ${f.cause}`), filledIds: s.filledIds.length, sectorIds: s.sectorIds.length, nothingPrinted: s.nothingPrinted.length, identityMismatch: s.identityMismatch.map((m) => `${m.slug}~${m.pageName}`) },
    'issuer contact fill complete'
  );
  return s;
}

/** Live wiring (database, protection, provenance, Redis memo) — kept thin; the decisions are above. */
export function makeIssuerContactJobDeps(args: {
  db: NodePgDatabase<typeof schema>;
  filterPatchUnderHold: (tx: any, ipoId: string, table: string, patch: Record<string, unknown>) => Promise<{ patch: Record<string, unknown>; hold: { hidden?: boolean } | null }>;
  insertDetailsRowIfMissing: (ipoId: string) => Promise<boolean>;
  fieldSources: { trackFieldUpdate(input: never): Promise<unknown> };
  redis: Redis;
  fetchHtml: (url: string) => Promise<string>;
  /** The list read the page judge checks links against; the live read when absent. */
  listPages?: () => Promise<readonly ReportPage[]>;
  logger: IssuerContactFillDeps['logger'];
}): IssuerContactFillDeps {
  const { db } = args;
  const triedKey = (id: string) => `issuer-contact-fill:last-tried:${id}`;
  return {
    async loadCandidates() {
      const res = await db.execute(
        sql`select i.id::text as id, i.slug, i.company_name as "companyName", i.verifier_url as "verifierUrl",
                   d.company_address is null or d.company_address = '' as "a", d.company_city is null or d.company_city = '' as "c",
                   d.company_state is null or d.company_state = '' as "s", d.company_pincode is null or d.company_pincode = '' as "p",
                   d.company_phone is null or d.company_phone = '' as "ph", d.company_email is null or d.company_email = '' as "e",
                   (i.sector is null or i.sector = '') and i.hidden_at is null as "sec",
                   i.status::text in ('OPEN','UPCOMING') as "live"
            from ${schema.ipos} i left join ${schema.ipoDetails} d on d.ipo_id = i.id
            where i.verifier_url like 'https://www.chittorgarh.com/ipo/%'
            order by i.open_date desc nulls last`
      );
      const out: IssuerContactCandidate[] = [];
      for (const r of res.rows) {
        const flags: Array<[IssuerContactColumn, unknown]> = [
          ['companyAddress', r.a], ['companyCity', r.c], ['companyState', r.s], ['companyPincode', r.p], ['companyPhone', r.ph], ['companyEmail', r.e],
        ];
        // No details row yet: every column is blank (the left join yields null flags).
        const blank = flags.filter(([, f]) => f === true || f === null || f === undefined).map(([c]) => c);
        const sectorBlank = r.sec === true;
        if (blank.length === 0 && !sectorBlank) continue;
        out.push({ id: String(r.id), slug: String(r.slug), companyName: String(r.companyName), verifierUrl: String(r.verifierUrl), blank, sectorBlank, live: r.live === true });
      }
      return out;
    },
    async lastTriedAt(id) { return Number(await args.redis.get(triedKey(id))) || null; },
    async markTried(id, at) { await args.redis.set(triedKey(id), String(at), 'EX', TRIED_MEMO_SECONDS); },
    fetchHtml: args.fetchHtml,
    pageIsOwn: makePageJudge(db as never, args.listPages),
    async fillIfNull(ipoId, values) {
      // A hidden IPO never gets a details row (A53-R1-W2): read the hold first, create the row only after.
      const hiddenNow = await db.transaction(async (tx) => (await args.filterPatchUnderHold(tx, ipoId, 'ipo_details', {})).hold?.hidden === true);
      if (hiddenNow) return [];
      await args.insertDetailsRowIfMissing(ipoId);
      return db.transaction(async (tx) => {
        const { patch, hold } = await args.filterPatchUnderHold(tx, ipoId, 'ipo_details', { ...values });
        if (hold?.hidden) return [];
        const [row] = await tx.select().from(schema.ipoDetails).where(sql`${schema.ipoDetails.ipoId} = ${ipoId}`).for('update');
        if (!row) return [];
        const set: Record<string, unknown> = {};
        for (const [col, v] of Object.entries(patch)) {
          if (row[col] === null || row[col] === undefined || row[col] === '') set[col] = v;
        }
        const cols = Object.keys(set) as IssuerContactColumn[];
        if (cols.length === 0) return [];
        await tx.update(schema.ipoDetails).set({ ...set, updatedAt: sql`now()` }).where(sql`${schema.ipoDetails.ipoId} = ${ipoId}`);
        return cols;
      });
    },
    async fillSector(ipoId, sector, url) {
      const readAt = new Date(); // app-clock-ok: a lineage note, not an ordering timestamp
      const slug = await db.transaction(async (tx) => {
        const { hold } = await args.filterPatchUnderHold(tx, ipoId, 'ipos', { sector });
        if (hold?.hidden) return null;
        const [row] = await tx.select({ slug: schema.ipos.slug, sector: schema.ipos.sector }).from(schema.ipos).where(sql`${schema.ipos.id} = ${ipoId}`).for('update');
        if (!row || (row.sector ?? '') !== '') return null;
        const { dropped } = await new IPORepository(tx, args.redis).updateReportingHolds(ipoId, { sector }, {
          honourProtection: { source: FILL_NAME }, door: 'ipo-repository.update:fill', claim: webClaim('CHITTORGARH', url, readAt),
        });
        if (dropped.includes('sector')) return null;
        const stamped = await new FieldSourcesRepository(tx, args.redis).trackFieldUpdate({
          ipoId, tableName: 'ipos', fieldName: 'sector', source: 'CHITTORGARH', confidence: ISSUER_CONTACT_CONFIDENCE,
          incomingValue: sector, dataLineage: { method: 'CHITTORGARH_DETAIL_PAGE', url }, updatedBy: FILL_NAME,
        });
        if (!stamped) throw new Error(`provenance row of ${row.slug} sector was not written; nothing written`);
        return row.slug as string;
      });
      if (slug === null) return false;
      await new IPORepository(db, args.redis).invalidateIpoCache(ipoId, slug).catch((err) =>
        args.logger.warn({ ipoId, err }, 'issuer contact fill: sector written but the cache was not cleared'));
      return true;
    },
    async trackFieldUpdate(row) { await args.fieldSources.trackFieldUpdate(row as never); },
    logger: args.logger,
  };
}
