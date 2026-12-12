/**
 * Repair rows written from another IPO's document (OD-177).
 *
 * Finds every active document whose own receipt prints a CIN that is another IPO's (the rule of
 * scraper/src/services/document-other-ipo-guard.ts) and, per document, clears the values it wrote,
 * deletes its receipts and marks it inactive (scraper/src/services/foreign-document-repair.ts).
 * Re-runnable: a repaired document is inactive and is not found again.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *
 *   npx tsx scripts/repair-foreign-documents.ts
 *   npx tsx scripts/repair-foreign-documents.ts --apply --expect-db ipodhan_staging
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, configureUtcTimestampParsing } from '@ipodhan/shared';
import { pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { openRepairDb, assertNoSchemaDrift } from './lib/repair-tool.js';
import { findForeignDocuments, repairForeignDocument } from '../src/services/foreign-document-repair.js';
import type { RereadExecutor } from '../src/services/reread-answer-clear.js';

configureUtcTimestampParsing();

const TOOL_NAME = 'repair-foreign-documents';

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
    process.exitCode = 1;
    return;
  }

  const executor = db as unknown as RereadExecutor;
  const found = await findForeignDocuments(executor);
  console.log(`db=${dbName} documents of another IPO: ${found.length}`);
  let failed = 0;
  for (const doc of found) {
    console.log(
      `FOREIGN  ${doc.ipo.slug} <- ${doc.docType} ${doc.documentId} sha=${(doc.sha256 ?? '').slice(0, 8)} ` +
        `prints ${doc.owner.cin} (${doc.owner.slug}); this IPO's CIN ${doc.ipo.cin ?? 'none'}`
    );
    try {
      const r = await repairForeignDocument(executor, doc, { apply: APPLY });
      console.log(
        `  ${APPLY ? 'cleared' : 'would clear'}: ${r.cleared.join(', ') || 'nothing'}\n` +
          `  kept (admin hold / hidden / locked): ${r.held.join(', ') || 'none'}\n` +
          `  not clearable, left as is: ${r.notClearable.join(', ') || 'none'}\n` +
          `  already empty: ${r.alreadyEmpty.join(', ') || 'none'}\n` +
          `  receipts ${APPLY ? 'deleted' : 'to delete'}: ${r.receiptsDeleted}; plan rows reopened: ${r.reopenedPlanRows}; document ${APPLY ? 'marked inactive' : 'would be marked inactive'}`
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
