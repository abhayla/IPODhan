/**
 * Manual correction of one field of one IPO, with proof (row E-price-band-face-value-maruti). Rules:
 * `planCorrection`; write: the admin field write. Inputs come from the environment so no value is read by a shell.
 *   CORRECT_SLUG, CORRECT_FIELD, CORRECT_EXPECTED, CORRECT_VALUE, CORRECT_EVIDENCE, CORRECT_SHARES, CORRECT_REASON,
 *   CORRECT_CAUSE_ROW, CORRECT_NO_FIX_REASON, CORRECT_EXCEPTION, CORRECT_ACTOR (the account that asked)
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 * Exit codes: 0 done or dry run complete; 1 refused or failed; 2 usage or guard refusal.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { CORRECTION_TOOL as TOOL, runCorrection } from '../src/services/admin-correction-apply.js';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { guardCacheInvalidation, openRepairDb, readExpectDbFlag } from './lib/repair-tool.js';

configureUtcTimestampParsing();

async function main(): Promise<number> {
  const apply = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  const env = (name: string) => (process.env[`CORRECT_${name}`] ?? '').trim();
  const missing = ['SLUG', 'FIELD', 'EXPECTED', 'VALUE', 'EVIDENCE', 'ACTOR'].filter((n) => !env(n));
  if (missing.length > 0 || (apply && !expectDb)) {
    console.error(`${TOOL}: missing ${[...missing.map((n) => `CORRECT_${n}`), ...(apply && !expectDb ? ['--expect-db'] : [])].join(', ')}; refusing.`);
    return 2;
  }
  console.log(`${TOOL} ${apply ? 'APPLY' : 'DRY-RUN'}`);
  const { dbName } = await openRepairDb(db, { apply, allowProd: process.argv.includes('--allow-prod'), toolName: TOOL, expectDb });
  if (apply && guardCacheInvalidation({ dbName, toolName: TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] }).blocked) return 2;

  const outcome = await runCorrection(db, {
    slug: env('SLUG'), field: env('FIELD'), expected: env('EXPECTED'), value: env('VALUE'), evidence: env('EVIDENCE'),
    shares: env('SHARES') || undefined, reason: env('REASON') || undefined,
    causeRow: env('CAUSE_ROW'), noFixReason: env('NO_FIX_REASON'), exception: env('EXCEPTION') || undefined,
    actor: { name: `github:${env('ACTOR')}`, adminId: `github:${env('ACTOR')}` },
  }, apply);
  if (outcome.kind === 'REFUSED') {
    console.error(`${env('SLUG')} ${env('FIELD')} REFUSED: ${outcome.reason}`);
    return 1;
  }
  for (const w of outcome.writes) {
    console.log(`${env('SLUG')} ${w.tableName}.${w.fieldName} before=${outcome.before[w.fieldName] ?? 'blank'} after=${w.value ?? 'blank'}`);
  }
  console.log(`undo: field=${outcome.undo.field} expected=${outcome.undo.expected} value=${outcome.undo.value}`);
  console.log(`cause_row=${env('CAUSE_ROW')} no_fix_reason=${env('NO_FIX_REASON')}${env('EXCEPTION') ? ` exception=${env('EXCEPTION')}` : ''}`);
  console.log(`db=${dbName} ${outcome.kind} evidence=${env('EVIDENCE')}`);
  if (outcome.kind === 'WRITTEN') await invalidateIPOCaches(getRedisClient(), outcome.ipoId, env('SLUG'));
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
    console.error(`${TOOL} crashed: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    process.exit(2);
  });
