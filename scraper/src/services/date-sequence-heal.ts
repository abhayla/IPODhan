/**
 * A12 / OD-238, live path: re-judge the date sequence of STORED CLOSED and LISTED rows.
 *
 * The write boundary (`sanitizeIpoDates`) only runs when a date write arrives. A stored row whose sequence broke
 * AFTER the write (an exchange later moved the close date onto or past a value a retired writer left as the
 * allotment date) was never looked at again: prod 16 Dec 2026 held Ravita Engineering (allotment = close),
 * Green Asia Impex (allotment before close) and Acme India (allotment = close), all written by MONEYCONTROL.
 *
 * One decision, two callers: this pass runs `sanitizeIpoDates`, the same function the write boundary uses. The only
 * thing it may repair by itself is an allotment date that no longer follows the close date or no longer precedes the
 * listing date, and only when its writer is retired, untracked or Chittorgarh and no admin or lock holds it.
 * Anything else the sanitizer would change (open, close, listing) is named for a person, never written.
 * A blank allotment date is refilled by the allotment fill tools; a blank is never a wrong value.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories';
import { HeldByAdminError } from '@ipodhan/shared/services/field-hold';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import logger from '../utils/logger.js';
import { sanitizeIpoDates } from '../utils/validators.js';

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as unknown as Redis;

export const DATE_SEQUENCE_HEAL_TOOL = 'date-sequence-heal';
/** Writers whose allotment date this pass may blank (null = no provenance row). Exchanges, documents and ADMIN are never blanked here. */
export const HEALABLE_ALLOTMENT_SOURCES: ReadonlySet<string | null> = new Set([null, 'MONEYCONTROL', 'CHITTORGARH']);

const FIELDS = ['openDate', 'closeDate', 'allotmentDate', 'listingDate'] as const;
type DateKey = (typeof FIELDS)[number];
export type StoredDates = Record<DateKey, string | null>;

export type DateHealVerdict = 'COHERENT' | 'NULL_ALLOTMENT' | 'KEEP_HELD' | 'KEEP_ADMIN' | 'REVIEW_ALLOTMENT_SOURCE' | 'REVIEW_OTHER_FIELD';

export interface DateHealInput {
  dates: StoredDates;
  /** Source of the allotmentDate provenance row; null = none. */
  allotmentSource: string | null;
  /** Scraper lock or a protected allotmentDate. */
  held: boolean;
  /** An admin edited the allotment date (manually_edited_at). */
  adminEdited: boolean;
}
export interface DateHealDecision { verdict: DateHealVerdict; changed: DateKey[] }

const day = (v: string | null | undefined) => (v ? String(v).slice(0, 10) : null);

/** The one decision, pure: what the write boundary's own rule would change in this stored set, and whether this pass may do it. */
export function decideDateSequenceHeal(i: DateHealInput): DateHealDecision {
  const stored: StoredDates = { openDate: day(i.dates.openDate), closeDate: day(i.dates.closeDate), allotmentDate: day(i.dates.allotmentDate), listingDate: day(i.dates.listingDate) };
  const sane = sanitizeIpoDates(stored);
  const changed = FIELDS.filter((f) => (sane[f] ?? null) !== stored[f]);
  if (changed.length === 0) return { verdict: 'COHERENT', changed };
  if (changed.length !== 1 || changed[0] !== 'allotmentDate') return { verdict: 'REVIEW_OTHER_FIELD', changed };
  if (i.adminEdited || i.allotmentSource === 'ADMIN') return { verdict: 'KEEP_ADMIN', changed };
  if (i.held) return { verdict: 'KEEP_HELD', changed };
  if (!HEALABLE_ALLOTMENT_SOURCES.has(i.allotmentSource)) return { verdict: 'REVIEW_ALLOTMENT_SOURCE', changed };
  return { verdict: 'NULL_ALLOTMENT', changed };
}

export interface DateHealRow {
  id: string; slug: string; status: string; allotmentSource: string | null; protectedField: boolean; adminEdited: boolean;
  openDate: string | null; closeDate: string | null; allotmentDate: string | null; listingDate: string | null;
  [lockFact: string]: unknown;
}
const inputOf = (r: DateHealRow): DateHealInput => ({
  dates: { openDate: r.openDate, closeDate: r.closeDate, allotmentDate: r.allotmentDate, listingDate: r.listingDate },
  allotmentSource: r.allotmentSource, held: scraperWriteBlockedRaw(r as never).blocked || r.protectedField, adminEdited: r.adminEdited,
});

