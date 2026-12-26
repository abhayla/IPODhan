// A31b: drives the REAL tool (scraper/scripts/repair-bank-names.ts) as a process against real Postgres (ipodhan_test).
//   cd scraper && DATABASE_URL=postgresql://<app>:<pw>@127.0.0.1:5432/ipodhan_test \
//     npx vitest run -c vitest.integration.config.ts tests/integration/repair-bank-names.integration.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rowKeyForName } from '@ipodhan/shared/utils/company-name-normalizer';
import { getTestDb, cleanupTestDb } from '../test-utils/db';

const DATABASE_URL = process.env.DATABASE_URL;
const SCRAPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const A = '00000000-0000-4000-9a31-0000000000a1'; // joined PUBLIC_ISSUE_BANK + clean SPONSOR_BANK + joined BRLM
const H = '00000000-0000-4000-9a31-0000000000a2'; // joined bank row but the intermediary list is admin-held
const IDS = [A, H];
const MISREAD = 'ICICE Bank Limited'; // E-c21: no odd symbol, refused by the register test
const JOINED = 'Axis Bank Limited • Sponsor Banks : HDFC Bank Limited';
const CJK = 'Axis Bank Limited 使 per unit)# (per unit 7)';

let pool: Pool | null = null;

function run(args: string[]) {
  const r = spawnSync('npx', ['tsx', 'scripts/repair-bank-names.ts', '--ipo', IDS.join(','), ...args], {
    cwd: SCRAPER,
    env: { ...process.env, REDIS_URL: '' },
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

async function names(ipo: string) {
  const { rows } = await pool!.query(`SELECT role::text AS role, name FROM ipo_intermediaries WHERE ipo_id = $1::uuid ORDER BY role, name`, [ipo]);
  return rows;
}

async function cleanup() {
  await pool!.query(`DELETE FROM field_sources_retired WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool!.query(`DELETE FROM field_sources WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool!.query(`DELETE FROM field_protection_metadata WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool!.query(`DELETE FROM ipo_intermediaries WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool!.query(`DELETE FROM ipos WHERE id = ANY($1::uuid[])`, [IDS]);
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  pool = ((await getTestDb()) as unknown as { $client: Pool }).$client;
  await cleanup();
  await pool.query(
    `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date) VALUES
      ($1::uuid, 'A31b Joined Ltd', 'a31b-joined', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01'),
      ($2::uuid, 'A31b Held Ltd', 'a31b-held', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01')`,
    [A, H]
  );
  await pool.query(
    `INSERT INTO ipo_intermediaries (ipo_id, role, name, normalized_name) VALUES
      ($1::uuid, 'PUBLIC_ISSUE_BANK', $3, 'joined'),
      ($1::uuid, 'SPONSOR_BANK', 'ICICI Bank Limited', 'icici bank'),
      ($1::uuid, 'BRLM', $3, 'joined brlm'),
      ($1::uuid, 'ESCROW_BANK', $4, ''),
      ($2::uuid, 'PUBLIC_ISSUE_BANK', $3, 'joined'),
      ($1::uuid, 'SPONSOR_BANK', $5, 'icice bank')`,
    [A, H, JOINED, CJK, MISREAD]
  );
  await pool.query(
    `INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source) VALUES
      ($1::uuid, 'ipo_intermediaries', 'PUBLIC_ISSUE_BANK:joined', 'name', 'DRHP'),
      ($1::uuid, 'ipo_intermediaries', 'SPONSOR_BANK:icici bank', 'name', 'DRHP'),
      ($1::uuid, 'ipo_intermediaries', $2, 'name', 'DRHP')`,
    [A, `ESCROW_BANK:${rowKeyForName(CJK)}`]
  );
  await pool.query(
    `INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected, auto_protected, manually_edited_at, manually_edited_by, edit_note)
     VALUES ($1::uuid, 'ipo_intermediaries', '*', true, true, now(), 'a31b-test', 'held')`,
    [H]
  );
});

afterAll(async () => {
  if (!pool) return;
  await cleanup();
  await cleanupTestDb();
});

describe.skipIf(!DATABASE_URL)('repair-bank-names on real Postgres (A31b)', () => {
  it('refuses to apply without --expect-db', () => {
    const r = run(['--apply']);
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/--expect-db/);
  }, 60_000);

  it('dry run lists the joined rows, marks the held IPO as HELD, writes nothing', async () => {
    const r = run(['--expect-db', 'ipodhan_test']);
    expect(r.out).toMatch(/offending: 4/);
    expect(r.out).toMatch(/a31b-joined PUBLIC_ISSUE_BANK .* would delete/);
    expect(r.out).toMatch(/a31b-held PUBLIC_ISSUE_BANK .* HELD/);
    expect(r.out).toMatch(/RESULT read=\d+ offending=4 deleted=0 held=1/);
    expect(await names(A)).toHaveLength(5);
    expect(r.out).toMatch(/a31b-joined SPONSOR_BANK "ICICE Bank Limited" -> would delete/);
    expect(r.out).toMatch(/BEFORE bank rows=5 ipos=2; offending rows=4 on 2 ipos/);
    expect(r.out).toMatch(/AFTER \(projected\) bank rows=2 ipos=2; offending rows=1 on 1 ipos/);
  }, 60_000);

  it('--apply deletes the joined bank rows only, retires their provenance, skips the held list', async () => {
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.out).toMatch(/RESULT read=\d+ offending=4 deleted=3 held=1 vanished=0 failed=0/);
    expect(r.out).toMatch(/AFTER bank rows=2 ipos=2; offending rows=1 on 1 ipos/);
    expect(await names(A)).toEqual([
      { role: 'BRLM', name: JOINED }, // never judged: not a bank role
      { role: 'SPONSOR_BANK', name: 'ICICI Bank Limited' }, // clean
    ]);
    expect(await names(H)).toEqual([{ role: 'PUBLIC_ISSUE_BANK', name: JOINED }]); // admin-held list untouched
    const live = await pool!.query(`SELECT row_key FROM field_sources WHERE ipo_id = $1::uuid ORDER BY row_key`, [A]);
    expect(live.rows.map((x) => x.row_key)).toEqual(['SPONSOR_BANK:icici bank']);
    const retired = await pool!.query(`SELECT row_key FROM field_sources_retired WHERE ipo_id = $1::uuid`, [A]);
    expect(retired.rows.map((x) => x.row_key).sort()).toEqual(['PUBLIC_ISSUE_BANK:joined', `ESCROW_BANK:${rowKeyForName(CJK)}`].sort());
  }, 60_000);

  it('a second run finds only the held row', () => {
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.out).toMatch(/RESULT read=\d+ offending=1 deleted=0 held=1/);
  }, 60_000);
});

describe.skipIf(!DATABASE_URL)('repair-bank-names splits a joined name into two banks', () => {
  const S = '00000000-0000-4000-9a31-0000000000a3';
  const GLUED = 'HDFC Bank Limited andAxis Bank Limited';
  const only = (args: string[]) => {
    const r = spawnSync('npx', ['tsx', 'scripts/repair-bank-names.ts', '--ipo', S, '--split-only', ...args], {
      cwd: SCRAPER, env: { ...process.env, REDIS_URL: '' }, encoding: 'utf8', timeout: 120_000,
    });
    return `${r.stdout}\n${r.stderr}`;
  };
  const clean = async () => {
    for (const t of ['field_sources_retired', 'field_sources', 'ipo_intermediaries']) await pool!.query(`DELETE FROM ${t} WHERE ipo_id = $1::uuid`, [S]);
    await pool!.query(`DELETE FROM ipos WHERE id = $1::uuid`, [S]);
  };

  beforeAll(async () => {
    pool = ((await getTestDb()) as unknown as { $client: Pool }).$client;
    await clean();
    await pool.query(
      `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date)
       VALUES ($1::uuid, 'Split Banks Ltd', 'split-banks', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01')`,
      [S]
    );
    await pool.query(
      `INSERT INTO ipo_intermediaries (ipo_id, role, name, normalized_name) VALUES
        ($1::uuid, 'SPONSOR_BANK', $2, $3), ($1::uuid, 'ESCROW_BANK', 'Axis Bank Limited', $4), ($1::uuid, 'PUBLIC_ISSUE_BANK', $5, 'icice')`,
      [S, GLUED, rowKeyForName(GLUED), rowKeyForName('Axis Bank Limited'), MISREAD]
    );
    await pool.query(
      `INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source) VALUES ($1::uuid, 'ipo_intermediaries', $2, 'name', 'DRHP')`,
      [S, `SPONSOR_BANK:${rowKeyForName(GLUED)}`]
    );
  });
  afterAll(async () => { if (pool) await clean(); });

  it('dry run shows the split and writes nothing', async () => {
    const out = only(['--expect-db', 'ipodhan_test']);
    expect(out).toMatch(/would split into "HDFC Bank Limited" \+ "Axis Bank Limited"/);
    expect(await names(S)).toHaveLength(3);
  }, 60_000);

  it('--apply writes both banks in the same role with the provenance, and leaves the misread row', async () => {
    const out = only(['--apply', '--expect-db', 'ipodhan_test']);
    expect(out).toMatch(/RESULT read=3 offending=2 deleted=0 held=0 vanished=0 failed=0 split=1/);
    expect(await names(S)).toEqual([
      { role: 'ESCROW_BANK', name: 'Axis Bank Limited' },
      { role: 'PUBLIC_ISSUE_BANK', name: MISREAD },
      { role: 'SPONSOR_BANK', name: 'Axis Bank Limited' },
      { role: 'SPONSOR_BANK', name: 'HDFC Bank Limited' },
    ]);
    const { rows } = await pool!.query(`SELECT row_key, source::text AS source FROM field_sources WHERE ipo_id = $1::uuid ORDER BY row_key`, [S]);
    expect(rows).toEqual(['Axis Bank Limited', 'HDFC Bank Limited'].map((n) => ({ row_key: `SPONSOR_BANK:${rowKeyForName(n)}`, source: 'DRHP' })));
  }, 60_000);
});
