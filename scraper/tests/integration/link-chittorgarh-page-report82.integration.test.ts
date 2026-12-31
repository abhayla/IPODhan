import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * OD-182 on real Postgres (ipodhan_test), driving the REAL tool as a process with saved report rows
 * (--report-file: no network) and decisions limited to this file's own rows (--ipo).
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/link-chittorgarh-page-report82.integration.test.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const SCRAPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const url = (id: string) => `https://www.chittorgarh.com/ipo/od182-ipo/${id}/`;

// slug -> [company name, status, open date, stored link, close date]
const FIXTURES: Record<string, [string, string, string, string | null, (string | null)?]> = {
  'od182-match': ['Od182 Alpha Widgets Limited', 'LISTED', '2025-12-16', null],
  'od182-date-off': ['Od182 Beta Widgets Limited', 'LISTED', '2025-12-07', null],
  // OD-185: the whole stored window is the list's window one day early (the old date drift).
  'od182-shifted': ['Od182 Kappa Widgets Limited', 'LISTED', '2025-12-07', null, '2025-12-09'],
  // Open one day early but close on the list's own day: not the OD-185 drift signature, so it links only under OD-211 (unique name, equal close, no witness).
  'od182-open-only': ['Od182 Lambda Widgets Limited', 'LISTED', '2025-12-07', null, '2025-12-10'],
  'od182-no-name': ['Quartz Harbour Foods Limited', 'CLOSED', '2025-12-16', null],
  'od182-held': ['Od182 Delta Widgets Limited', 'LISTED', '2025-12-16', null],
  'od182-taken': ['Od182 Epsilon Widgets Limited', 'LISTED', '2025-12-16', null],
  'od182-owner': ['Od182 Unrelated Owner Limited', 'LISTED', '2025-12-16', url('928205')],
  'od182-key-taken': ['Od182 Quartzite Holdings Limited', 'LISTED', '2025-12-16', null],
  'od182-locked': ['Od182 Eta Widgets Limited', 'LISTED', '2025-12-16', null],
  'od182-own-key': ['Od182 Theta Widgets Limited', 'LISTED', '2025-12-16', null],
  // Twins: one free, one locked. The locked one is never written, yet it still makes the page ambiguous.
  'od182-twin-free': ['Od182 Iota Widgets Limited', 'LISTED', '2025-12-16', null, '2025-12-18'],
  'od182-twin-locked': ['Od182 Iota Widgets Ltd', 'LISTED', '2025-12-16', null, '2025-12-18'],
  // OD-211: open date 8 days off, close date equal, unique name. Linked only when no BSE/NSE/document stated the open date.
  'od182-wide': ['Od182 Mu Widgets Limited', 'LISTED', '2025-11-30', null, '2025-12-14'],
  'od182-wide-bse': ['Od182 Nu Widgets Limited', 'LISTED', '2025-11-30', null, '2025-12-14'],
};
const SIZED_SLUGS = ['od182-shifted', 'od182-wide'];
const SIZED_PAGES = new Set(['928210', '928212']);
const REPORT = [
  ['Od182 Alpha Widgets IPO', '928201', '2025-12-16'],
  ['Od182 Beta Widgets IPO', '928202', '2025-12-08'],
  ['Od182 Delta Widgets IPO', '928204', '2025-12-16'],
  ['Od182 Epsilon Widgets IPO', '928205', '2025-12-16'],
  ['Od182 Quartzite Holdings IPO', '928206', '2025-12-16'],
  ['Od182 Eta Widgets IPO', '928207', '2025-12-16'],
  ['Od182 Theta Widgets IPO', '928208', '2025-12-16'],
  ['Od182 Iota Widgets IPO', '928209', '2025-12-16', '2025-12-18'],
  ['Od182 Kappa Widgets IPO', '928210', '2025-12-08', '2025-12-10'],
  ['Od182 Lambda Widgets IPO', '928211', '2025-12-08', '2025-12-10'],
  ['Od182 Mu Widgets IPO', '928212', '2025-12-08', '2025-12-14'],
  ['Od182 Nu Widgets IPO', '928213', '2025-12-08', '2025-12-14'],
].map(([name, id, open, close]) => ({
  // OD-250: an issue size that agrees is what lifts a one-day-early or wide-open-date row over the line.
  ...(SIZED_PAGES.has(id) ? { 'Issue Amount (Rs.cr.)': '50' } : {}),
  Company: `<a href="/ipo/od182-ipo/${id}/">${name}</a>`,
  '~Issue_Open_Date': `${open}T00:00:00`,
  ...(close ? { '~IssueCloseDate': `${close}T00:00:00` } : {}),
}));

