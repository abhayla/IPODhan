// implements: OD-261 (amends OD-237). Real Postgres (ipodhan_test).
// Rows as read on PRODUCTION 23 Dec 2026 (provenance-readings run 51147151295; fill log run 51147126185): a
// Chittorgarh-owned issue size, no exchange witness on field_sources, the exchange's own size only in data_conflicts.
// The fill withheld every one of these ("ISSUE_SIZE_NOT_VERIFIED"). Report cells: report 82, read the same day.
import { judgedLinks } from './helpers/judged-link.js';
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb } from '../test-utils/db';
import { FieldSourcesRepository } from '@ipodhan/shared';
import { DataConflictsRepository } from '@ipodhan/shared/repositories';
import { makeIpoDetailsWriter } from '../../src/services/filing-persist-deps.js';
import { makeIssueTypeJobDeps } from '../../src/services/chittorgarh-issue-type-job.js';
import { makeFreshOfsJobDeps, runFreshOfsFillJob } from '../../src/services/chittorgarh-fresh-ofs-fill.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);

// `at` is detected_at in UTC. Every IPO here opens 22 Dec 2026 (IST), i.e. 21 Dec 18:30 UTC. Default: the day before.
// From the open day the exchange figure on prod is NET OF THE ANCHOR PORTION (Supreet 400 -> 280 cr).
type Conflict = [source: 'NSE' | 'BSE' | 'CHITTORGARH' | 'DRHP', value: string, severity: 'INFO' | 'WARNING' | 'CRITICAL', open?: boolean, at?: string, field?: string];
const PRE = '2026-12-21 08:30:00';
const OPEN_DAY = '2026-12-22 08:30:00';
interface Case { n: number; status: string; size: string; report: [amount: string, fresh: string, ofs: string]; conflicts: Conflict[]; stored?: [string, string]; band?: [number, number]; doc?: 'RHP' | 'DRHP';
  anchor?: 'REPORT' | 'SITE' }
