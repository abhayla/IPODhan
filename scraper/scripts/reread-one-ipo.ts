/**
 * D177: name ONE IPO for a re-read with the current reader, for a value known to be wrong. The automatic
 * re-read leaves IPOs closed over 7 days ago alone; this adds the IPO's id to `reread:requested`, which the
 * scraper's next re-read pass picks up. Writes nothing to the database. Dry run unless --apply.
 *
 *   npx tsx scripts/reread-one-ipo.ts --ipo <slug> [--apply --expect-db <name> [--allow-prod]]
 */
// repair-tool-exempt: 2026-12-26 writes one Redis request set, no database row
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { db } from '@ipodhan/shared/db';
import { getRedisClient } from '@ipodhan/shared';
import { guardCacheInvalidation, openRepairDb, readExpectDbFlag } from './lib/repair-tool.js';
import { inRereadWindow, readRereadRequest, requestReread, REREAD_REQUEST_KEY } from '../src/services/reread-window.js';

const TOOL = 'reread-one-ipo';

async function main(argv: string[]): Promise<void> {
  const apply = argv.includes('--apply');
  const at = argv.indexOf('--ipo');
  const slug = at >= 0 ? argv[at + 1] : undefined;
  if (!slug || slug.startsWith('--')) throw new Error(`${TOOL}: --ipo <slug> is required`);
  const expectDb = readExpectDbFlag(argv);
  if (apply && !expectDb) throw new Error(`${TOOL}: --apply needs --expect-db <name>`);
  const { dbName } = await openRepairDb(db as never, { apply, allowProd: argv.includes('--allow-prod'), toolName: TOOL, expectDb });

  const found = await db.execute(sql`
    select i.id::text as id, i.status::text as status, i.close_date::text as close_date,
           (select count(*) from documents d where d.ipo_id = i.id and d.is_active is not false
                and d.extraction_status = 'COMPLETED')::int as read_documents
      from ipos i where i.slug = ${slug}`);
  const ipo = (found as unknown as { rows: Array<{ id: string; status: string; close_date: string | null; read_documents: number }> }).rows[0];
  if (!ipo) throw new Error(`${TOOL}: no IPO with slug ${slug} in ${dbName}`);
  const automatic = inRereadWindow({ status: ipo.status, closeDate: ipo.close_date }, new Date());
  console.log(
    `DB=${dbName} ipo=${slug} status=${ipo.status} close_date=${ipo.close_date ?? 'none'} ` +
      `read_documents=${ipo.read_documents} automatic_reread=${automatic ? 'yes' : 'no'}`
  );
  const held = await readRereadRequest(getRedisClient(), ipo.id).catch(() => null);
  if (held) console.log(`Already requested: ${held.owed.length} document(s) owed${held.reason ? ` (${held.reason})` : ''}`);
  if (!apply) {
    console.log('Dry run: nothing requested. A re-read happens only for documents read by an older reader version.');
    return;
  }

  // A loopback Redis off the serving box is not the slot's Redis: the request would never be seen.
  if (guardCacheInvalidation({ dbName, toolName: TOOL, keys: [REREAD_REQUEST_KEY] }).blocked) {
    throw new Error(`${TOOL}: this Redis is not ${dbName}'s; nothing requested`);
  }
  const redis = getRedisClient();
  try {
    await requestReread(redis, ipo.id);
    console.log(`Requested: ${slug} (${ipo.id}) is in ${REREAD_REQUEST_KEY} until it is read once, at most 7 days.`);
  } finally {
    redis.disconnect();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv)
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
