/**
 * Repair stored fresh / OFS legs larger than the whole issue (A16 PR 2; root fix: A16 PR 1, #1711, same predicate).
 *
 * DRY-RUN by default: lists each CLOSED/LISTED row with a leg > issue size x 1.005, the issue size source, and what a
 * repair would clear. `--apply` needs `--expect-db <name>` and `--slug a,b` (rows read in the dry run) or `--all`;
 * production also needs `--allow-prod`.
 *
 * Two classes (A11b): `above_total` (a leg larger than the whole issue, A16) and `below_total` (exactly one stored leg more
 * than 0.5% below the issue, written by the filing persister with NO OCR mark, a retired writer). `--all` acts on above_total
 * only; a below_total row is cleared only by naming its slug after the dry run is read. `--report82` makes the dry run read
 * Chittorgarh report 82 and print, per below_total row, whether its own page's split agrees, disagrees or is not listed.
 *
 *   npx tsx scripts/repair-lone-leg.ts
 *   npx tsx scripts/repair-lone-leg.ts --apply --expect-db ipodhan_staging --slug adroit-industries-india-ltd
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { openRepairDb, assertNoSchemaDrift, guardCacheInvalidation } from './lib/repair-tool.js';
import { CacheInvalidator } from '../src/scheduler/cache-invalidator.js';
import { findLoneLegRows, repairLoneLeg, belowTotalLeg, report82Verdict, TRUSTED_ISSUE_SIZE_SOURCES, BULK_REPAIR_STATUSES } from '../src/services/lone-leg-repair.js';
import { collectFreshOfsFromReport } from '../src/scrapers/chittorgarh-report82-fields.js';
import { extractTextFromAnchor } from '../src/scrapers/chittorgarh-scraper.js';
import { loadReport } from './fill-issue-type-fresh-ofs-from-report82-years.js';
import type { RereadExecutor } from '../src/services/reread-answer-clear.js';

configureUtcTimestampParsing();

const TOOL_NAME = 'repair-lone-leg';

async function main() {
  const APPLY = process.argv.includes('--apply');
  const ALLOW_PROD = process.argv.includes('--allow-prod');
  const expectIdx = process.argv.indexOf('--expect-db');
  const expectDb = expectIdx >= 0 ? process.argv[expectIdx + 1] : undefined;
  const slugIdx = process.argv.indexOf('--slug');
  const slugArg = slugIdx >= 0 ? process.argv[slugIdx + 1] ?? '' : '';
  const slugs = slugArg.startsWith('--') ? [] : slugArg.split(',').map((s) => s.trim()).filter(Boolean);
  console.log(`${TOOL_NAME} — ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
  if (APPLY && slugs.length === 0 && !process.argv.includes('--all')) {
    console.error(`${TOOL_NAME}: --apply needs --slug <a,b> (read the dry run first) or --all — refusing to apply.`);
    process.exitCode = 1;
    return;
  }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: ALLOW_PROD, toolName: TOOL_NAME });
  await assertNoSchemaDrift(db, { apply: APPLY, toolName: TOOL_NAME });
  if (APPLY && expectDb !== dbName) {
    console.error(`${TOOL_NAME}: --expect-db "${expectDb ?? ''}" does not match current_database() "${dbName}" — refusing to apply.`);
    process.exitCode = 1;
    return;
  }
  const executor = db as unknown as RereadExecutor;
  const allRows = await findLoneLegRows(executor);
  // below_total is never bulk: it needs the slug named after the dry run (and its report 82 line) is read.
  const all = slugs.length > 0 ? allRows : allRows.filter((r) => r.legClass === 'above_total');
  const belowRows = allRows.filter((r) => r.legClass === 'below_total');
  if (slugs.length === 0 && belowRows.length > 0) console.log(`below_total rows (named with --slug only, never by --all): ${belowRows.length}`);
  const report82 = process.argv.includes('--report82') && belowRows.length > 0
    ? collectFreshOfsFromReport(await loadReport(undefined), extractTextFromAnchor).rows
    : null;
  // A wrong-low issue size would make a correct leg look too big: a bulk run only acts where the issue size comes from an exchange, a document or an admin.
  const found = slugs.length > 0 ? all.filter((r) => slugs.includes(r.slug)) : all.filter((r) => !APPLY || (BULK_REPAIR_STATUSES.includes(r.status) && TRUSTED_ISSUE_SIZE_SOURCES.includes(r.issueSizeSource ?? '')));
  if (slugs.length === 0 && APPLY && found.length < all.length) console.log(`--all skipped ${all.length - found.length} row(s) that are not CLOSED/LISTED or whose issue size source is not ${TRUSTED_ISSUE_SIZE_SOURCES.join('/')}: name them with --slug after reading the dry run`);
  console.log(`db=${dbName} rows (any status) with a leg larger than the whole issue: ${all.length}${slugs.length > 0 ? `, selected by --slug: ${found.length}` : ''}`);
  const repaired = new Set<string>();
  let failed = 0;
  for (const row of found) {
    console.log(`LONE-LEG  ${row.slug} ${row.status} class ${row.legClass} issue_size ${row.issueSize} (source ${row.issueSizeSource ?? 'none'}) fresh ${row.freshIssue ?? 'null'} ofs ${row.ofsIssue ?? 'null'}`);
    if (row.legClass === 'below_total') {
      const leg = belowTotalLeg(row)!;
      const prov = leg === 'freshIssue' ? row.freshProvenance : row.ofsProvenance;
      console.log(`  leg ${leg} written by ${prov?.updatedBy} source ${prov?.source} (no OCR mark); sum check: leg ${(leg === 'freshIssue' ? row.freshIssue : row.ofsIssue)} vs issue_size ${row.issueSize}`);
      console.log(`  report 82 for page ${row.pageId ?? 'none'}: ${report82 ? report82Verdict(row, leg, report82) : 'not read (add --report82)'}${slugs.length === 0 ? '; needs --slug to clear' : ''}`);
    }
    try {
      const r = await repairLoneLeg(executor, row, { apply: APPLY, includeBelowTotal: slugs.length > 0 });
      if (APPLY && r.cleared.length > 0) repaired.add(row.slug);
      console.log(
        `  ${APPLY ? 'cleared' : 'would clear'}: ${r.cleared.join(', ') || 'nothing'}\n` +
          `  kept (admin hold / hidden / locked / ADMIN value): ${r.held.join(', ') || 'none'}\n` +
          `  already empty: ${r.alreadyEmpty.join(', ') || 'none'}${APPLY ? `; plan rows reopened: ${r.reopenedPlanRows}` : ''}`
      );
    } catch (e) {
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ slug: row.slug, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL_NAME} row failed`);
    }
  }
  if (repaired.size > 0) {
    const guard = guardCacheInvalidation({ dbName, toolName: TOOL_NAME, keys: [...repaired].flatMap((s) => [`ipo:detail:${s}`, `ipo:slug:${s}`]) });
    if (!guard.blocked) await new CacheInvalidator(getRedisClient()).invalidateAfterScrape('ALL', [...repaired]);
  }
  console.log(`${found.length} found, ${failed} failed${APPLY ? '' : ' (dry run, nothing written)'}`);
  process.exitCode = failed > 0 ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
    .catch((e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL_NAME} crashed`);
      process.exitCode = 2;
    })
    .finally(() => setTimeout(() => process.exit(), 200).unref());
}
