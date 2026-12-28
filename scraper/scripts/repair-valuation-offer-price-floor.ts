/**
 * Repair for row E-round1-wrong-values: ipo_valuation rows that hold the offer price as the floor price are
 * left with no floor column. The columns become NULL; nothing is filled.
 *
 * Usage (from scraper/):
 *   npx tsx scripts/repair-valuation-offer-price-floor.ts --expect-db ipodhan_staging                        # dry run
 *   npx tsx scripts/repair-valuation-offer-price-floor.ts --expect-db ipodhan_staging --apply --slugs a,b
 * --apply writes only when the rows found are exactly the slugs named. Prod is refused without --allow-prod.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lockAndReadFieldHolds, lockAndReadRowHolds } from '@ipodhan/shared/services/field-hold';
import { openRepairDb, queryCurrentDatabase, readExpectDbFlag, writeLedgerFile, type ExecuteLike } from './lib/repair-tool';
import { isOfferPriceStoredAsFloor } from '../src/services/offer-price-as-floor';

const TOOL = 'repair-valuation-offer-price-floor';
const SCRAPER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const FLOOR_COLUMNS = [
  'price_floor',
  'shares_at_floor',
  'fresh_shares_at_floor',
  'total_shares_at_floor',
  'mcap_at_floor',
  'pe_at_floor',
  'face_value_multiple_floor',
] as const;

export type ValuationRow = {
  id: string;
  ipoId: string;
  pricingEvent: string;
  slug: string;
  priceFloor: unknown;
  priceCap: unknown;
  bandMin: unknown;
  bandMax: unknown;
} & Record<string, unknown>;

/** The rows to blank, and why the run must stop when they are not the ones that were approved. */
export function planFloorRepair(rows: readonly ValuationRow[], approved: readonly string[] | null) {
  const found = rows.filter(isOfferPriceStoredAsFloor);
  const foundSlugs = [...new Set(found.map((r) => r.slug))].sort();
  const stop =
    approved === null
      ? '--slugs <a,b> is required with --apply'
      : foundSlugs.join(',') !== [...approved].sort().join(',')
        ? `rows found (${foundSlugs.join(', ') || 'none'}) are not the approved ones (${approved.join(', ')})`
        : null;
  return { found, stop };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const expectDb = readExpectDbFlag(argv);
  const at = argv.indexOf('--slugs');
  const approved = at >= 0 && argv[at + 1] ? argv[at + 1].split(',').filter(Boolean) : null;
  if (!expectDb) {
    console.error(`${TOOL}: --expect-db <name> is required on every run.`);
    process.exit(1);
  }
  const actual = await queryCurrentDatabase(db as ExecuteLike);
  if (actual.toLowerCase() !== expectDb.toLowerCase()) {
    console.error(`${TOOL}: --expect-db said "${expectDb}" but the pool is on "${actual}". Nothing read or written.`);
    process.exit(1);
  }
  await openRepairDb(db as ExecuteLike, { apply, allowProd: argv.includes('--allow-prod'), toolName: TOOL });

  const res = await db.execute(
    sql.raw(`select v.id::text as id, v.ipo_id::text as "ipoId", v.pricing_event::text as "pricingEvent", i.slug, v.price_floor as "priceFloor", v.price_cap as "priceCap",
                    i.price_range_min as "bandMin", i.price_range_max as "bandMax", v.${FLOOR_COLUMNS.join(', v.')}
               from ipo_valuation v join ipos i on i.id = v.ipo_id
              where v.price_floor = v.price_cap`)
  );
  const { found, stop } = planFloorRepair((res as unknown as { rows: ValuationRow[] }).rows, approved);
  console.log(`${TOOL}: "${actual}" - ${found.length} row(s) hold the offer price as the floor.`);
  for (const r of found) {
    console.log(`  ${r.slug} row ${r.id}: band ${r.bandMin} to ${r.bandMax}, ${FLOOR_COLUMNS.map((c) => `${c}=${r[c]}`).join(' ')}`);
  }
  if (apply && stop) {
    console.error(`${TOOL}: STOPPED, nothing written: ${stop}.`);
    process.exit(1);
  }

  // The backup of the old values is written before the update.
  writeLedgerFile(path.join(SCRAPER_ROOT, 'evidence', `${TOOL}-${apply ? 'applied' : 'dryrun'}-${Date.now()}.json`), {
    tool: TOOL,
    mode: apply ? 'apply' : 'dry-run',
    generatedAt: new Date().toISOString(),
    database: actual,
    changes: found.flatMap((r) =>
      FLOOR_COLUMNS.filter((c) => r[c] !== null).map((c) => ({ table: 'ipo_valuation', rowKey: r.id, field: c, before: r[c], after: null }))
    ),
  });
  if (apply) {
    for (const r of found) {
      await db.transaction(async (tx) => {
        const hold = (await lockAndReadFieldHolds(tx as never, [r.ipoId], 'ipo_valuation')).get(r.ipoId);
        const rowHolds = await lockAndReadRowHolds(tx as never, r.ipoId, 'ipo_valuation');
        if (!hold || hold.hidden || hold.writeBlocked) {
          console.log(`  ${r.slug}: held by an admin, left as stored`);
          return;
        }
        for (const column of FLOOR_COLUMNS) {
          const field = column.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
          if (hold.protectedFields.has(field) || rowHolds.rows.get(r.pricingEvent)?.has(field)) continue;
          await tx.execute(sql`update ipo_valuation set ${sql.identifier(column)} = null, updated_at = now() where id = ${r.id}::uuid`);
          await tx.execute(sql`
            delete from document_field_receipts x using documents d
             where d.id = x.document_id and d.ipo_id = ${r.ipoId}::uuid and x.table_name = 'ipo_valuation'
               and x.row_key = ${r.pricingEvent} and x.field_name = ${field}`);
          await tx.execute(sql`
            with gone as (
              delete from field_sources
               where ipo_id = ${r.ipoId}::uuid and table_name = 'ipo_valuation' and row_key = ${r.pricingEvent} and field_name = ${field}
              returning *)
            insert into field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
            select g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${TOOL} from gone g`);
          await tx.execute(sql`
            update ipo_field_plan set state = 'PENDING', next_due_at = now(), reason_code = null, cause = ${TOOL}, updated_at = now()
             where ipo_id = ${r.ipoId}::uuid and table_name = 'ipo_valuation' and row_key = ${r.pricingEvent}
               and field_name = ${column} and state = 'SUPPLIED'`);
        }
      });
    }
  }
  console.log(apply ? `${TOOL}: APPLIED.` : `${TOOL}: DRY RUN, nothing written.`);
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`${TOOL}: failed`, error);
    process.exit(1);
  });
}
