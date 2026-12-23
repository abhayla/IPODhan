/**
 * Reconcile IPO rows stuck at status=CLOSED with no listing_date.
 *
 * Class: every `ipos` row with offering_type='IPO', status='CLOSED', listing_date NULL, hidden_at NULL and a
 * close_date more than STUCK_CLOSED_MIN_DAYS old, on either slot. Measured on staging 2026-12-12 (17 rows):
 * 4 real IPOs that missed CLOSED -> LISTED, 1 duplicate of a listed row, 12 rows that never were IPOs.
 * Each row is classified from Chittorgarh's IPO list (report 82) by `services/stuck-closed-classifier.ts`:
 *
 *   LISTED     -> listing_date + status LISTED, written through upsertIPO (source CHITTORGARH, so the field
 *                 priority matrix and validation still apply).
 *   DUPLICATE / ORPHAN -> HIDDEN (ipos.hidden_at / hidden_reason, spec §9.2 item 23): the row stays, answers 410,
 *                 leaves every list and the sitemap, and can be unhidden by an admin. Nothing is deleted.
 *   REVIEW     -> printed, never touched.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/reconcile-stuck-closed.ts
 *   npx tsx scripts/reconcile-stuck-closed.ts --apply --expect-db ipodhan_staging
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository, resolveIpoRow, writeIpoHiddenState, writeIpoListingDateIfNull } from '@ipodhan/shared/repositories';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { sql } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { openRepairDb, assertNoSchemaDrift, guardCacheInvalidation, createNoopRedisClient } from './lib/repair-tool.js';
import { readReport82ForLinkCheck, unsafeSetForTool } from './lib/unsafe-link-for-tools.js';
import { report82Years } from './repair-issue-size-from-report82.js';
import { parseChittorgarhDate } from '../src/scrapers/chittorgarh-scraper.js';
import { report82ListingDate } from '../src/utils/report82-listing-date.js';
import { upsertIPO } from '../src/services/data-persister.js';
import { withReadAttribution, CHITTORGARH_REPORT_82_URL } from '../src/services/write-source-claims.js';
import {
  classifyStuckClosed,
  listCoversRow,
  STUCK_CLOSED_MIN_DAYS,
  type ListRow,
  type StuckClosedRow,
  type StuckClosedVerdict,
} from '../src/services/stuck-closed-classifier.js';
import type { ScrapedIPO } from '../src/utils/validators.js';
import { listedClaimContextFields } from '../src/services/listed-claim-context.js';

configureUtcTimestampParsing();

const TOOL_NAME = 'reconcile-stuck-closed';
const HIDDEN_BY = 'system:reconcile-stuck-closed';
const HIDE_AUDIT_ACTION = 'IPO Hidden';
const HREF = /<a\s+href="([^"]+)"/i;

interface DbRow extends StuckClosedRow {
  status: string;
  openDate: string | null;
  issueSize: string | null;
  segment: 'MAINBOARD' | 'SME' | null;
  symbol: string | null;
  isin: string | null;
  priceRangeMax: number | null;
  listingExchanges: string[] | null;
}

export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function hideReason(v: StuckClosedVerdict): string | null {
  if (v.kind === 'ORPHAN') {
    return `Not an IPO: stuck CLOSED with no listing date for over ${STUCK_CLOSED_MIN_DAYS} days; ${v.evidence}. Hidden by ${TOOL_NAME}.`;
  }
  if (v.kind === 'DUPLICATE') {
    return `Duplicate of the listed IPO "${v.canonicalName}" (${v.canonicalVerifierUrl}); the name differs by a letter or two. Hidden by ${TOOL_NAME}.`;
  }
  return null;
}

/** In-run tripwire (OD-204): the classifier already turns an unsafe row into REVIEW, so reaching a LISTED write for one is a defect. */
export function assertSafeToList(slug: string, unsafe: ReadonlySet<string>): void {
  if (unsafe.has(slug)) throw new Error(`UNSAFE_LINK_WRITE: ${slug}`);
}

/** The list rows, built from the ONE report 82 read that also feeds the unsafe-link set (E1681, W4): two reads could disagree. */
export function listRowsFromRecords(records: ReadonlyArray<Record<string, unknown>>): ListRow[] {
  const byPage = new Map<string, ListRow>();
  for (const r of records as Array<Record<string, string>>) {
    const company = String(r.Company ?? '');
    const verifierUrl = HREF.exec(company)?.[1] ?? null;
    const entry: ListRow = {
      companyName: company.replace(/<[^>]*>/g, '').trim(),
      verifierUrl,
      closeDate: parseChittorgarhDate(r['Closing Date'], r['~IssueCloseDate']) ?? null,
      listingDate: report82ListingDate(r) ?? null,
    };
    byPage.set(verifierUrl ?? `${entry.companyName}|${entry.closeDate}`, entry);
  }
  return [...byPage.values()];
}

