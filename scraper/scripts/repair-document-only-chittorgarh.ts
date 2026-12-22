/**
 * Clear the Chittorgarh values stored in document-only columns (D52 / OD-262), so the offer document
 * refills them. Root fix: the write doors refuse them (PR 2045 and the field-walk `ipos` branch).
 *
 * Only values no document also gave. DRY-RUN by default: prints, per field and per IPO, whether a
 * document refills each value or the page shows a blank, and why; then the ratios upcoming, open and
 * last-month IPOs would lose. `--apply` needs
 * `--expect-db <name>`; production also needs `--allow-prod`. Re-runnable: a cleared value has no
 * Chittorgarh provenance left.
 *
 *   npx tsx scripts/repair-document-only-chittorgarh.ts
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { openRepairDb, readExpectDbFlag, assertNoSchemaDrift, guardCacheInvalidation, type ExecuteLike } from './lib/repair-tool.js';
import { CacheInvalidator } from '../src/scheduler/cache-invalidator.js';
import { clearChittorgarhDocumentOnly, RATIO_FIELDS } from '../src/services/document-only-clear.js';
import type { RereadExecutor } from '../src/services/reread-answer-clear.js';

configureUtcTimestampParsing();

const TOOL_NAME = 'repair-document-only-chittorgarh';

async function main() {
  const apply = process.argv.includes('--apply');
  console.log(`${TOOL_NAME} — ${apply ? 'APPLY' : 'DRY-RUN'}`);
  const { dbName } = await openRepairDb(db as unknown as ExecuteLike, {
    apply,
    allowProd: process.argv.includes('--allow-prod'),
    toolName: TOOL_NAME,
    expectDb: readExpectDbFlag(process.argv),
  });
  await assertNoSchemaDrift(db, { apply, toolName: TOOL_NAME });
  if (apply && readExpectDbFlag(process.argv) !== dbName) {
    console.error(`${TOOL_NAME}: --apply needs --expect-db "${dbName}" — refusing to apply.`);
    process.exitCode = 1;
    return;
  }

  const r = await clearChittorgarhDocumentOnly(db as unknown as RereadExecutor, { apply });
  const verb = apply ? 'cleared' : 'would clear';
  const fields = Object.entries(r.cleared).sort(([, a], [, b]) => b - a);
  for (const [field, n] of fields) {
    const refill = r.outcomes.filter((o) => o.field === field && o.refill).length;
    console.log(`FIELD ${field} ${verb}=${n} refill=${refill} blank=${n - refill}`);
  }
  const slugs = Object.keys(r.ipos).sort();
  for (const slug of slugs) {
    const mine = r.outcomes.filter((o) => o.slug === slug);
    const groups = new Map<string, string[]>();
    for (const o of mine) {
      const head = o.refill ? `REFILL from ${o.detail}` : `BLANK (${o.detail})`;
      groups.set(head, [...(groups.get(head) ?? []), o.field]);
    }
    console.log(`IPO ${slug} [${mine[0]?.status}] ${verb}: ${[...groups].map(([head, f]) => `${head}: ${f.join(', ')}`).join(' | ')}`);
  }
  for (const o of r.outcomes.filter((v) => v.current && !v.refill && RATIO_FIELDS.has(v.field))) {
    console.log(`CURRENT-RATIO-BLANK ${o.slug} [${o.status}] ${o.field}: ${o.detail}`);
  }
  for (const k of r.kept) console.log(`KEPT (a document gave the same value) ${k}`);
  for (const h of r.held) console.log(`KEPT (admin hold / hidden / locked) ${h}`);
  for (const h of r.notClearable) console.log(`NOT CLEARABLE, check by hand ${h}`);
  for (const f of r.failed) console.log(`FAILED ${f}`);
  if (apply && slugs.length > 0) {
    const guard = guardCacheInvalidation({ dbName, toolName: TOOL_NAME, keys: slugs.flatMap((s) => [`ipo:detail:${s}`, `ipo:slug:${s}`]) });
    if (!guard.blocked) await new CacheInvalidator(getRedisClient()).invalidateAfterScrape('ALL', slugs);
  }
  console.log(
    `db=${dbName} ${verb} values=${fields.reduce((a, [, n]) => a + n, 0)} fields=${fields.length} ipos=${slugs.length} ` +
      `refill=${r.outcomes.filter((o) => o.refill).length} blank=${r.outcomes.filter((o) => !o.refill).length} ` +
      `kept-document-gave=${r.kept.length} held=${r.held.length} not-clearable=${r.notClearable.length} already-empty=${r.alreadyEmpty} ` +
      `plan-rows-reopened=${r.reopenedPlanRows} failed=${r.failed.length}${apply ? '' : ' (dry run, nothing written)'}`
  );
  process.exitCode = r.failed.length > 0 ? 2 : 0;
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
