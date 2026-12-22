/**
 * W9 / D23: legacy rows for old locked IPOs. Reads each IPO's Chittorgarh detail page ONCE and files two
 * source rows (ipo_source_rows only): LEGACY (the value stored today) and CHITTORGARH (schema-checked).
 * Per field: match = confirmed, blank = filled (the Chittorgarh row is then the only source the resolver sees),
 * differ = review list. Dry-run by default; --apply files the two rows per IPO and, per D49, fills BLANK ipos columns
 * (passing the 7-day lock for blanks only: a non-blank value is never changed, a locked or hidden row is skipped).
 *
 * Old IPO = LISTED more than 7 days ago (D20 lock). New IPOs use every source through the live path (W6).
 * Usage (from scraper/): tsx scripts/backfill-legacy-rows-chittorgarh.ts --expect-db <name> --closed-since YYYY-MM-DD [--apply] [--limit N] [--out report.json]
 * Only IPOs that closed on or after --closed-since are read or filled (owner, 22 Dec 2026: older IPOs wait).
 */
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import { db } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { assertFillReplacedBlank, LEGACY_FIELDS, LEGACY_FILL_COLUMNS, legacyCleanupAuditRow, legacyFillStatement, planLegacyFills, planLegacyRows, saveSourceRow, type LegacyOutcome } from '@ipodhan/shared/write-path';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { failedCells, readChittorgarhCells } from '../src/scrapers/chittorgarh-source-row.js';
import { guardCacheInvalidation, openRepairDb, readExpectDbFlag, updateRowsReturningChanges, upsertFieldSource } from './lib/repair-tool.js';
import { getRedisClient } from '@ipodhan/shared';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import logger from '../src/utils/logger.js';

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' };
const FISCAL_YEARS = [2026, 2025, 2024, 2023, 2022, 2021, 2020].map((y) => ({ year: y, range: `${y}-${String((y + 1) % 100).padStart(2, '0')}` }));

export function istDateMinusDays(now: Date, days: number): string {
  return new Date(now.getTime() + 330 * 60_000 - days * 86_400_000).toISOString().slice(0, 10);
}

export interface PageCandidate { link: string; openDate: string | null }

// D12: name plus open date. No match, or more than one match, holds the IPO (no page, no guess).
export function pickPage(candidates: PageCandidate[] | undefined, openDate: string | null): string | null {
  if (!candidates || !openDate) return null;
  const hits = candidates.filter((c) => c.openDate === openDate);
  return hits.length === 1 ? hits[0].link : null;
}

