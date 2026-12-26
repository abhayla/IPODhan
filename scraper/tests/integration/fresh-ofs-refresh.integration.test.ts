// implements: OD-180 (until listing, Chittorgarh may replace ITS OWN earlier fresh/OFS pair). Real Postgres (ipodhan_test).
// Shape of the prod row read 16 Dec 2026: Anjali Labtech UPCOMING, fresh 925 + OFS 300 written by the fill, report now 925 + 175.
import { judgedLinks, testIsin } from './helpers/judged-link.js';
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb } from '../test-utils/db';
import { FieldSourcesRepository } from '@ipodhan/shared';
import { DataConflictsRepository } from '@ipodhan/shared/repositories';
import { makeIpoDetailsWriter } from '../../src/services/filing-persist-deps.js';
import { makeIssueTypeJobDeps } from '../../src/services/chittorgarh-issue-type-job.js';
import { makeFreshOfsJobDeps, runFreshOfsFillJob } from '../../src/services/chittorgarh-fresh-ofs-fill.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const ids = (n: number) => `00000000-0000-4000-8000-0000001800${String(n).padStart(2, '0')}`;
const PAGE = (n: number) => 770000 + n;
const CASES: Record<string, { n: number; status: string; own: boolean; fresh: string; ofs: string }> = {
  upcoming: { n: 1, status: 'UPCOMING', own: true, fresh: '9250000000', ofs: '3000000000' },
  // Reconciles with the issue size (900 + 200 = 1,100 cr): a contradicting LISTED pair is blanked instead (OD-261).
  listed: { n: 2, status: 'LISTED', own: true, fresh: '9000000000', ofs: '2000000000' },
  drhp: { n: 3, status: 'UPCOMING', own: false, fresh: '9250000000', ofs: '3000000000' },
};
const rowFor = (n: number) => ({
  Company: `<a href="/ipo/ofs-refresh-${n}-ipo/${PAGE(n)}/">Ofsrefresh ${n} Ltd IPO</a>`,
  'Pricing Method': 'Bookbuilding', 'Fresh Capital (Rs.cr.)': '925.00', 'Offer for sale (Rs.cr.)': '175.00', 'Issue Amount (Rs.cr.)': '1100.00',
  '~Issue_Open_Date': '2026-12-18T00:00:00',
});
const noop = new Proxy({}, { get: () => async () => null }) as never;
const logger = { info: () => {}, warn: () => {} };

