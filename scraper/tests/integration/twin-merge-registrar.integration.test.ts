import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readbackFromDb, reverifyFromBackup } from '../../scripts/repair-merge-duplicate-ipo.js';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { IPORepository } from '@ipodhan/shared';

/**
 * A duplicate merge must never leave one firm's registrar name beside another firm's link (row
 * E-registrar-id-merge). The rows and firms are MADE UP: no such case has been seen on production.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const [KEEP, DROP] = ['00000000-0000-4000-9905-0000000000a1', '00000000-0000-4000-9905-0000000000a2'];
const [ALPHA, BETA] = ['00000000-0000-4000-9905-0000000000f1', '00000000-0000-4000-9905-0000000000f2'];
const IDS = [KEEP, DROP];

let pool: Pool;
let db: Awaited<ReturnType<typeof getTestDb>>;
const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;
const repo = () => new IPORepository(db as never, redis);

async function cleanup() {
  await pool.query(`DELETE FROM ipo_merge_log WHERE drop_ipo_id = ANY($1::uuid[]) OR keep_ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipo_slug_redirects WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM field_sources WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipos WHERE id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM registrars WHERE id = ANY($1::uuid[])`, [[ALPHA, BETA]]);
}

type Pair = [string | null, string | null];
async function seed(keep: Pair, drop: Pair) {
  await cleanup();
  await pool.query(`INSERT INTO registrars (id, name, short_name) VALUES ($1, 'Zzalpha Share Registry Limited', 'Zzalpha'), ($2, 'Zzbeta Share Registry Limited', 'Zzbeta')`, [ALPHA, BETA]);
  for (const [id, slug, [name, link]] of [[KEEP, 't-reg-keep', keep], [DROP, 't-reg-drop', drop]] as const) {
    await pool.query(
      `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, registrar, registrar_id)
       VALUES ($1, 'Zz Pairing Limited', $2, 'IPO', 'MAINBOARD', 'CLOSED', '2026-09-01', '2026-09-03', $3, $4)`,
      [id, slug, name, link]
    );
  }
  await pool.query(`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT $1, 'ipos', 'registrar', 'BSE', 90 WHERE $2::text IS NOT NULL`, [DROP, drop[0]]);
}

const registrarOf = async (id: string): Promise<Pair> => {
  const r = (await pool.query(`SELECT registrar, registrar_id FROM ipos WHERE id = $1`, [id])).rows[0];
  return [r.registrar, r.registrar_id];
};

beforeAll(async () => {
  if (!DATABASE_URL) return;
  db = await getTestDb();
  pool = (db as unknown as { $client: Pool }).$client;
});
afterAll(async () => {
  if (!pool) return;
  await cleanup();
  await cleanupTestDb();
});

const [A, B] = ['Zzalpha Share Registry Limited', 'Zzbeta Share Registry Limited'];

describe.skipIf(!DATABASE_URL)('a merge carries the registrar name and link together (E-registrar-id-merge)', () => {
  it.each<[string, Pair, Pair, Pair]>([
    ['the survivor names one firm, the dropped row links another', [A, null], [B, BETA], [A, null]],
    ['both name one firm, only the dropped row links it', [A, null], [A, ALPHA], [A, ALPHA]],
    ['the survivor only links one firm, the dropped row names another', [null, ALPHA], [B, BETA], [B, BETA]],
    ['the survivor links a firm, the carried name matches none', [null, ALPHA], ['Zzunknown Registrars', BETA], ['Zzunknown Registrars', null]],
    ['the dropped row names a firm without a link', [null, null], [B, null], [B, BETA]],
  ])('%s; unmerge restores both rows', async (_name, keep, drop, merged) => {
    await seed(keep, drop);
    // the backup the manual tool writes before it applies
    const plan = await repo().mergeDuplicateInto(KEEP, DROP, { apply: false, mergedBy: 'registrar.test', allowProd: false });
    const backup = path.join(os.tmpdir(), 'registrar-merge-backup.json');
    const sources = (await pool.query(`SELECT * FROM field_sources WHERE ipo_id = $1`, [DROP])).rows;
    fs.writeFileSync(backup, JSON.stringify({ keep: plan.keep, drop: plan.drop, children: { field_sources: sources } }));

    const result = await repo().mergeDuplicateInto(KEEP, DROP, { apply: true, mergedBy: 'registrar.test', allowProd: false });
    expect(await registrarOf(KEEP)).toEqual(merged);
    // the manual tool's own read-back of a correct merge passes, straight after and from the backup (E-id-merge-verify-blank)
    const checks = await readbackFromDb({ keepId: KEEP, dropId: DROP, droppedSlug: 't-reg-drop', patch: result.patch });
    expect(checks.filter((c) => !c.pass)).toEqual([]);
    expect(await reverifyFromBackup(backup)).toBe(0);
    const id = (await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1 AND unmerged_at IS NULL`, [DROP])).rows[0].id as string;
    await repo().unmergeDuplicate(id, { apply: true, unmergedBy: 'registrar.test' });
    expect(await registrarOf(KEEP)).toEqual(keep);
    expect(await registrarOf(DROP)).toEqual(drop);
  });
});
