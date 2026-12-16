import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The earlier-years catch-up on real Postgres (ipodhan_test): the REAL tool as a process, saved list
 * rows (--report-file: no network). It must fill a blank IPO of an earlier year and nothing else.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/fill-issue-type-fresh-ofs-report82-years.integration.test.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const SCRAPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// slug -> [company name, open date]
const FIXTURES: Record<string, [string, string]> = {
  'yr82-old-blank': ['Yr82 Alpha Gadgets Limited', '2025-12-16'],
  'yr82-has-value': ['Yr82 Beta Gadgets Limited', '2025-12-16'],
  'yr82-date-off': ['Yr82 Gamma Gadgets Limited', '2025-12-15'],
  'yr82-locked': ['Yr82 Delta Gadgets Limited', '2025-12-16'],
};
// A stored row with NO open date (a draft-stage relaunch) and the same company's older list row.
const NO_DATE_SLUG = 'yr82-no-open-date';
let nextPage = 938000;
const listRow = (name: string, open: string | null) => ({
  // A distinct page id per row: rows sharing one id are grouped as one issue by the fresh/OFS fill.
  Company: `<a href="/ipo/yr82-ipo/${nextPage++}/">${name} IPO</a>`,
  'Pricing Method': 'Bookbuilding',
  'Fresh Capital (Rs.cr.)': '300.00',
  'Offer for sale (Rs.cr.)': '100.00',
  'Issue Amount (Rs.cr.)': '400.00',
  '~Issue_Open_Date': open ? `${open}T00:00:00` : '',
});
const REPORT = [
  ...['Alpha', 'Beta', 'Gamma', 'Delta'].map((n) => listRow(`Yr82 ${n} Gadgets`, '2025-12-16')),
  listRow('Yr82 Epsilon Gadgets', '2024-05-06'),
  listRow('Yr82 Alpha Gadgets Undated', null),
  // The fill refuses a list shorter than 50 rows (a short read), so pad with rows that match nothing.
  ...Array.from({ length: 50 }, (_, i) => listRow(`Yr82 Filler Number ${i} Unmatched`, '2025-01-06')),
];

let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const idOf: Record<string, string> = {};
let reportFile = '';

function run(args: string[]) {
  const r = spawnSync('npx', ['tsx', 'scripts/fill-issue-type-fresh-ofs-from-report82-years.ts', '--report-file', reportFile, ...args], {
    cwd: SCRAPER,
    env: { ...process.env, REDIS_URL: '' },
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

async function snapshot() {
  const rows = await q(sql`SELECT i.slug, d.issue_type::text AS type, d.fresh_issue::text AS fresh, d.ofs_issue::text AS ofs,
      (SELECT string_agg(fs.field_name || ':' || fs.source::text, ',' ORDER BY fs.field_name) FROM field_sources fs
        WHERE fs.ipo_id = i.id AND fs.table_name = 'ipo_details') AS prov
    FROM ipos i LEFT JOIN ipo_details d ON d.ipo_id = i.id WHERE i.slug LIKE 'yr82-%'`);
  return Object.fromEntries(rows.map((r) => [r.slug, r]));
}
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'yr82-%'`);

describe.skipIf(!DATABASE_URL)('fill-issue-type-fresh-ofs-from-report82-years on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [name, open]] of Object.entries(FIXTURES)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, open_date)
        VALUES (${name}, ${slug}, 'LISTED', 'IPO', ${open}::date) RETURNING id`);
      idOf[slug] = rows[0].id;
    }
    const nd = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type) VALUES ('Yr82 Epsilon Gadgets Limited', ${NO_DATE_SLUG}, 'UPCOMING', 'IPO') RETURNING id`);
    idOf[NO_DATE_SLUG] = nd[0].id;
    await q(sql`INSERT INTO ipo_details (ipo_id, issue_type, fresh_issue, ofs_issue, data_source) VALUES (${idOf['yr82-has-value']}, 'FIXED_PRICE', 1000000000, 0, 'DRHP')`);
    // OD-237: the split is only written against an exchange-owned issue size (3,000,000,000 + 1,000,000,000).
    for (const slug of ['yr82-old-blank', 'yr82-locked', 'yr82-date-off', NO_DATE_SLUG]) {
      await q(sql`UPDATE ipos SET issue_size = 4000000000 WHERE id = ${idOf[slug]}`);
      await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_by) VALUES (${idOf[slug]}, 'ipos', '', 'issueSize', 'NSE', 90, 'seed')`);
    }
    await q(sql`UPDATE ipos SET scraper_locked = true WHERE id = ${idOf['yr82-locked']}`);
    reportFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'yr82-')), 'report.json');
    fs.writeFileSync(reportFile, JSON.stringify(REPORT));
  });

  afterAll(async () => {
    await cleanup();
    await cleanupTestDb();
  });

  it('a dry run names what it would fill and writes nothing', async () => {
    const before = await snapshot();
    const r = run([]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`WOULD_FILL ${idOf['yr82-old-blank']} issue_type = BOOK_BUILDING`);
    expect(r.out).toContain(`WOULD_FILL ${idOf['yr82-old-blank']} fresh_issue = 3000000000`);
    expect(r.out).not.toContain(idOf['yr82-has-value']);
    for (const slug of ['yr82-date-off', 'yr82-locked', NO_DATE_SLUG]) expect(r.out).not.toContain(`WOULD_FILL ${idOf[slug]}`);
    expect(r.out).toContain('dropped 1 list rows with no open date');
    expect(r.out).toMatch(/fresh\/OFS: .*"blockedByAdmin":1.*"dateMismatch":1.*"dateUnknown":1/);
    expect(await snapshot()).toEqual(before);
  });

  it('apply fills the blank earlier-year IPO with CHITTORGARH provenance and leaves the others as they were', async () => {
    const before = await snapshot();
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.code, r.out).toBe(0);
    const after = await snapshot();
    expect(after['yr82-old-blank']).toMatchObject({ type: 'BOOK_BUILDING', fresh: '3000000000.00', ofs: '1000000000.00' });
    expect(after['yr82-old-blank'].prov).toBe('freshIssue:CHITTORGARH,issueType:CHITTORGARH,ofsIssue:CHITTORGARH');
    for (const slug of ['yr82-has-value', 'yr82-date-off', 'yr82-locked', NO_DATE_SLUG]) expect(after[slug]).toEqual(before[slug]);
    expect(r.out).toMatch(/fresh\/OFS: .*"filled":1.*"blockedByAdmin":1.*"dateMismatch":1.*"dateUnknown":1/);
  });

  it('a second apply fills nothing', async () => {
    const before = await snapshot();
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('values filled 0;');
    expect(await snapshot()).toEqual(before);
  });

  it('apply without --expect-db is refused', () => {
    expect(run(['--apply']).code).toBe(1);
  });
});
