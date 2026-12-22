import { judgedLinks, testIsin } from './helpers/judged-link.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * OD-181 on real Postgres (ipodhan_test), driving the REAL tool as a process with saved report rows
 * (--report-file: no network) and scoped to this file's own rows (--ipo).
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/repair-issue-size-report82.integration.test.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const SCRAPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOTAL_COL = 'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)';
const T452 = { note: 'repair: chittorgarh-detail source-backed, cross-checked, owner-authorized (T-452)' };

// slug -> [page id, stored rupees, source, lineage]
const FIXTURES: Record<string, [string, number, string, object | null]> = {
  'od181-own-early': ['918101', 4_250_000_000, 'CHITTORGARH', null],
  'od181-t452': ['918102', 470_000_000, 'ADMIN', T452],
  'od181-admin-touched': ['918103', 470_000_000, 'ADMIN', { ...T452, method: 'ADMIN_FIELD_WRITE', adminKeys: ['method'] }],
  'od181-document': ['918104', 111_000_000, 'DRHP', null],
  'od181-held': ['918105', 111_000_000, 'CHITTORGARH', null],
  'od181-dup-a': ['918106', 111_000_000, 'CHITTORGARH', null],
  'od181-dup-b': ['918106', 111_000_000, 'CHITTORGARH', null],
};
// E1674/E1675: the list names each page after the stored row (the stored-link check needs a name match) and is padded
// past the short-read floor the hand tool now enforces.
const REPORT = [
  ...[...new Map(Object.entries(FIXTURES).map(([slug, f]) => [f[0], slug])).entries()].map(([id, slug]) => ({
    Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${id}/">${slug}</a>`,
    '~isin': testIsin(slug),
    [TOTAL_COL]: id === '918101' ? '414.00' : '47.24',
  })),
  ...Array.from({ length: 60 }, (_, i) => ({ Company: `<a href="https://www.chittorgarh.com/ipo/pad-${i}-ipo/${990000 + i}/">od181 filler ${i}</a>`, [TOTAL_COL]: '10.00' })),
];

let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
let ids: string[] = [];
let reportFile = '';

function run(args: string[]) {
  const r = spawnSync('npx', ['tsx', 'scripts/repair-issue-size-from-report82.ts', '--report-file', reportFile, '--ipo', ids.join(','), ...args], {
    cwd: SCRAPER,
    env: { ...process.env, REDIS_URL: '' },
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

async function snapshot() {
  const rows = await q(
    sql`SELECT i.slug, i.issue_size::text AS size, fs.source::text AS src, fs.previous_source::text AS prev, fs.previous_value AS "prevValue",
            fs.data_lineage->>'tool' AS tool
       FROM ipos i JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'issueSize' AND fs.row_key = ''
      WHERE i.slug LIKE 'od181-%'`
  );
  return Object.fromEntries(rows.map((r) => [r.slug, r]));
}

const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'od181-%'`);

describe.skipIf(!DATABASE_URL)('repair-issue-size-from-report82 (OD-181) on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [pageId, size, source, lineage]] of Object.entries(FIXTURES)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, issue_size, verifier_url)
        VALUES (${slug}, ${slug}, 'LISTED', 'IPO', ${size}, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`}) RETURNING id`);
      await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence, data_lineage)
        VALUES (${rows[0].id}, 'ipos', 'issueSize', ${source}::scraper_source, 100, ${lineage === null ? null : JSON.stringify(lineage)}::jsonb)`);
      if (slug === 'od181-held') {
        await q(sql`INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected) VALUES ('ipos', 'issueSize', ${rows[0].id}, true)`);
      }
      ids.push(rows[0].id);
    }
    await judgedLinks((raw) => q(sql.raw(raw)), 'od181-');
    reportFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'od181-')), 'report.json');
    fs.writeFileSync(reportFile, JSON.stringify(REPORT));
  });

  afterAll(async () => {
    await cleanup();
    await cleanupTestDb();
  });

  it('a dry run prints each verdict and writes nothing', async () => {
    const before = await snapshot();
    const r = run([]);
    expect(r.code, r.out).toBe(0);
    for (const line of ['WRITE               od181-own-early', 'WRITE               od181-t452', 'KEEP_ADMIN          od181-admin-touched',
      'KEEP_DOCUMENT       od181-document', 'KEEP_HELD           od181-held', 'SKIPPED_UNSAFE_LINK  od181-dup-a', 'SKIPPED_UNSAFE_LINK  od181-dup-b']) {
      expect(r.out).toContain(line);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('apply writes the two replaceable rows with CHITTORGARH provenance and leaves every other row as it was', async () => {
    const before = await snapshot();
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('written 2;');
    const after = await snapshot();
    expect(after['od181-own-early']).toMatchObject({ size: '4140000000.00', src: 'CHITTORGARH', prev: 'CHITTORGARH', prevValue: '4250000000.00', tool: 'repair-issue-size-from-report82' });
    expect(after['od181-t452']).toMatchObject({ size: '472400000.00', src: 'CHITTORGARH', prev: 'ADMIN', prevValue: '470000000.00', tool: 'repair-issue-size-from-report82' });
    for (const slug of ['od181-admin-touched', 'od181-document', 'od181-held', 'od181-dup-a', 'od181-dup-b']) expect(after[slug]).toEqual(before[slug]);
  });

  it('a second apply writes nothing', async () => {
    const before = await snapshot();
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('written 0;');
    expect(await snapshot()).toEqual(before);
  });

  it('apply without --expect-db is refused', () => {
    expect(run(['--apply']).code).toBe(1);
  });
});