const CASES: Record<string, Case> = {
  supreet: { n: 1, status: 'OPEN', size: '4000000000', report: ['400.00', '400.00', ''], conflicts: [['BSE', '3999999964', 'INFO'], ['BSE', '2800000082', 'CRITICAL', false, OPEN_DAY]] },
  sagar: { n: 2, status: 'OPEN', size: '34092900000', report: ['3409.29', '1199.79', '2209.50'], conflicts: [['BSE', '34097409516', 'INFO'], ['BSE', '19014675189', 'CRITICAL', false, OPEN_DAY]] },
  conceptia: { n: 3, status: 'UPCOMING', size: '210700000', report: ['20.01', '20.01', ''], conflicts: [['NSE', '200323200', 'INFO']] },
  anjali: { n: 4, status: 'CLOSED', size: '11000000000', report: ['1100.00', '925.00', '175.00'], stored: ['9250000000', '3000000000'],
    conflicts: [['NSE', '10999998976', 'INFO'], ['BSE', '7699999744', 'CRITICAL', false, OPEN_DAY]] },
  // 134.64 / 127.71 = 1.054 is above the band, but 127.71 x 136/129 = 134.64 exactly: verified at the cap.
  krishna: { n: 5, band: [129, 136], status: 'OPEN', size: '1346400000', report: ['134.64', '122.40', '12.24'], conflicts: [['BSE', '1277100000', 'WARNING'], ['BSE', '893970000', 'CRITICAL', false, OPEN_DAY]] },
  transline: { n: 11, band: [252, 265], status: 'UPCOMING', size: '4290700000', report: ['429.07', '', '429.07'], conflicts: [['NSE', '4080258000', 'INFO']] },
  // Stays blank: at the cap the same reading gives 134.64, the report says 135.99 (1% off).
  offcap: { n: 12, band: [129, 136], status: 'OPEN', size: '1359900000', report: ['135.99', '122.40', '13.59'], conflicts: [['BSE', '1277100000', 'WARNING']] },
  // Stays blank: no exchange reading at all.
  maharaja: { n: 6, status: 'OPEN', size: '4000000000', report: ['400.00', '400.00', ''], conflicts: [] }, // another IPO's reading must not count
  // Stays blank: an exchange reading in the band, but a CRITICAL conflict is still open.
  stillopen: { n: 7, status: 'OPEN', size: '4000000000', report: ['400.00', '400.00', ''], conflicts: [['BSE', '3999999964', 'INFO'], ['BSE', '2800000082', 'CRITICAL', true, OPEN_DAY]] },
  // OD-298: the open BSE figure is lower, NSE stated 1,100 cr before the open and 925 + 175 adds to it: filled.
  bseshort: { n: 14, status: 'CLOSED', size: '11000000000', report: ['1100.00', '925.00', '175.00'],
    conflicts: [['NSE', '10999998976', 'INFO'], ['BSE', '7699999744', 'CRITICAL', true, OPEN_DAY]] },
  // OD-298: the same, but the total is stated by the RHP (final) or only by the DRHP (draft, never counts).
  rhpshort: { n: 15, status: 'CLOSED', size: '11000000000', report: ['1100.00', '925.00', '175.00'], doc: 'RHP',
    conflicts: [['BSE', '7699999744', 'CRITICAL', true, OPEN_DAY]] },
  drhpshort: { n: 16, status: 'CLOSED', size: '11000000000', report: ['1100.00', '925.00', '175.00'], doc: 'DRHP',
    conflicts: [['BSE', '7699999744', 'CRITICAL', true, OPEN_DAY]] },
  // OD-301 (Elevate Campuses): anchors Rs 945 cr from the exchange's anchor report + NSE's public book at the floor
  // price = 2,100 cr. A book filled from a website has totals but no investor names and never counts.
  anchorbook: { n: 17, status: 'CLOSED', size: '21000000000', band: [343, 362], report: ['2100.00', '2100.00', ''], anchor: 'REPORT',
    conflicts: [['NSE', '11549999524', 'CRITICAL', true, OPEN_DAY]] },
  sitebook: { n: 18, status: 'CLOSED', size: '21000000000', band: [343, 362], report: ['2100.00', '2100.00', ''], anchor: 'SITE',
    conflicts: [['NSE', '11549999524', 'CRITICAL', true, OPEN_DAY]] },
  // Stays blank: a second Chittorgarh figure is self-agreement, not a reading.
  selfonly: { n: 8, status: 'OPEN', size: '4000000000', report: ['400.00', '400.00', ''], conflicts: [['CHITTORGARH', '4000000000.00', 'INFO']] },
  // Stays blank: an older reading agreed, a LATER pre-open reading replaced it and does not.
  stale: { n: 9, status: 'OPEN', size: '4000000000', report: ['400.00', '400.00', ''],
    conflicts: [['BSE', '3999999964', 'INFO', false, '2026-12-18 08:30:00'], ['NSE', '2500000000', 'CRITICAL', false, PRE]] },
  // Stays blank: the reading is for another field, or not from an exchange.
  otherfield: { n: 10, status: 'OPEN', size: '4000000000', report: ['400.00', '400.00', ''],
    conflicts: [['BSE', '3999999964', 'INFO', false, PRE, 'lotSize'], ['DRHP', '4000000000', 'INFO']] },
  // Stays blank: the same reading as supreet, on a row with no second identifier (OD-252).
  noid: { n: 13, status: 'OPEN', size: '4000000000', report: ['400.00', '400.00', ''], conflicts: [['BSE', '3999999964', 'INFO']] },
};
const ids = (n: number) => `00000000-0000-4000-8000-0000002610${String(n).padStart(2, '0')}`;
const PAGE = (n: number) => 780000 + n;
const noop = new Proxy({}, { get: () => async () => null }) as never;
const logger = { info: () => {}, warn: () => {} };

