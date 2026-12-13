import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * OD-183 on real Postgres (ipodhan_test), driving the REAL tool as a process with saved list rows
 * (--report-file: no network) and scoped to this file's own rows (--ipo).
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/repair-open-close-dates-report82.integration.test.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const SCRAPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIST = { open: '2026-08-19', close: '2026-08-21' };

// slug -> [page id, stored open, stored close, source of both dates]
const FIXTURES: Record<string, [string, string, string, string]> = {
  'od183-own': ['948301', '2026-08-17', '2026-08-19', 'CHITTORGARH'],
  'od183-retired': ['948302', '2026-08-15', '2026-08-22', 'MONEYCONTROL'],
  'od183-exchange': ['948303', '2026-08-18', '2026-08-20', 'NSE'],
  'od183-admin': ['948304', '2026-08-18', '2026-08-20', 'ADMIN'],
  'od183-held': ['948305', '2026-08-18', '2026-08-20', 'CHITTORGARH'],
  'od183-locked': ['948306', '2026-08-18', '2026-08-20', 'CHITTORGARH'],
  'od183-same': ['948307', LIST.open, LIST.close, 'CHITTORGARH'],
  // Labelled CHITTORGARH, but NSE stated the same dates while the issue was live.
  'od183-confirmed': ['948308', '2026-08-18', '2026-08-20', 'CHITTORGARH'],
};
const REPORT = Object.values(FIXTURES).map(([id]) => ({
  Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${id}/">X IPO</a>`,
  '~Issue_Open_Date': `${LIST.open}T00:00:00.000Z`,
  '~IssueCloseDate': `${LIST.close}T00:00:00.000Z`,
}));

let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const ids: string[] = [];
let reportFile = '';

function run(args: string[]) {
  const r = spawnSync('npx', ['tsx', 'scripts/repair-open-close-dates-from-report82.ts', '--report-file', reportFile, '--ipo', ids.join(','), ...args], {
    cwd: SCRAPER,
    env: { ...process.env, REDIS_URL: '' },
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

async function snapshot() {
  const rows = await q(sql`SELECT i.slug, i.open_date::text AS open, i.close_date::text AS close, i.status::text AS status,
      (SELECT string_agg(fs.field_name || ':' || fs.source::text || ':' || coalesce(fs.previous_source::text, '-') || ':' || coalesce(fs.previous_value, '-'), ',' ORDER BY fs.field_name)
         FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name IN ('openDate', 'closeDate')) AS prov
    FROM ipos i WHERE i.slug LIKE 'od183-%'`);
  return Object.fromEntries(rows.map((r) => [r.slug, r]));
}
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'od183-%'`);

describe.skipIf(!DATABASE_URL)('repair-open-close-dates-from-report82 (OD-183) on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [pageId, open, close, source]] of Object.entries(FIXTURES)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, open_date, close_date, listing_date, verifier_url)
        VALUES (${slug}, ${slug}, 'LISTED', 'IPO', ${open}::date, ${close}::date, '2026-08-26'::date, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`}) RETURNING id`);
      for (const field of ['openDate', 'closeDate']) {
        await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) VALUES (${rows[0].id}, 'ipos', ${field}, ${source}::scraper_source, 100)`);
      }
      if (slug === 'od183-held') {
        await q(sql`INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected) VALUES ('ipos', 'openDate', ${rows[0].id}, true), ('ipos', 'closeDate', ${rows[0].id}, true)`);
      }
      if (slug === 'od183-confirmed') {
        await q(sql`UPDATE field_sources SET witnesses = ${JSON.stringify([{ at: '2026-08-18T05:00:00Z', value: '2026-08-18', source: 'NSE', outcome: 'SUPPLIED' }])}::jsonb
          WHERE ipo_id = ${rows[0].id} AND table_name = 'ipos' AND field_name IN ('openDate', 'closeDate')`);
      }
      if (slug === 'od183-locked') await q(sql`UPDATE ipos SET scraper_locked = true WHERE id = ${rows[0].id}`);
      ids.push(rows[0].id);
    }
    reportFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'od183-')), 'report.json');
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
    for (const line of ['WRITE                od183-own [LISTED] openDate', 'WRITE                od183-own [LISTED] closeDate',
      'KEEP_RETIRED_WEBSITE od183-retired [LISTED] openDate', 'KEEP_EXCHANGE        od183-exchange', 'KEEP_ADMIN           od183-admin',
      'KEEP_HELD            od183-held', 'KEEP_HELD            od183-locked', 'KEEP_CREDIBLE_WITNESS od183-confirmed']) {
      expect(r.out).toContain(line);
    }
    expect(r.out).not.toContain('od183-same [');
    expect(await snapshot()).toEqual(before);
  });

  it("apply replaces only Chittorgarh's own dates; a retired website's dates stay without the owner's flag", async () => {
    const before = await snapshot();
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('IPOs written 1;');
    const after = await snapshot();
    expect(after['od183-own']).toMatchObject({
      open: LIST.open, close: LIST.close, status: 'LISTED',
      prov: 'closeDate:CHITTORGARH:CHITTORGARH:2026-08-19,openDate:CHITTORGARH:CHITTORGARH:2026-08-17',
    });
    for (const slug of Object.keys(FIXTURES).filter((s) => s !== 'od183-own')) expect(after[slug]).toEqual(before[slug]);
  });

  it('with --replace-retired-website the retired website row is corrected too, and a second run writes nothing', async () => {
    const r = run(['--apply', '--expect-db', 'ipodhan_test', '--replace-retired-website']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('IPOs written 1;');
    const after = await snapshot();
    expect(after['od183-retired']).toMatchObject({
      open: LIST.open, close: LIST.close,
      prov: 'closeDate:CHITTORGARH:MONEYCONTROL:2026-08-22,openDate:CHITTORGARH:MONEYCONTROL:2026-08-15',
    });
    const again = run(['--apply', '--expect-db', 'ipodhan_test', '--replace-retired-website']);
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('IPOs written 0;');
    expect(await snapshot()).toEqual(after);
  });

  it('apply without --expect-db is refused', () => {
    expect(run(['--apply']).code).toBe(1);
  });
});