let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const idOf: Record<string, string> = {};
let reportFile = '';

function run(args: string[]) {
  const r = spawnSync('npx', ['tsx', 'scripts/link-chittorgarh-page-from-report82.ts', '--report-file', reportFile, '--ipo', Object.values(idOf).join(','), ...args], {
    cwd: SCRAPER,
    env: { ...process.env, REDIS_URL: '' },
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

async function snapshot() {
  const rows = await q(sql`SELECT i.slug, i.verifier_url AS link,
      (SELECT string_agg(k.key_value || ':' || k.state::text || ':' || k.bound_via, ',') FROM ipo_source_keys k
        WHERE k.ipo_id = i.id AND k.key_type = 'CG_PAGE_ID') AS keys
    FROM ipos i WHERE i.slug LIKE 'od182-%'`);
  return Object.fromEntries(rows.map((r) => [r.slug, r]));
}
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'od182-%'`);

describe.skipIf(!DATABASE_URL)('link-chittorgarh-page-from-report82 (OD-182) on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [name, status, open, link, close]] of Object.entries(FIXTURES)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, open_date, close_date, verifier_url)
        VALUES (${name}, ${slug}, ${status}::ipo_status, 'IPO', ${open}::date, ${close ?? null}::date, ${link}) RETURNING id`);
      idOf[slug] = rows[0].id;
    }
    for (const slug of SIZED_SLUGS) await q(sql`UPDATE ipos SET issue_size = 500000000 WHERE id = ${idOf[slug]}`);
    await q(sql`INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected) VALUES ('ipos', 'verifierUrl', ${idOf['od182-held']}, true)`);
    await q(sql`INSERT INTO ipo_source_keys (ipo_id, source, key_type, key_value, binding_value, state, bound_via, bound_by)
      VALUES (${idOf['od182-owner']}, 'CHITTORGARH', 'CG_PAGE_ID', '928206', '928206', 'ACTIVE', 'BACKFILL', 'test')`);
    await q(sql`UPDATE ipos SET scraper_locked = true WHERE id IN (${idOf['od182-locked']}, ${idOf['od182-twin-locked']})`);
    await q(sql`INSERT INTO ipo_source_keys (ipo_id, source, key_type, key_value, binding_value, state, bound_via, bound_by, state_reason)
      VALUES (${idOf['od182-own-key']}, 'CHITTORGARH', 'CG_PAGE_ID', '928208', NULL, 'DISPUTED', 'NAME', 'test', 'test dispute')`);
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence, data_lineage)
      VALUES (${idOf['od182-wide-bse']}, 'ipos', 'openDate', 'BSE', 90, '{}'::jsonb)`);
    reportFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'od182-')), 'report.json');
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
    for (const line of ['LINK              od182-match', 'SCORE_HELD        od182-date-off', 'LINK              od182-shifted', 'scores 10, next', 'LINK              od182-open-only', 'NO_NAME_MATCH     od182-no-name',
      'KEEP_HELD         od182-held', 'PAGE_TAKEN        od182-taken', 'PAGE_TAKEN        od182-key-taken',
      'KEEP_HELD         od182-locked', 'KEY_ON_ROW        od182-own-key', 'STORED_AMBIGUOUS  od182-twin-free', 'KEEP_HELD         od182-twin-locked', 'LINK              od182-wide', 'OD-211', 'SCORE_HELD        od182-wide-bse']) {
      expect(r.out).toContain(line);
    }
    expect(r.out).not.toContain('od182-owner [');
    expect(await snapshot()).toEqual(before);
  });

  it('a stored window that moved between the plan and the write is skipped, nothing written (OD-185)', async () => {
    const { applyLink } = await import('../../scripts/link-chittorgarh-page-from-report82');
    const before = await snapshot();
    await q(sql`UPDATE ipos SET close_date = '2025-12-10' WHERE id = ${idOf['od182-shifted']}`);
    try {
      const planned = { id: idOf['od182-shifted'], slug: 'od182-shifted', companyName: FIXTURES['od182-shifted'][0], status: 'LISTED', openDate: '2025-12-07', closeDate: '2025-12-09', verifierUrl: null, held: false };
      const page = { pageId: '928210', url: url('928210'), name: 'Od182 Kappa Widgets', openDate: '2025-12-08', closeDate: '2025-12-10' };
      expect(await applyLink(planned, page, null)).toBeNull();
    } finally {
      await q(sql`UPDATE ipos SET close_date = '2025-12-09' WHERE id = ${idOf['od182-shifted']}`);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('a link that is not https, and a hold placed after the plan, are not stored: the key is undone, no error (OD-187)', async () => {
    const { applyPageLink } = await import('../../src/services/chittorgarh-page-link');
    const before = await snapshot();
    const dropped: string[] = [];
    const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', keys: async () => [], del: async (...k: string[]) => { dropped.push(...k); return 0; } };
    const planned = { id: idOf['od182-match'], slug: 'od182-match', companyName: FIXTURES['od182-match'][0], status: 'LISTED', openDate: '2025-12-16', closeDate: null, verifierUrl: null, held: false, inScope: true };
    const page = { pageId: '928201', url: url('928201'), name: 'Od182 Alpha Widgets', openDate: '2025-12-16', closeDate: null };
    // 1. The shared hint writer refuses anything but an https chittorgarh.com link.
    expect(await applyPageLink(db as never, planned, { ...page, url: page.url.replace('https://', 'http://') }, redis, 'closed-row-reconcile')).toBeNull();
    // 2. An admin holds the link between the plan and the write.
    await q(sql`INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected) VALUES ('ipos', 'verifierUrl', ${idOf['od182-match']}, true)`);
    try {
      expect(await applyPageLink(db as never, planned, page, redis, 'closed-row-reconcile')).toBeNull();
    } finally {
      await q(sql`DELETE FROM field_protection_metadata WHERE ipo_id = ${idOf['od182-match']}`);
    }
    expect(dropped).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it('the live pass stamps its own name on the key and drops the cache only after the commit (OD-187)', async () => {
    const { runPageLinkPass } = await import('../../src/services/chittorgarh-page-link');
    const before = await snapshot();
    const dropped: string[] = [];
    const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', keys: async () => [], del: async (...k: string[]) => { dropped.push(...k); return 0; } };
    const r = await runPageLinkPass({ db: db as never, redis, records: REPORT, apply: true, onlyIpoIds: new Set([idOf['od182-match']]), boundBy: 'closed-row-reconcile' });
    expect(r).toMatchObject({ linked: 1, linkedSlugs: ['od182-match'], failed: 0 });
    expect(dropped).toContain('ipo:detail:od182-match');
    const key = await q(sql`SELECT bound_by FROM ipo_source_keys WHERE ipo_id = ${idOf['od182-match']} AND key_type = 'CG_PAGE_ID'`);
    expect(key).toEqual([{ bound_by: 'closed-row-reconcile' }]);
    await q(sql`UPDATE ipos SET verifier_url = NULL WHERE id = ${idOf['od182-match']}`);
    await q(sql`DELETE FROM ipo_source_keys WHERE ipo_id = ${idOf['od182-match']}`);
    expect(await snapshot()).toEqual(before);
  });

  it('apply links the proven rows, binds its page id, and leaves every other row as it was', async () => {
    const before = await snapshot();
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('linked 4;');
    const after = await snapshot();
    expect(after['od182-match']).toMatchObject({ link: url('928201'), keys: '928201:ACTIVE:NAME' });
    // The link is identity only: the stored dates of the shifted row are left for the date catch-up (OD-183).
    expect(after['od182-shifted']).toMatchObject({ link: url('928210'), keys: '928210:ACTIVE:NAME' });
    // OD-211: the unwitnessed wide-open-date row links on its unique name and equal close date; the BSE-witnessed one does not.
    expect(after['od182-wide']).toMatchObject({ link: url('928212'), keys: '928212:ACTIVE:NAME' });
    expect(after['od182-open-only']).toMatchObject({ link: url('928211'), keys: '928211:ACTIVE:NAME' });
    for (const slug of Object.keys(FIXTURES).filter((s) => !['od182-match', 'od182-shifted', 'od182-wide', 'od182-open-only'].includes(s))) expect(after[slug]).toEqual(before[slug]);
  });

  it('a second apply writes nothing', async () => {
    const before = await snapshot();
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('linked 0;');
    expect(await snapshot()).toEqual(before);
  });

  it('apply without --expect-db is refused', () => {
    expect(run(['--apply']).code).toBe(1);
  });
});