async function loadStuckRows(): Promise<DbRow[]> {
  const res = await db.execute(sql`
    SELECT i.id, i.status, i.company_name AS "companyName", i.slug, i.verifier_url AS "verifierUrl",
           to_char(i.open_date, 'YYYY-MM-DD') AS "openDate", to_char(i.close_date, 'YYYY-MM-DD') AS "closeDate",
           i.issue_size::text AS "issueSize", i.segment, i.symbol, i.isin,
           i.price_range_max AS "priceRangeMax", i.listing_exchanges AS "listingExchanges",
           EXISTS (SELECT 1 FROM subscriptions s WHERE s.ipo_id = i.id) AS "hasSubscription",
           EXISTS (SELECT 1 FROM documents d WHERE d.ipo_id = i.id) AS "hasDocuments",
           EXISTS (SELECT 1 FROM listing_performance lp WHERE lp.ipo_id = i.id) AS "hasListingPerformance"
      FROM ipos i
     WHERE i.offering_type = 'IPO' AND i.status IN ('CLOSED','LISTED') AND i.listing_date IS NULL AND i.hidden_at IS NULL
       AND i.close_date < (now() AT TIME ZONE 'Asia/Kolkata')::date - ${STUCK_CLOSED_MIN_DAYS}::int
     ORDER BY i.close_date`);
  return ((res as any).rows ?? res) as DbRow[];
}

function toScraped(row: DbRow, listingDate: string): ScrapedIPO {
  const exchanges = row.listingExchanges ?? [];
  return {
    companyName: row.companyName,
    issueSize: row.issueSize ? parseFloat(row.issueSize) || 0 : 0,
    openDate: row.openDate ?? listingDate,
    closeDate: row.closeDate ?? listingDate,
    listingExchange: exchanges.length === 1 ? (exchanges[0] as 'NSE' | 'BSE') : 'BOTH',
    segment: row.segment ?? undefined,
    offeringType: 'IPO',
    status: 'LISTED',
    listingDate,
    symbol: row.symbol ?? undefined,
    isin: row.isin ?? undefined,
    ...(row.priceRangeMax ? { priceRangeMax: row.priceRangeMax } : {}),
  } as ScrapedIPO;
}

async function applyListed(row: DbRow, listingDate: string, dbName: string): Promise<void> {
  // #715/#1070: upsertIPO invalidates cache inside the repository, so the guard picks the Redis client.
  const guard = guardCacheInvalidation({
    dbName,
    toolName: TOOL_NAME,
    keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'],
  });
  const redis = guard.blocked ? (createNoopRedisClient() as unknown as ReturnType<typeof getRedisClient>) : getRedisClient();
  const repo = new IPORepository(db as any, redis);
  const pre = await resolveIpoRow(repo, {
    companyName: row.companyName,
    normalizedName: normalizeCompanyNameForMatching(row.companyName),
    slug: row.slug,
    isin: row.isin,
    symbol: row.symbol,
  });
  // ADMIN: the stored status and listing_date carry no provenance row, and CHITTORGARH does not outrank
  // an untracked value (staging run 48976687262: untracked_existing_value_kept). The date itself comes
  // from the Chittorgarh IPO list; the audit row below records that basis.
  // A52: only status and listing_date are claimed as ADMIN; the rest of the record is context (OD-66), so a wrong
  // stored value is never re-stamped as an ADMIN value.
  const record = toScraped(row, listingDate);
  await withReadAttribution('CHITTORGARH', CHITTORGARH_REPORT_82_URL, () =>
    upsertIPO(repo, record, 'ADMIN', pre, listedClaimContextFields(record as unknown as Record<string, unknown>)));
  await (db as any).insert(schema.auditLogs).values({
    adminUser: HIDDEN_BY,
    actionType: 'IPO Listing Reconciled',
    ipoId: row.id,
    tableName: 'ipos',
    fieldName: 'listing_date',
    oldValue: null,
    newValue: listingDate,
    details: { slug: row.slug, tool: TOOL_NAME, basis: 'Chittorgarh IPO list (report 82)' },
    success: true,
  });
}

