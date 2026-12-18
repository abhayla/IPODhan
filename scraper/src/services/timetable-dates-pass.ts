/**
 * OD-183 / OD-188, live path (OD-187): bring the stored open, close and listing date of every CLOSED
 * or LISTED IPO in line with the dates Chittorgarh's IPO list (report 82) states for the row's own
 * page id. The daily closed-row reconcile calls this pass; the manual tool
 * `scripts/repair-open-close-dates-from-report82.ts` calls the same pass.
 *
 * Why it is not left to the list scraper: that scraper reads the list for UPCOMING and OPEN IPOs
 * only, so a date the list corrected after the close, and the day the shares actually listed, never
 * reached the row.
 *
 * Who owns the stored date decides (`timetable-dates-report82-catch-up.ts`). The write goes through
 * `IPORepository.updateReportingHolds` (admin hold honoured) with CHITTORGARH provenance that keeps
 * the previous value and source. Status is never written here.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository, IPORepository } from '@ipodhan/shared';
import { REPORT82_CONFIDENCE } from './chittorgarh-issue-type-fill.js';
import { chittorgarhPageId } from '@ipodhan/shared/repositories';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import {
  DATES_CATCH_UP_TOOL, collectWindowsByPageId, daysBetween, decideDatesCatchUp, decideListingDateCatchUp,
  type DateDecision, type DateField, type DateFieldInput, type ReferenceWindow,
} from './timetable-dates-report82-catch-up.js';

import { LISTED_RECORRECT_DAYS } from './issue-size-report82-pass.js';
import { requireSkipSlugs } from './unsafe-link-slugs.js';

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const day = (v: unknown) => (v ? String(v).slice(0, 10) : null);
const pageIdOf = (url: string | null | undefined) => (url && /^https?:\/\/(www\.)?chittorgarh\.com\//i.test(url) ? chittorgarhPageId(url) : null);

/** Stands in for the cache client inside the transaction, where nothing may be dropped yet. */
const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as never;

const FIELDS: readonly DateField[] = ['openDate', 'closeDate', 'listingDate'];
const COLUMN: Record<DateField, string> = { openDate: 'open_date', closeDate: 'close_date', listingDate: 'listing_date' };
const OD: Record<DateField, string> = { openDate: 'OD-183', closeDate: 'OD-183', listingDate: 'OD-188' };

export interface DatesPassChange { table: string; rowKey: string; field: string; before: string | null; after: string | null }
export interface DatesPassRow {
  id: string;
  slug: string;
  status: string;
  verifierUrl: string | null;
  dates: Record<DateField, DateFieldInput>;
}

/** Stamps the provenance row of one written date inside the write transaction; throws when it could not. */
export type DatesProvenanceWriter = (
  tx: Db,
  p: { ipoId: string; fieldName: DateField; previousValue: string | null; incomingValue: string; dataLineage: Record<string, unknown> }
) => Promise<DatesPassChange[]>;

/** The live job's provenance stamp, through the same repository every consolidated write uses. */
export function trackedProvenanceWriter(updatedBy: string): DatesProvenanceWriter {
  return async (tx, p) => {
    const row = await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
      ipoId: p.ipoId, tableName: 'ipos', fieldName: p.fieldName, source: 'CHITTORGARH', confidence: REPORT82_CONFIDENCE,
      previousValue: p.previousValue, incomingValue: p.incomingValue, dataLineage: p.dataLineage, updatedBy,
    });
    if (!row) throw new Error(`provenance row of ${p.ipoId} ${p.fieldName} was not written; nothing written`);
    return [{ table: 'field_sources', rowKey: p.ipoId, field: p.fieldName, before: p.previousValue, after: p.incomingValue }];
  };
}

