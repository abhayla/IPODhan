/**
 * Repair: a stored face value of 10 that the IPO's own Chittorgarh page contradicts (E-listed-face-value-10).
 *
 * Fix kind: REPAIR. Root: the writers that stored `faceValue || 10` were removed on 2026-09-02 (W-02, 4c6deae0 and
 * d4320008), so no live path writes the sentinel any more; rows created before that date keep it. The decision is
 * `decideFabricatedFaceValue` (src/utils), the same function a live reader would call.
 *
 * Class: every `ipos` row, any status, offering type IPO, with face_value = 10 and a stored verifier_url. Per row the tool
 * reads the face value from that stored page (never a name match), and replaces the 10 only with another accepted printed value.
 * A printed value that is not a whole rupee from 1 to 10 (OD-260) clears the 10 to NULL (never written or rounded) and is listed by identity; an value set by an ADMIN or a filing, and a row with no page
 * link, are kept and listed; a write the repository drops (an admin hold) is rolled back and listed. Writes go through IPORepository.applyFaceValue plus a field_sources row (CHITTORGARH) and an
 * ADMIN claim, one transaction per row, and print before/after counts.
 *
 * dry-run by default; --apply needs --expect-db <name> equal to current_database(); production needs --allow-prod.
 *   npx tsx scripts/repair-fabricated-face-value-chittorgarh.ts [--slug <slug>]
 *   npx tsx scripts/repair-fabricated-face-value-chittorgarh.ts --apply --expect-db ipodhan_staging
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { AdminClaimTally, directWriteAllowed, fileAdminClaim } from '@ipodhan/shared/write-path';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories';
import { and, eq } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { extractFaceValueDecimalFromDetailHtml } from '../src/scrapers/chittorgarh-detail-fields.js';
import { decideFabricatedFaceValue } from '../src/utils/fabricated-face-value.js';
import { assertNoSchemaDrift, guardCacheInvalidation, openRepairDb, readFieldSource, upsertFieldSource, writeLedgerFile } from './lib/repair-tool.js';

configureUtcTimestampParsing();

const TOOL_NAME = 'repair-fabricated-face-value-chittorgarh';
const UPDATED_BY = 'SYSTEM_FABRICATED_FACE_VALUE_10';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

class HeldWrite extends Error {
  constructor(public readonly dropped: string[]) { super(`dropped ${dropped.join(',')}`); }
}

function readFlag(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function fetchPrintedFaceValue(url: string): Promise<{ value: number | null; reason: string }> {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.chittorgarh.com/' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return { value: null, reason: `page HTTP ${r.status}` };
    const value = extractFaceValueDecimalFromDetailHtml(await r.text());
    return { value, reason: value === null ? 'no face value printed on the page' : '' };
  } catch (e) {
    return { value: null, reason: `page fetch failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

async function countFaceValues(): Promise<Record<string, number>> {
  const rows = await db
    .select({ faceValue: schema.ipos.faceValue })
    .from(schema.ipos)
    .where(eq(schema.ipos.offeringType, 'IPO'));
  const out: Record<string, number> = {};
  for (const r of rows) out[String(r.faceValue)] = (out[String(r.faceValue)] ?? 0) + 1;
  return out;
}

async function main() {
  const APPLY = process.argv.includes('--apply');
  const ALLOW_PROD = process.argv.includes('--allow-prod');
  const slug = readFlag('slug');
  const expectDb = readFlag('expect-db');

  console.log(`${TOOL_NAME} - ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: ALLOW_PROD, toolName: TOOL_NAME });
  await assertNoSchemaDrift(db, { apply: APPLY, toolName: TOOL_NAME });
  if (APPLY && (!expectDb || expectDb.toLowerCase() !== dbName.toLowerCase())) {
    console.error(`${TOOL_NAME}: --apply needs --expect-db equal to current_database() "${dbName}", got "${expectDb ?? ''}".`);
    process.exit(1);
    return;
  }

  const rows = await db
    .select({ id: schema.ipos.id, slug: schema.ipos.slug, status: schema.ipos.status, faceValue: schema.ipos.faceValue, verifierUrl: schema.ipos.verifierUrl })
    .from(schema.ipos)
    .where(slug
      ? and(eq(schema.ipos.offeringType, 'IPO'), eq(schema.ipos.faceValue, 10), eq(schema.ipos.slug, slug))
      : and(eq(schema.ipos.offeringType, 'IPO'), eq(schema.ipos.faceValue, 10)));
  console.log(`class rows (db=${dbName}): ${rows.length}`);
  console.log(`BEFORE face_value counts (IPO rows): ${JSON.stringify(await countFaceValues())}`);

  if (APPLY && guardCacheInvalidation({ dbName, toolName: TOOL_NAME, keys: ['ipo:detail:*', 'ipo:slug:*', 'ipo:id:*', 'ipo:list:*'] }).blocked) {
    process.exit(1);
    return;
  }
  const redis = getRedisClient();
  const stamp = new Date().toISOString();
  const claimTally = new AdminClaimTally();
  const tally = { replace: 0, keep: 0, clear: 0, noPage: 0, held: 0, broke: 0 };

  for (const row of rows) {
    if (!row.verifierUrl) { tally.noPage++; console.log(`${row.slug}: KEPT (no stored Chittorgarh page link)`); continue; }
    const storedSource = await readFieldSource(db as never, { ipoId: row.id, fieldName: 'faceValue' });
    const printed = await fetchPrintedFaceValue(row.verifierUrl);
    const decision = decideFabricatedFaceValue({ stored: row.faceValue, storedSource, printed: printed.value });
    if (decision.action === 'clear') {
      tally.clear++;
      console.log(`${row.slug} (${row.status}): 10 -> NULL - ${decision.reason}  ${row.verifierUrl}`);
      if (!APPLY) continue;
      try {
        if (directWriteAllowed()) {
          await (db as any).transaction(async (tx: unknown) => {
            const res = await new IPORepository(tx as any, redis).applyBlankedOfferFacts(row.id, ['faceValue']);
            if (res.dropped.length > 0) throw new HeldWrite(res.dropped);
          });
          writeLedgerFile(`evidence/${stamp.slice(0, 10)}-fabricated-face-value-${row.slug}/applied.json`, {
            tool: TOOL_NAME, mode: 'apply', generatedAt: stamp,
            changes: [{ table: 'ipos', rowKey: row.id, field: 'face_value', before: 10, after: null }],
          });
        }
      } catch (e) {
        if (e instanceof HeldWrite) { tally.held++; tally.clear--; console.log(`  HELD: repository dropped [${e.dropped.join(', ')}] (admin hold), nothing written`); continue; }
        tally.broke++;
        console.error(`  BROKE clearing ${row.slug}: ${e instanceof Error ? e.message : String(e)}`);
      }
      continue;
    }
    if (decision.action !== 'replace') {
      tally[decision.action]++;
      console.log(`${row.slug}: ${decision.action.toUpperCase()} - ${decision.reason}${printed.reason ? ` (${printed.reason})` : ''}`);
      continue;
    }
    tally.replace++;
    console.log(`${row.slug} (${row.status}): 10 -> ${decision.to}  ${row.verifierUrl}`);
    if (!APPLY) continue;
    try {
      const note = `Face value read from the IPO's own Chittorgarh page (${row.verifierUrl})`;
      if (directWriteAllowed()) {
        const changes = await (db as any).transaction(async (tx: unknown) => {
          const res = await new IPORepository(tx as any, redis).applyFaceValue(row.id, decision.to);
          if (res.dropped.length > 0) throw new HeldWrite(res.dropped);
          const upserted = await upsertFieldSource(tx as never, {
            ipoId: row.id, fieldName: 'faceValue', source: 'CHITTORGARH', confidence: 100, previousValue: 10,
            dataLineage: { reason: 'stored default 10 replaced by the printed value', tool: TOOL_NAME, slug: row.slug, note },
            updatedBy: UPDATED_BY,
          });
          return upserted?.changes ?? [];
        });
        writeLedgerFile(`evidence/${stamp.slice(0, 10)}-fabricated-face-value-${row.slug}/applied.json`, {
          tool: TOOL_NAME, mode: 'apply', generatedAt: stamp,
          changes: [{ table: 'ipos', rowKey: row.id, field: 'face_value', before: 10, after: decision.to }, ...changes],
        });
      }
      const claim = await fileAdminClaim(db, { ipoId: row.id, toolName: TOOL_NAME, now: new Date(), fields: { face_value: { value: decision.to, reason: note } } }, { dryRun: false });
      const problem = claimTally.record(row.slug, claim);
      if (problem) logger.warn({ slug: row.slug, problem }, 'ADMIN claim not filed');
    } catch (e) {
      if (e instanceof HeldWrite) { tally.held++; tally.replace--; console.log(`  HELD: repository dropped [${e.dropped.join(', ')}] (admin hold), nothing written, no claim filed`); continue; }
      tally.broke++;
      console.error(`  BROKE writing ${row.slug}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log(`RESULT ${JSON.stringify(tally)}`);
  if (APPLY) {
    console.log(claimTally.summaryLine());
    console.log(`AFTER face_value counts (IPO rows): ${JSON.stringify(await countFaceValues())}`);
  }
  process.exit(tally.broke > 0 || (APPLY && !directWriteAllowed() && claimTally.failed > 0) ? 2 : 0);
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  main().catch((e) => {
    logger.error({ error: e instanceof Error ? e.message : String(e) }, `${TOOL_NAME} crashed`);
    console.error(e);
    process.exit(2);
  });
}