async function discover(): Promise<{ map: Map<string, PageCandidate[]>; failedYears: string[] }> {
  const map = new Map<string, PageCandidate[]>();
  const failedYears: string[] = [];
  for (const fy of FISCAL_YEARS) {
    try {
      const r = await fetch(`https://webnodejs.chittorgarh.com/cloud/report/data-read/118/1/10/${fy.year}/${fy.range}/0/all/0?search=&v=15-11`, { headers: UA, signal: AbortSignal.timeout(30000) });
      const rows = ((await r.json()) as { reportTableData?: Array<Record<string, unknown>> }).reportTableData ?? [];
      for (const row of rows) {
        const key = normalizeCompanyNameForMatching(String(row.Company ?? ''));
        const slug = row['~urlrewrite_folder_name'], id = row['~id'];
        const open = typeof row['~Issue_Open_Date'] === 'string' ? row['~Issue_Open_Date'].slice(0, 10) : null;
        if (key && slug && id != null) map.set(key, [...(map.get(key) ?? []), { link: `https://www.chittorgarh.com/ipo/${slug}/${id}/`, openDate: open }]);
      }
    } catch (err) {
      failedYears.push(fy.range);
      logger.warn({ fy: fy.range, error: err instanceof Error ? err.message : String(err) }, 'report 118 fetch failed (continuing)');
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { map, failedYears };
}

const TOOL = 'backfill-legacy-rows-chittorgarh';

/** The target database the operator named; null (missing, bare or empty flag) means the run is refused. */
export function resolveExpectDb(argv: readonly string[]): string | null {
  return readExpectDbFlag(argv) || null;
}

/** The `--closed-since` date; null (missing, empty, malformed or impossible) means the run is refused. */
export function resolveClosedSince(argv: readonly string[]): string | null {
  const i = argv.findIndex((a) => a === '--closed-since' || a.startsWith('--closed-since='));
  if (i < 0) return null;
  const value = argv[i] === '--closed-since' ? argv[i + 1] : argv[i].slice('--closed-since='.length);
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value) ? value : null;
}

/** Old locked IPOs (D20) inside the owner's window: LISTED over 7 days ago AND closed on or after `closedSince`. */
export function legacyRowsWhere(now: Date, closedSince: string) {
  return and(eq(schema.ipos.status, 'LISTED'), lte(schema.ipos.listingDate, istDateMinusDays(now, 7)), gte(schema.ipos.closeDate, closedSince));
}

async function main() {
  const APPLY = process.argv.includes('--apply');
  const li = process.argv.indexOf('--limit');
  const LIMIT = li >= 0 ? parseInt(process.argv[li + 1], 10) : Infinity;
  if (Number.isNaN(LIMIT)) throw new Error('--limit needs a number');
  const oi = process.argv.indexOf('--out');
  const OUT = oi >= 0 ? process.argv[oi + 1] : 'legacy-rows-report.json';
  const expectDb = resolveExpectDb(process.argv.slice(2));
  if (!expectDb) {
    console.error(`${TOOL}: --expect-db <name> is required on every run (dry or applied); refusing to guess the target database.`);
    process.exit(1);
  }
  const closedSince = resolveClosedSince(process.argv.slice(2));
  if (!closedSince) {
    console.error(`${TOOL}: --closed-since YYYY-MM-DD is required on every run (dry or applied); refusing to touch every old IPO.`);
    process.exit(1);
  }
  // openRepairDb compares current_database() with expectDb before any read or write and exits on a mismatch.
  const opened = await openRepairDb(db, { apply: APPLY, allowProd: process.argv.includes('--allow-prod'), toolName: TOOL, expectDb });

  const cacheGuard = APPLY
    ? guardCacheInvalidation({ dbName: opened.dbName, toolName: TOOL, keys: ['ipo:*'] })
    : { blocked: true };
  const now = new Date();
  const { map: pages, failedYears } = await discover();
  const old = await db.select().from(schema.ipos)
    .where(legacyRowsWhere(now, closedSince));
  console.log(`old locked IPOs closed since ${closedSince}: ${old.length}; Chittorgarh pages discovered: ${pages.size}; report-118 years that failed: ${failedYears.join(',') || 'none'}`);

  const counts: Record<string, Record<LegacyOutcome, number>> = Object.fromEntries(LEGACY_FIELDS.map((f) => [f, { CONFIRMED: 0, FILLED: 0, REVIEW: 0, NO_SOURCE: 0, BOTH_BLANK: 0, SOURCE_FAILED: 0 }]));
  const review: Array<Record<string, unknown>> = [];
  const plannedFills: Array<Record<string, unknown>> = [];
  let noPage = 0, rejected = 0, filed = 0, done = 0, fillsPlanned = 0, fillsWritten = 0, fillsFailed = 0;
  for (const ipo of old) {
    if (done >= LIMIT) break;
    done++;
    const openDate = ipo.openDate ? new Date(ipo.openDate).toISOString().slice(0, 10) : null;
    const pageLink = pickPage(pages.get(normalizeCompanyNameForMatching(ipo.companyName)), openDate);
    let cells = null;
    if (pageLink) {
      try {
        const r = await fetch(pageLink, { headers: UA, signal: AbortSignal.timeout(20000) });
        cells = r.ok ? readChittorgarhCells(await r.text(), pageLink) : failedCells(`HTTP_${r.status}`);
      } catch (err) {
        const cause = err instanceof Error ? err.message : String(err);
        logger.warn({ ipo: ipo.companyName, pageLink, cause }, 'chittorgarh page fetch failed');
        cells = failedCells('FETCH_FAILED');
      }
      await new Promise((r) => setTimeout(r, 700 + Math.random() * 600));
    } else noPage++;
    const plan = planLegacyRows({
      ipoId: ipo.id, pageLink, cells, now,
      stored: { lot_size: ipo.lotSize, face_value: ipo.faceValue, isin: ipo.isin, allotment_date: ipo.allotmentDate },
    });
    for (const f of LEGACY_FIELDS) counts[f][plan.outcomes[f]]++;
    if (plan.issues.length) { rejected++; logger.warn({ ipo: ipo.companyName, issues: plan.issues }, 'source row rejected'); }
    const fills = planLegacyFills(plan, cells);
    fillsPlanned += fills.length;
    for (const f of fills) plannedFills.push({ ipoId: ipo.id, company: ipo.companyName, field: f.field, value: f.value, page: pageLink });
    for (const item of plan.review) review.push({ ipoId: ipo.id, company: ipo.companyName, page: pageLink, ...item });
    if (APPLY) {
      if (plan.legacyRow) { await saveSourceRow(db, plan.legacyRow, { keepExisting: true }); filed++; }
      if (plan.chittorgarhRow) { await saveSourceRow(db, plan.chittorgarhRow, { readStatus: plan.chittorgarhReadStatus }); filed++; }
      for (const fill of fills) {
        let wrote = false;
        try {
        wrote = await db.transaction(async (tx) => {
          // Admin lock re-read inside the transaction, through the one shared predicate: a locked or hidden row is skipped (D49).
          const lockRes = (await tx.execute(sql`SELECT ${scraperWriteBlockSqlColumns()} FROM ipos WHERE id = ${ipo.id}::uuid FOR UPDATE`)) as unknown as { rows?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
          const lockRow = (Array.isArray(lockRes) ? lockRes : lockRes.rows ?? [])[0];
          if (!lockRow || scraperWriteBlockedRaw(lockRow as never).blocked) return false;
          const st = legacyFillStatement(fill);
          const res = await updateRowsReturningChanges(tx as never, { table: 'ipos', ids: [ipo.id], guard: st.guard, set: st.set, columns: st.columns });
          if (res.writtenIds.length === 0) return false;
          // The statement itself returned the old value it replaced: it must have been blank, else the whole transaction rolls back.
          const before = assertFillReplacedBlank(res.changes, fill.column);
          await tx.insert(schema.auditLogs).values(legacyCleanupAuditRow(ipo.id, fill, pageLink, before));
          await upsertFieldSource(tx as never, {
            ipoId: ipo.id, tableName: 'ipos', fieldName: LEGACY_FILL_COLUMNS[fill.field].fieldSourceName, source: 'CHITTORGARH',
            previousValue: null, dataLineage: { method: 'SCRAPE', tool: TOOL, decision: 'D49', page: pageLink }, updatedBy: TOOL,
          });
          return true;
        });
        } catch (err) {
          // One failed fill rolls back alone; the run goes on and the report still gets written (D49).
          fillsFailed++;
          logger.error({ ipo: ipo.companyName, field: fill.field, cause: err instanceof Error ? err.message : String(err) }, 'legacy cleanup fill refused');
        }
        if (wrote) {
          fillsWritten++;
          if (!cacheGuard.blocked) await invalidateIPOCaches(getRedisClient() as never, ipo.id, ipo.slug);
        }
      }
    }
  }
  fs.writeFileSync(OUT, JSON.stringify({ at: now.toISOString(), apply: APPLY, closedSince, failedYears, ipos: done, noPage, rejected, fillsPlanned, fillsWritten, fillsFailed, counts, plannedFills, review }, null, 2));
  console.log(JSON.stringify({ ipos: done, noPage, rejected, filedRows: filed, fillsPlanned, fillsWritten, fillsFailed, counts }, null, 2));
  // The artifact host is not reachable from every reader, so the review list is also in the run log, one line per item.
  for (const r of review) console.log(`REVIEW ${JSON.stringify({ company: r.company, field: r.field, stored: r.stored, chittorgarh: r.chittorgarh, page: r.page })}`);
  console.log(`review list: ${review.length} items -> ${OUT}${APPLY ? '' : '\nDRY-RUN: nothing filed. Re-run with --apply.'}`);
  process.exit(fillsFailed > 0 ? 1 : 0);
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) main().catch((e) => { logger.error({ error: e instanceof Error ? e.message : String(e) }, 'legacy rows tool crashed'); process.exit(1); });