async function applyHide(row: DbRow, reason: string): Promise<boolean> {
  return (db as any).transaction(async (tx: any) => {
    const changed = await writeIpoHiddenState(tx, row.id, {
      hiddenAt: new Date(),
      hiddenReason: reason,
      hiddenBy: HIDDEN_BY,
      hiddenByAdminId: null,
    });
    if (!changed) return false;
    await tx.insert(schema.auditLogs).values({
      adminUser: HIDDEN_BY,
      actionType: HIDE_AUDIT_ACTION,
      ipoId: row.id,
      tableName: 'ipos',
      fieldName: 'hidden_at',
      oldValue: null,
      newValue: reason,
      details: { action: 'IPO_HIDDEN', slug: row.slug, tool: TOOL_NAME },
      success: true,
    });
    return true;
  });
}

async function main() {
  const APPLY = process.argv.includes('--apply');
  const ALLOW_PROD = process.argv.includes('--allow-prod');
  const expectIdx = process.argv.indexOf('--expect-db');
  const expectDb = expectIdx >= 0 ? process.argv[expectIdx + 1] : undefined;
  console.log(`${TOOL_NAME} — ${APPLY ? 'APPLY' : 'DRY-RUN'}`);

  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: ALLOW_PROD, toolName: TOOL_NAME });
  await assertNoSchemaDrift(db, { apply: APPLY, toolName: TOOL_NAME });
  if (APPLY && expectDb !== dbName) {
    console.error(`${TOOL_NAME}: --expect-db "${expectDb ?? ''}" does not match current_database() "${dbName}" — refusing to apply.`);
    process.exit(1);
  }

  const rows = await loadStuckRows();
  const records = await readReport82ForLinkCheck(report82Years());
  const list = listRowsFromRecords(records);
  const unsafe = await unsafeSetForTool(db as never, records, TOOL_NAME);
  const earliestClose = list.map((l) => l.closeDate).filter((d): d is string => !!d).sort()[0] ?? null;
  const today = istToday();
  console.log(`db=${dbName} stuck rows=${rows.length} list rows=${list.length} (earliest close ${earliestClose}) today(IST)=${today}`);
  if (list.length === 0) throw new Error('report 82 returned no rows; refusing to classify against an empty list');

  const counts: Record<string, number> = {};
  let failed = 0;
  let unsafeLinkWrites = 0;
  for (const row of rows) {
    let verdict: StuckClosedVerdict = listCoversRow(row, earliestClose)
      ? classifyStuckClosed(row, list, today, unsafe)
      : { kind: 'REVIEW', reason: `close date ${row.closeDate} is before the fetched list starts (${earliestClose})` };
    // A row already LISTED but missing its date (staging 2026-12-12: the status write landed, the date
    // did not) is only ever completed; it is never hidden as an orphan or duplicate.
    if (row.status === 'LISTED' && verdict.kind !== 'LISTED') {
      verdict = { kind: 'REVIEW', reason: `status is already LISTED and no Chittorgarh listing date was found (${verdict.kind})` };
    }
    counts[verdict.kind] = (counts[verdict.kind] ?? 0) + 1;
    console.log(`${verdict.kind.padEnd(9)} ${row.slug} (${row.companyName}, closed ${row.closeDate}) ${JSON.stringify(verdict)}`);
    if (!APPLY) continue;
    try {
      if (verdict.kind === 'LISTED') {
        try {
          assertSafeToList(row.slug, unsafe);
        } catch (e) {
          unsafeLinkWrites++;
          logger.error({ slug: row.slug }, `${TOOL_NAME} UNSAFE_LINK_WRITE: refused a LISTED write for a row whose stored page fails the link check`);
          throw e;
        }
        await applyListed(row, verdict.listingDate, dbName);
        // The consolidation door can accept the status and still not store the date (staging 2026-12-12:
        // western-overseas, shipwaves). The date is the Chittorgarh list's own value, so complete it here.
        await writeIpoListingDateIfNull(db as any, row.id, verdict.listingDate);
        const after = ((await db.execute(sql`SELECT status, to_char(listing_date,'YYYY-MM-DD') AS ld FROM ipos WHERE id = ${row.id}`)) as any).rows?.[0];
        if (after?.status !== 'LISTED' || after?.ld !== verdict.listingDate) {
          throw new Error(`write did not land: status=${after?.status} listing_date=${after?.ld}, wanted LISTED ${verdict.listingDate}`);
        }
      }
      const reason = hideReason(verdict);
      if (reason) await applyHide(row, reason);
    } catch (e) {
      failed++;
      logger.error({ slug: row.slug, error: e instanceof Error ? e.message : String(e) }, `${TOOL_NAME} row failed`);
    }
  }
  console.log(`verdicts: ${JSON.stringify(counts)}${APPLY ? ` failed=${failed} unsafeLinkWrites=${unsafeLinkWrites}` : ' (dry run, nothing written)'}`);
  process.exit(failed > 0 ? 2 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    const cause = (e as any)?.cause;
    logger.error({ error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL_NAME} crashed`);
    process.exit(2);
  });
}