describe.skipIf(!RUN)('OD-261: an exchange issue size recorded in data_conflicts verifies the report-82 split', () => {
  let db: any;
  const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
  const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'od261-%'`);
  async function runJob() {
    const writer = makeIpoDetailsWriter();
    const report = [
      ...Object.entries(CASES).map(([k, c]) => ({
        Company: `<a href="/ipo/od261-${k}-ipo/${PAGE(c.n)}/">Od261 ${k} IPO</a>`,
        'Issue Amount (Rs.cr.)': c.report[0], 'Fresh Capital (Rs.cr.)': c.report[1], 'Offer for sale (Rs.cr.)': c.report[2],
        '~Issue_Open_Date': '2026-12-22T00:00:00.000Z',
      })),
      ...Array.from({ length: 60 }, (_, i) => ({ Company: `<a href="/ipo/pad-${i}/${990000 + i}/">Pad ${i} IPO</a>`, 'Issue Amount (Rs.cr.)': '1' })),
    ];
    const allow = (async (_i: string, _t: string, d: Record<string, unknown>) => ({ filtered: d })) as never;
    const base = makeIssueTypeJobDeps(db, writer, new FieldSourcesRepository(db, noop) as never, allow, logger as never);
    base.fetchReport = async () => report;
    return runFreshOfsFillJob(makeFreshOfsJobDeps(base, writer, new DataConflictsRepository(db, noop) as never, allow));
  }
  const pair = async (k: string) => {
    const r = (await q(sql`SELECT fresh_issue::text f, ofs_issue::text o FROM ipo_details WHERE ipo_id = ${ids(CASES[k].n)}::uuid`))[0];
    return r && r.f != null ? [Number(r.f), Number(r.o)] : null;
  };

  beforeAll(async () => { db = await getTestDb(); });
  afterAll(async () => { await cleanup(); });
  beforeEach(async () => {
    await cleanup();
    for (const [k, c] of Object.entries(CASES)) {
      const id = ids(c.n);
      await q(sql`INSERT INTO ipos (id, company_name, slug, status, offering_type, open_date, verifier_url, issue_size, price_range_min, price_range_max)
        VALUES (${id}::uuid, ${`Od261 ${k}`}, ${`od261-${k}`}, ${c.status}, 'IPO', '2026-12-22',
                ${`https://www.chittorgarh.com/ipo/od261-${k}-ipo/${PAGE(c.n)}/`}, ${c.size}, ${c.band?.[0] ?? null}, ${c.band?.[1] ?? null})`);
      await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_by, witnesses)
        VALUES (${id}::uuid, 'ipos', '', 'issueSize', 'CHITTORGARH', 100, 'seed',
                ${JSON.stringify([{ source: 'DOC', value: null, outcome: 'CHECK_FAILED' }, { source: 'CHITTORGARH', value: Number(c.size), outcome: 'SUPPLIED' }])}::jsonb)`);
      for (const [source, value, severity, open, at, field] of c.conflicts) {
        await q(sql`INSERT INTO data_conflicts (ipo_id, table_name, row_key, field_name, source1, value1, source2, value2, severity, resolved_at, detected_at)
          VALUES (${id}::uuid, 'ipos', '', ${field ?? 'issueSize'}, 'CHITTORGARH', ${`${c.size}.00`}, ${source}, ${value}, ${severity}, ${open ? null : sql`now()`}, ${at ?? PRE}::timestamp)`);
      }
      if (c.anchor) {
        const names = c.anchor === 'REPORT';
        await q(sql`INSERT INTO anchor_investors (ipo_id, bid_date, total_shares_offered, total_amount_raised, anchor_investors_count, investor_list)
          VALUES (${id}::uuid, '2026-12-21', 26104972, 9450000000, ${names ? 1 : 0}, ${names ? JSON.stringify([{ name: 'A Fund' }]) : null}::jsonb)`);
      }
      if (c.doc) {
        const doc = `00000000-0000-4000-9000-0000002610${String(c.n).padStart(2, '0')}`;
        await q(sql`INSERT INTO documents (id, ipo_id, type, title, url) VALUES (${doc}::uuid, ${id}::uuid, ${c.doc}, ${c.doc}, ${`https://example.invalid/od298-${k}.pdf`})`);
        await q(sql`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
          VALUES (${doc}::uuid, 'ipos', '', 'issueSize', ${c.size})`);
      }
      if (c.stored) {
        await q(sql`INSERT INTO ipo_details (ipo_id, fresh_issue, ofs_issue, data_source) VALUES (${id}::uuid, ${c.stored[0]}, ${c.stored[1]}, 'CHITTORGARH')`);
        for (const [f, col] of [['freshIssue', 'Fresh Capital (Rs.cr.)'], ['ofsIssue', 'Offer for sale (Rs.cr.)']]) {
          await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
            VALUES (${id}::uuid, 'ipo_details', '', ${f}, 'CHITTORGARH', 60, ${JSON.stringify({ method: 'CHITTORGARH_REPORT_82', field: col })}::jsonb, 'seed')`);
        }
      }
    }
    await judgedLinks((raw) => q(sql.raw(raw)), 'od261-');
    await q(sql`UPDATE ipos SET isin = NULL WHERE slug = 'od261-noid'`);
  });

  it('writes no split on a row with no second identifier, though the exchange reading agrees (OD-252)', async () => {
    const result = await runJob();
    expect(await pair('noid')).toBeNull();
    expect(result.skippedUnsafeLink).toBe(1);
  });

  it('fills the new IPOs an exchange reading verifies', async () => {
    await runJob();
    expect(await pair('supreet')).toEqual([4000000000, 0]);
    expect(await pair('sagar')).toEqual([11997900000, 22095000000]);
    expect(await pair('conceptia')).toEqual([200100000, 0]);
    expect(await pair('krishna')).toEqual([1224000000, 122400000]);
    expect(await pair('transline')).toEqual([0, 4290700000]);
  });
  it('replaces its own stale pair (Anjali Labtech OFS 300 cr -> 175 cr)', async () => {
    await runJob();
    expect(await pair('anjali')).toEqual([9250000000, 1750000000]);
  });
  it('fills past an open BSE shortfall only when NSE or the final document states the total (OD-298)', async () => {
    await runJob();
    expect(await pair('bseshort')).toEqual([9250000000, 1750000000]);
    expect(await pair('rhpshort')).toEqual([9250000000, 1750000000]);
    expect(await pair('drhpshort')).toBeNull();
  });
  it("fills past an open conflict the exchange's anchor report and public book add up to (OD-301)", async () => {
    await runJob();
    expect(await pair('anchorbook')).toEqual([21000000000, 0]);
    expect(await pair('sitebook')).toBeNull();
  });
  it('leaves blank what nothing independent confirms', async () => {
    const s = await runJob();
    for (const k of ['offcap', 'maharaja', 'stillopen', 'selfonly', 'stale', 'otherfield']) expect(await pair(k)).toBeNull();
    expect(s.withheldByIssueSize).toEqual({ SPLIT_OUTSIDE_ISSUE_SIZE_BAND: 2, ISSUE_SIZE_NOT_VERIFIED: 5, ISSUE_SIZE_CONFLICT: 1 });
  });

  // Anjali Labtech: 925 + 300 = 1,225 cr against a page issue size of 1,100 cr (1.11). It must never stay on the page.
  // NSE's statement of 1,100 cr is taken away, so the open conflict still blocks (OD-298 releases it otherwise).
  const openCritical = async () => {
    await q(sql`DELETE FROM data_conflicts WHERE ipo_id = ${ids(CASES.anjali.n)}::uuid AND source2 = 'NSE'`);
    await q(sql`UPDATE data_conflicts SET resolved_at = NULL WHERE ipo_id = ${ids(CASES.anjali.n)}::uuid AND severity = 'CRITICAL'`);
  };
  it.each(['CLOSED', 'LISTED'])('blanks its own pair that contradicts the issue size while the new one cannot be verified (%s)', async (status) => {
    await q(sql`UPDATE ipos SET status = ${status} WHERE id = ${ids(CASES.anjali.n)}::uuid`);
    await openCritical();
    const s = await runJob();
    expect(await pair('anjali')).toBeNull();
    expect(s.blankedContradictingIds).toEqual([ids(CASES.anjali.n)]);
    const left = await q(sql`SELECT field_name FROM field_sources WHERE ipo_id = ${ids(CASES.anjali.n)}::uuid AND table_name = 'ipo_details'`);
    expect(left).toEqual([]);
    await runJob(); // still open: stays blank, 300 does not come back
    expect(await pair('anjali')).toBeNull();
    // NSE states the total again while the BSE conflict is still open: OD-298 releases it and the pair is filled.
    await q(sql`INSERT INTO data_conflicts (ipo_id, table_name, row_key, field_name, source1, value1, source2, value2, severity, resolved_at, detected_at)
      VALUES (${ids(CASES.anjali.n)}::uuid, 'ipos', '', 'issueSize', 'CHITTORGARH', '11000000000.00', 'NSE', '10999998976', 'INFO', now(), ${PRE}::timestamp)`);
    await runJob();
    expect(await pair('anjali')).toEqual([9250000000, 1750000000]);
  });
  it('never blanks a locked IPO', async () => {
    await q(sql`UPDATE ipos SET scraper_locked = true WHERE id = ${ids(CASES.anjali.n)}::uuid`);
    await openCritical();
    await runJob();
    expect(await pair('anjali')).toEqual([9250000000, 3000000000]);
  });
});