export interface DatesPassDeps {
  db: Db;
  redis: Redis | null;
  records: ReadonlyArray<Record<string, unknown>>;
  apply: boolean;
  /** Today in IST, yyyy-mm-dd. */
  today: string;
  /** True only because the owner allowed a retired website's date to be replaced (2026-12-13). */
  replaceRetiredWebsite: boolean;
  /** OD-198 (owner, 2026-12-14): the one-time tool only. Stale pre-extension exchange dates and unsourced dates follow the list. */
  replaceStaleOrUnsourced?: boolean;
  /** Written to the provenance lineage and to the repository's hold audit. */
  caller: string;
  writeProvenance: DatesProvenanceWriter;
  /** Daily job only: follow the list every run. CLOSED rows always; LISTED rows under 30 days after listing when `listed`. */
  recorrect?: { listed: boolean };
  /**
   * OD-203, daily job only: also fill a blank open or close date from the list. `skipSlugs` are rows this run's link
   * check called unsafe (any verdict in UNSAFE_LINK_VERDICTS): a page that may not be the row's own never fills a blank.
   */
  blankFill?: { skipSlugs: ReadonlySet<string> };
  /** E1674: rows whose stored link failed the link check; no date is read or written for them (blank fill or replacement). Required: a missing set throws. */
  skipSlugs: ReadonlySet<string>;
  onlyIpoIds?: ReadonlySet<string>;
  onDecision?: (row: DatesPassRow, d: DateDecision) => void;
  onError?: (row: DatesPassRow, error: unknown) => void;
}
export interface DatesPassResult {
  pages: number;
  rows: number;
  counts: Record<string, number>;
  written: number;
  writtenSlugs: string[];
  changedSinceRead: number;
  failed: number;
  failedSlugs: string[];
  changes: DatesPassChange[];
}

const provenanceJoin = (alias: string, field: string) => sql.raw(
  `LEFT JOIN field_sources ${alias} ON ${alias}.ipo_id = i.id AND ${alias}.table_name = 'ipos' AND ${alias}.field_name = '${field}' AND ${alias}.row_key = ''`
);
const protectedExpr = (field: string) => sql.raw(
  `EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = '${field}' AND p.is_protected)`
);
const editedExpr = (field: string) => sql.raw(
  `EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = '${field}' AND p.manually_edited_at IS NOT NULL)`
);
const fieldColumns = () => sql.raw(FIELDS.map((f, n) =>
  `i.${COLUMN[f]}::text AS "${f}", s${n}.source::text AS "${f}Source", s${n}.data_lineage AS "${f}Lineage", s${n}.witnesses AS "${f}Witnesses", (s${n}.updated_at + interval '330 minutes')::date::text AS "${f}WrittenDay"`).join(', '));