describe.skipIf(!RUN)('OD-180 fresh/OFS refresh on real Postgres', () => {
  let db: any;
  const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
  async function seed() {
    for (const c of Object.values(CASES)) {
      const id = ids(c.n);
      await q(sql`DELETE FROM ipos WHERE id = ${id}::uuid`);
      await q(sql`INSERT INTO ipos (id, company_name, slug, status, offering_type, open_date, verifier_url)
        VALUES (${id}::uuid, ${`Ofsrefresh ${c.n} Ltd`}, ${`ofs-refresh-${c.n}`}, ${c.status}, 'IPO', '2026-12-18',
                ${`https://www.chittorgarh.com/ipo/ofs-refresh-${c.n}-ipo/${PAGE(c.n)}/`})`);
      // OD-237: the split is checked against an exchange-owned issue size (the report's total, Rs 1,100 cr).
      await q(sql`UPDATE ipos SET issue_size = 11000000000 WHERE id = ${id}::uuid`);
      await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_by)
        VALUES (${id}::uuid, 'ipos', '', 'issueSize', 'NSE', 90, 'seed')`);
      await q(sql`INSERT INTO ipo_details (ipo_id, fresh_issue, ofs_issue, data_source) VALUES (${id}::uuid, ${c.fresh}, ${c.ofs}, 'CHITTORGARH')`);
      for (const [f, col] of [['freshIssue', 'Fresh Capital (Rs.cr.)'], ['ofsIssue', 'Offer for sale (Rs.cr.)']]) {
        await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by, updated_at)
          VALUES (${id}::uuid, 'ipo_details', '', ${f}, ${c.own ? 'CHITTORGARH' : 'DRHP'}, 60,
                  ${JSON.stringify(c.own ? { method: 'CHITTORGARH_REPORT_82', field: col } : { method: 'FILING_EXTRACTION' })}::jsonb,
                  'seed', '2026-12-13 15:50:00')`);
      }
    }
    await q(sql`UPDATE ipo_details SET ofs_issue = ofs_issue WHERE false`);
    await judgedLinks((raw) => q(sql.raw(raw)), 'ofs-refresh-');
  }
  async function runJob(protect?: (id: string) => boolean) {
    const writer = makeIpoDetailsWriter();
    const report = [...Object.values(CASES).map((c) => rowFor(c.n)),
      ...Array.from({ length: 60 }, (_, i) => ({ Company: `<a href="/ipo/pad-${i}/${990000 + i}/">Pad ${i} IPO</a>`, 'Issue Amount (Rs.cr.)': '1' }))];
    const base = makeIssueTypeJobDeps(db, writer, new FieldSourcesRepository(db, noop) as never,
      (async (id: string, _t: string, data: Record<string, unknown>) => ({ filtered: protect && protect(id) ? {} : data })) as never, logger as never);
    base.fetchReport = async () => report;
    const conflicts = new DataConflictsRepository(db, noop);
    return runFreshOfsFillJob(makeFreshOfsJobDeps(base, writer, conflicts as never, (async (_i: string, _t: string, d: Record<string, unknown>) => ({ filtered: d })) as never));
  }
  const pair = async (n: number) => (await q(sql`SELECT fresh_issue::text f, ofs_issue::text o FROM ipo_details WHERE ipo_id = ${ids(n)}::uuid`))[0];
  const prov = async (n: number, f: string) => (await q(sql`SELECT previous_value pv, source::text s, updated_at::text ua FROM field_sources WHERE ipo_id = ${ids(n)}::uuid AND field_name = ${f}`))[0];

  beforeAll(async () => { db = await getTestDb(); });
  beforeEach(seed);

  it('refreshes the own-fill pair while UPCOMING; previous OFS value kept; the unchanged fresh leg is not re-stamped; run 2 writes nothing', async () => {
    const before = await prov(1, 'freshIssue');
    const s1 = await runJob();
    expect(s1.refreshedIds).toContain(ids(1));
    expect(Number((await pair(1)).o)).toBe(1750000000);
    expect(Number((await pair(1)).f)).toBe(9250000000);
    expect(Number((await prov(1, 'ofsIssue')).pv)).toBe(3000000000);
    expect((await prov(1, 'freshIssue')).ua).toBe(before.ua);
    const s2 = await runJob();
    expect(s2.refreshedIds).not.toContain(ids(1));
  });
  it('a pair proven from the issue page stays the fill own pair: it is still refreshed', async () => {
    await q(sql`UPDATE field_sources SET data_lineage = '{"method":"CHITTORGARH_DETAIL_RESERVED_PART"}'::jsonb
      WHERE ipo_id = ${ids(1)}::uuid AND table_name = 'ipo_details'`);
    expect((await runJob()).refreshedIds).toContain(ids(1));
  });
  it('never touches a pair whose provenance is a document', async () => {
    await runJob();
    expect(Number((await pair(3)).o)).toBe(3000000000);
  });
  it('LISTED: value kept and exactly one OD-75 row after two runs', async () => {
    await q(sql`DELETE FROM data_conflicts WHERE ipo_id = ${ids(2)}::uuid`);
    await runJob(); await runJob();
    expect(Number((await pair(2)).o)).toBe(2000000000);
    const rows = await q(sql`SELECT field_name f, resolution_reason r, severity sv FROM data_conflicts WHERE ipo_id = ${ids(2)}::uuid`);
    expect(rows.filter((r) => r.f === 'ofsIssue')).toEqual([{ f: 'ofsIssue', r: 'SOURCE_CHANGED_OWN_VALUE', sv: 'INFO' }]);
    expect(rows.filter((r) => r.f === 'freshIssue')).toHaveLength(1);
  });
  it('compare-and-swap: a pair changed between the read and the write is not overwritten', async () => {
    const w = makeIpoDetailsWriter();
    const r = await w.refreshFreshOfsFromOwnReport!(ids(1), { fresh: '9250000000', ofs: '2900000000' }, { freshIssue: '9250000000', ofsIssue: '1750000000' });
    expect(r).toEqual({ wrote: false, reason: 'pair_changed' });
    expect(Number((await pair(1)).o)).toBe(3000000000);
  });
  it('the writer re-reads status: a row that turned LISTED is not refreshed', async () => {
    await q(sql`UPDATE ipos SET status = 'LISTED' WHERE id = ${ids(1)}::uuid`);
    const r = await makeIpoDetailsWriter().refreshFreshOfsFromOwnReport!(ids(1), { fresh: '9250000000', ofs: '3000000000' }, { freshIssue: '9250000000', ofsIssue: '1750000000' });
    expect(r).toEqual({ wrote: false, reason: 'status' });
  });
  it('a locked IPO over two runs: nothing written, no notification, reason held', async () => {
    await q(sql`UPDATE ipos SET scraper_locked = true WHERE id = ${ids(1)}::uuid`);
    const n0 = (await q(sql`SELECT count(*)::int n FROM admin_notifications`).catch(() => [{ n: 0 }]))[0].n;
    const s1 = await runJob(); const s2 = await runJob();
    expect(Number((await pair(1)).o)).toBe(3000000000);
    expect(s1.refreshNotWritten).toContainEqual({ id: ids(1), reason: 'held' });
    expect(s2.refreshNotWritten).toContainEqual({ id: ids(1), reason: 'held' });
    const n1 = (await q(sql`SELECT count(*)::int n FROM admin_notifications`).catch(() => [{ n: 0 }]))[0].n;
    expect(n1).toBe(n0);
  });
});