const selectRows = () => sql`
  SELECT i.id::text AS id, i.slug, i.status::text AS status,
         i.open_date::text AS "openDate", i.close_date::text AS "closeDate", i.allotment_date::text AS "allotmentDate", i.listing_date::text AS "listingDate",
         ${scraperWriteBlockSqlColumns()},
         fs.source::text AS "allotmentSource",
         EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = 'allotmentDate' AND p.is_protected) AS "protectedField",
         EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = 'allotmentDate' AND p.manually_edited_at IS NOT NULL) AS "adminEdited"
    FROM ipos i
    LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'allotmentDate' AND fs.row_key = ''
   WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.status IN ('CLOSED', 'LISTED')
     AND i.allotment_date IS NOT NULL`;

export interface DateHealDeps {
  db: Db;
  redis: Redis | null;
  apply: boolean;
  caller: string;
  onDecision?: (row: DateHealRow, d: DateHealDecision) => void;
  onError?: (row: DateHealRow, error: unknown) => void;
}
export interface DateHealResult {
  rows: number; counts: Record<string, number>; written: number; writtenSlugs: string[];
  changedSinceRead: number; failed: number; failedSlugs: string[];
}

class HeldSincePlan extends Error {}

async function applyRow(deps: DateHealDeps, row: DateHealRow): Promise<boolean> {
  const changed = await deps.db.transaction(async (tx) => {
    if (!rowsOf(await tx.execute(sql`SELECT id FROM ipos WHERE id = ${row.id} FOR UPDATE`))[0]) return false;
    await tx.execute(sql`SELECT id FROM field_sources WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND field_name = 'allotmentDate' AND row_key = '' FOR UPDATE`);
    const cur = rowsOf<DateHealRow>(await tx.execute(sql`${selectRows()} AND i.id = ${row.id}`))[0];
    if (!cur || decideDateSequenceHeal(inputOf(cur)).verdict !== 'NULL_ALLOTMENT') return false;
    const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(row.id, { allotmentDate: null }, { honourProtection: { source: deps.caller }, door: 'ipo-repository.update:status' });
    if (dropped.length > 0) throw new HeldSincePlan(row.slug);
    const after = rowsOf<{ allotmentDate: string | null }>(await tx.execute(sql`SELECT allotment_date::text AS "allotmentDate" FROM ipos WHERE id = ${row.id}`))[0];
    if (after?.allotmentDate !== null) throw new Error(`allotment date of ${row.slug} was not blanked; nothing written`);
    // The value-less provenance row stays: a source row on a blank field owns nothing (OD-131, OD-223), and its lineage is the audit trail.
    logger.info({ tool: DATE_SEQUENCE_HEAL_TOOL, od: 'OD-238', slug: row.slug, ipoId: row.id, before: cur.allotmentDate, writer: cur.allotmentSource, open: cur.openDate, close: cur.closeDate, listing: cur.listingDate }, 'Date sequence heal: allotment date blanked');
    return true;
  }).catch((e) => {
    if (e instanceof HeldSincePlan || e instanceof HeldByAdminError) return false;
    throw e;
  });
  if (changed && deps.redis) {
    await new IPORepository(deps.db, deps.redis).invalidateIpoCache(row.id, row.slug).catch((e) =>
      logger.warn({ slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e) }, 'Date sequence heal: cache invalidation failed (non-fatal)')
    );
  }
  return changed;
}

/** The whole pass: every CLOSED or LISTED row with an allotment date, judged by the write boundary's own rule. */
export async function runDateSequenceHeal(deps: DateHealDeps): Promise<DateHealResult> {
  const rows = rowsOf<DateHealRow>(await deps.db.execute(sql`${selectRows()} ORDER BY i.slug`));
  const out: DateHealResult = { rows: rows.length, counts: {}, written: 0, writtenSlugs: [], changedSinceRead: 0, failed: 0, failedSlugs: [] };
  for (const row of rows) {
    const d = decideDateSequenceHeal(inputOf(row));
    out.counts[d.verdict] = (out.counts[d.verdict] ?? 0) + 1;
    if (d.verdict === 'COHERENT') continue;
    deps.onDecision?.(row, d);
    if (d.verdict !== 'NULL_ALLOTMENT' || !deps.apply) continue;
    try {
      if (await applyRow(deps, row)) { out.written++; out.writtenSlugs.push(row.slug); } else out.changedSinceRead++;
    } catch (e) {
      out.failed++;
      out.failedSlugs.push(row.slug);
      deps.onError?.(row, e);
    }
  }
  return out;
}