async function loadRows(db: Db, where: ReturnType<typeof sql>): Promise<DatesPassRow[]> {
  const raw = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT i.id::text AS id, i.slug, i.status::text AS status, i.verifier_url AS "verifierUrl", ${fieldColumns()},
             ${scraperWriteBlockSqlColumns()},
             ${protectedExpr('openDate')} AS "openDateProtected", ${protectedExpr('closeDate')} AS "closeDateProtected",
             ${protectedExpr('listingDate')} AS "listingDateProtected",
             ${editedExpr('openDate')} AS "openDateEdited", ${editedExpr('closeDate')} AS "closeDateEdited", ${editedExpr('listingDate')} AS "listingDateEdited"
        FROM ipos i
        ${provenanceJoin('s0', 'openDate')}
        ${provenanceJoin('s1', 'closeDate')}
        ${provenanceJoin('s2', 'listingDate')}
       WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.status IN ('CLOSED', 'LISTED') AND ${where}
       ORDER BY i.slug`)
  );
  return raw.map((r) => {
    const locked = scraperWriteBlockedRaw(r as never).blocked;
    const field = (f: DateField): DateFieldInput => ({
      stored: day(r[f]), source: (r[`${f}Source`] as string | null) ?? null, lineage: r[`${f}Lineage`], witnesses: r[`${f}Witnesses`],
      sourceWrittenDay: day(r[`${f}WrittenDay`]), manuallyEdited: Boolean(r[`${f}Edited`]),
      held: locked || Boolean(r[`${f}Protected`]),
    });
    return {
      id: String(r.id), slug: String(r.slug), status: String(r.status), verifierUrl: (r.verifierUrl as string | null) ?? null,
      dates: { openDate: field('openDate'), closeDate: field('closeDate'), listingDate: field('listingDate') },
    };
  });
}

/** All three decisions for one row, in the fixed order open, close, listing. */
export function decideRowDates(row: DatesPassRow, reference: ReferenceWindow | undefined, duplicatePageId: boolean, today: string, replaceRetiredWebsite: boolean, recorrect?: { listed: boolean }, replaceStaleOrUnsourced = false, blankFill?: { skipSlugs: ReadonlySet<string> }): DateDecision[] {
  const hasPageId = !!pageIdOf(row.verifierUrl);
  const listed = row.dates.listingDate.stored;
  // OD-189 window: CLOSED rows always; LISTED rows only inside 30 days after listing, and only when the flag is on.
  const follow = !!recorrect && (row.status === 'CLOSED' || (recorrect.listed && !!listed && daysBetween(listed, today) <= LISTED_RECORRECT_DAYS));
  const window = decideDatesCatchUp({
    recorrect: follow,
    hasPageId, duplicatePageId, reference, open: row.dates.openDate, close: row.dates.closeDate,
    listingDate: row.dates.listingDate.stored, today, replaceRetiredWebsite, replaceStaleOrUnsourced,
    fillBlankFromList: !!blankFill && !blankFill.skipSlugs.has(row.slug),
  });
  const closeAfter = window[1].verdict === 'WRITE' ? window[1].reference : row.dates.closeDate.stored;
  return [...window, decideListingDateCatchUp({ hasPageId, duplicatePageId, reference, listing: row.dates.listingDate, closeDate: closeAfter, replaceRetiredWebsite, status: row.status, today })];
}

/** One IPO, one transaction: re-read row and provenance under lock, decide again, write through the repository. */
export async function applyRowDates(
  deps: Pick<DatesPassDeps, 'db' | 'redis' | 'today' | 'replaceRetiredWebsite' | 'replaceStaleOrUnsourced' | 'caller' | 'writeProvenance' | 'recorrect' | 'blankFill'>,
  row: DatesPassRow, planned: DateDecision[], reference: ReferenceWindow, pageId: string, readAt: string
): Promise<DatesPassChange[] | null> {
  const changes = await deps.db.transaction(async (tx) => {
    const locked = rowsOf<{ id: string }>(await tx.execute(sql`SELECT id::text AS id FROM ipos WHERE id = ${row.id} FOR UPDATE`))[0];
    if (!locked) return null;
    await tx.execute(sql`SELECT id FROM field_sources WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND field_name IN ('openDate', 'closeDate', 'listingDate') AND row_key = '' FOR UPDATE`);
    const cur = (await loadRows(tx, sql`i.id = ${row.id}`))[0];
    if (!cur || pageIdOf(cur.verifierUrl) !== pageId) return null;
    const again = decideRowDates(cur, reference, false, deps.today, deps.replaceRetiredWebsite, deps.recorrect, deps.replaceStaleOrUnsourced, deps.blankFill);
    const same = again.every((d, i) => d.verdict === planned[i].verdict && d.reference === planned[i].reference);
    const writes = again.filter((d) => d.verdict === 'WRITE' && d.reference);
    if (!same || writes.length === 0) return null;

    const patch: Partial<Record<DateField, string>> = {};
    for (const w of writes) patch[w.field] = w.reference as string;
    const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(row.id, patch, {
      honourProtection: { source: deps.caller },
      door: 'ipo-repository.update:status',
      // D48: these dates come from the Chittorgarh page this row links to; the caller's name is no source.
      // app-clock-ok: gate-only fetch time of the reference read, never stored or ordered against a database time
      claim: { source: 'CHITTORGARH', provenance: { sourceUrl: row.verifierUrl, fetchedAt: new Date() } },
    });
    // An admin hold placed since the plan: nothing of this row is written (the transaction is undone).
    if (dropped.length > 0) throw new HeldSincePlan(row.slug);
    const now = (await loadRows(tx, sql`i.id = ${row.id}`))[0];
    const out: DatesPassChange[] = [];
    for (const w of writes) {
      const before = cur.dates[w.field].stored;
      if (now?.dates[w.field].stored !== w.reference) throw new Error(`${w.field} of ${row.slug} was not stored; nothing written`);
      out.push({ table: 'ipos', rowKey: row.id, field: COLUMN[w.field], before, after: w.reference });
      out.push(...await deps.writeProvenance(tx, {
        ipoId: row.id, fieldName: w.field, previousValue: before, incomingValue: w.reference as string,
        // app-clock-ok: readAt is a lineage note, not an ordering timestamp
        dataLineage: { tool: DATES_CATCH_UP_TOOL, caller: deps.caller, od: w.rule ?? OD[w.field], method: 'CHITTORGARH_REPORT_82', pageId, readAt, replacedSource: cur.dates[w.field].source },
      }));
    }
    return out;
  }).catch((e) => {
    if (e instanceof HeldSincePlan) return null;
    throw e;
  });
  // After the commit, never inside it: a reader could re-cache the old row before the commit lands.
  if (changes && deps.redis) {
    await new IPORepository(deps.db, deps.redis).invalidateIpoCache(row.id, row.slug);
    await deps.redis.del(`ipo:detail:${row.slug}`).catch(() => undefined);
  }
  return changes;
}
class HeldSincePlan extends Error {}

/** The whole pass: decide every CLOSED or LISTED row against the list, then (when `apply`) write. */
export async function runTimetableDatesPass(deps: DatesPassDeps): Promise<DatesPassResult> {
  const skipSlugs = requireSkipSlugs(deps.skipSlugs, 'dates pass');
  const windows = collectWindowsByPageId(deps.records);
  if (windows.size === 0) throw new Error('report 82 gave no usable row; refusing to judge any IPO against an empty list');
  // Page ids are counted over EVERY stored row, so a duplicate outside the class or the scope still blocks.
  const pageIdCount = new Map<string, number>();
  for (const r of rowsOf<{ verifierUrl: string | null }>(await deps.db.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE verifier_url IS NOT NULL`))) {
    const id = pageIdOf(r.verifierUrl);
    if (id) pageIdCount.set(id, (pageIdCount.get(id) ?? 0) + 1);
  }
  const only = deps.onlyIpoIds;
  const rows = (await loadRows(deps.db, sql`TRUE`)).filter((r) => !only || only.size === 0 || only.has(r.id));
  // app-clock-ok: a lineage note of when the list was read, never ordered against a database time
  const readAt = new Date().toISOString();
  const out: DatesPassResult = { pages: windows.size, rows: rows.length, counts: {}, written: 0, writtenSlugs: [], changedSinceRead: 0, failed: 0, failedSlugs: [], changes: [] };
  for (const row of rows) {
    if (skipSlugs.has(row.slug)) { out.counts.SKIPPED_UNSAFE_LINK = (out.counts.SKIPPED_UNSAFE_LINK ?? 0) + 1; continue; }
    const pageId = pageIdOf(row.verifierUrl);
    const reference = pageId ? windows.get(pageId) : undefined;
    const decisions = decideRowDates(row, reference, !!pageId && (pageIdCount.get(pageId) ?? 0) > 1, deps.today, deps.replaceRetiredWebsite, deps.recorrect, deps.replaceStaleOrUnsourced, deps.blankFill);
    for (const d of decisions) {
      out.counts[d.verdict] = (out.counts[d.verdict] ?? 0) + 1;
      deps.onDecision?.(row, d);
    }
    const writes = decisions.filter((d) => d.verdict === 'WRITE');
    if (writes.length === 0 || !pageId || !reference || reference === 'AMBIGUOUS') continue;
    if (!deps.apply) {
      for (const w of writes) out.changes.push({ table: 'ipos', rowKey: row.id, field: COLUMN[w.field], before: row.dates[w.field].stored, after: w.reference });
      continue;
    }
    try {
      const done = await applyRowDates(deps, row, decisions, reference, pageId, readAt);
      if (!done) { out.changedSinceRead++; continue; }
      out.changes.push(...done);
      out.written++;
      out.writtenSlugs.push(row.slug);
    } catch (e) {
      out.failed++;
      out.failedSlugs.push(row.slug);
      deps.onError?.(row, e);
    }
  }
  return out;
}
