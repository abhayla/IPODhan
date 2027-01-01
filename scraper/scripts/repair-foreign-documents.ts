/**
 * Repair rows written from another IPO's document (OD-177).
 *
 * Finds every active document whose own receipt prints a CIN that is another IPO's (the rule of
 * scraper/src/services/document-other-ipo-guard.ts) and, per document, clears the values it wrote,
 * deletes its receipts and marks it inactive (scraper/src/services/foreign-document-repair.ts).
 * Re-runnable: a repaired document has no receipts left and is not found again.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>` and either `--slug a,b` (the IPOs whose
 * dry-run output was read) or `--all`; production also needs `--allow-prod`.
 *
 *   npx tsx scripts/repair-foreign-documents.ts
 *   npx tsx scripts/repair-foreign-documents.ts --apply --expect-db ipodhan_staging --slug kanohar-electricals-ltd
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { openRepairDb, assertNoSchemaDrift, guardCacheInvalidation } from './lib/repair-tool.js';
import { CacheInvalidator } from '../src/scheduler/cache-invalidator.js';
import { findForeignDocuments, findSharedBytesPairs, repairForeignDocument } from '../src/services/foreign-document-repair.js';
import type { RereadExecutor } from '../src/services/reread-answer-clear.js';

configureUtcTimestampParsing();

const TOOL_NAME = 'repair-foreign-documents';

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
  const sharedPairs = await findSharedBytesPairs(executor);
  const all = await findForeignDocuments(executor, sharedPairs);
  const found = slugs.length > 0 ? all.filter((d) => slugs.includes(d.ipo.slug ?? '')) : all;
  console.log(`db=${dbName} documents of another IPO: ${all.length}${slugs.length > 0 ? `, selected by --slug: ${found.length}` : ''}`);
  // Pairs of the floor's shared-bytes leg, with the evidence read for each copy. UNDECIDED ones are never repaired.
  for (const p of sharedPairs) {
    if (slugs.length > 0 && !slugs.includes(p.ipo.slug ?? '')) continue;
    console.log(
      `SHARED   ${p.ipo.slug} ${p.docType} ${p.documentId} sha=${p.sha256.slice(0, 8)} also on ${p.other.slug} (${p.otherDocumentId}); ` +
        `cover text from ${p.coverFrom}; CIN printed: ${p.printedCins.join(',') || 'none'}; cin receipt on this copy: ${p.hasCinReceipt ? 'yes' : 'no'}` +
        `${p.printedCins.length > 0 && !p.hasCinReceipt ? ' -- EXTRACTOR GAP: CIN printed, no receipt' : ''}; ` +
        `verdict ${p.verdict.verdict}${p.verdict.verdict === 'FOREIGN' ? ` by ${p.verdict.by}` : ''}: ${p.verdict.reason}`
    );
    if (p.evidence) {
      console.log(
        `  EVIDENCE (OD-222, ${p.evidence.fields} values the shared file wrote here): found in ${p.other.slug}'s other documents: ${p.evidence.matched.join(', ') || 'none'}; ` +
          `found in this IPO's own other documents: ${p.evidence.ownHits.join(', ') || 'none'}; in neither: ${p.evidence.neutral.join(', ') || 'none'}; ` +
          `pages read, ${p.other.slug}: ${p.evidence.otherPages}; this IPO: ${p.evidence.ownPages}`
      );
    }
  }
  const repairedSlugs = new Set<string>();
  let failed = 0;
  for (const doc of found) {
    console.log(
      `FOREIGN  ${doc.ipo.slug} <- ${doc.docType} ${doc.documentId} sha=${(doc.sha256 ?? '').slice(0, 8)} ` +
        `${doc.basis} (${doc.owner.slug}); this IPO's CIN ${doc.ipo.cin ?? 'none'} [${doc.leg} leg]`
    );
    try {
      const r = await repairForeignDocument(executor, doc, { apply: APPLY, foreignDocumentIds: all.map((d) => d.documentId) });
      if (APPLY && doc.ipo.slug) repairedSlugs.add(doc.ipo.slug);
      console.log(
        `  ${APPLY ? 'cleared' : 'would clear'}: ${r.cleared.join(', ') || 'nothing'}\n` +
          `  kept (admin hold / hidden / locked): ${r.held.join(', ') || 'none'}\n` +
          `  kept (a later source wrote it): ${r.laterSource.join(', ') || 'none'}\n` +
          `  kept (this IPO's own document prints the same value): ${r.ownDocumentAgrees.join(', ') || 'none'}\n` +
          `  NOT cleared, check by hand (derived / per-FY): ${r.notClearable.join(', ') || 'none'}\n` +
          `  already empty: ${r.alreadyEmpty.join(', ') || 'none'}\n` +
          `  left, cannot be proven this document's: ${r.unproven.join('; ') || 'none'}\n` +
          `  receipts ${APPLY ? 'deleted' : 'to delete'}: ${r.receiptsDeleted}${APPLY ? `; plan rows reopened: ${r.reopenedPlanRows}` : ''}; document ${APPLY ? 'marked inactive' : 'would be marked inactive'}`
      );
    } catch (e) {
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error(
        { slug: doc.ipo.slug, documentId: doc.documentId, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        `${TOOL_NAME} document failed`
      );
    }
  }
  if (repairedSlugs.size > 0) {
    const guard = guardCacheInvalidation({ dbName, toolName: TOOL_NAME, keys: [...repairedSlugs].flatMap((s) => [`ipo:detail:${s}`, `ipo:slug:${s}`]) });
    if (!guard.blocked) await new CacheInvalidator(getRedisClient()).invalidateAfterScrape('ALL', [...repairedSlugs]);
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
