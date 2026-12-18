// implements: OD-171 (a newer document record re-opens a non-settled DOC-ranked plan row), E-fl-docread
// The class: a LISTED IPO outside the data job's live window whose document was re-read (PASS 2 extraction) after a
// DOC-ranked plan row's last attempt. The data job's PASS 3 never walks it and the closed-IPO job's re-pick events did
// not include a re-read, so the claim's receipt leg was never reached (prod 2026-12-18: 151 rows / 23 IPOs).
// REAL selection query on ipodhan_test. DATABASE_URL unset = "no tests", exit 0: read the COUNT.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { sql } from 'drizzle-orm';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000fd001';
const DOC = '00000000-0000-4000-8000-0000000fd0d0';
const VERSION = 'fl-docread-test-version';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };

describe.skipIf(!DATABASE_URL)('E-fl-docread: a re-read document makes a LISTED IPO due for the closed-IPO job (ipodhan_test)', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  let job: typeof import('../../src/scheduler/closed-ipo-job.js');

  async function clean() {
    await db.execute(sql`DELETE FROM closed_ipo_resourcing WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM document_field_receipts WHERE document_id = ${DOC}::uuid`);
    await db.execute(sql`DELETE FROM ipo_field_plan WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM documents WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
  }
  const iso = (agoMs: number) => new Date(Date.now() - agoMs).toISOString();
  const DAY = 86_400_000;

  /** Job last attempted 2 days ago (DONE, same version: no other event makes it due); plan row attempted 3 days ago. */
  async function seed(opts: { state?: string; rereadAgoMs: number; receiptField?: string; receiptValue?: string }) {
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, segment, listing_exchanges, status, open_date, close_date, listing_date, offering_type)
      VALUES (${IPO}::uuid, 'Fl Docread Testco', 'zzq-fl-docread-testco', 'MAINBOARD', '["NSE","BSE"]'::jsonb,
              'LISTED', '2025-01-01', '2025-01-05', '2025-01-10', 'IPO'::offering_type)`);
    await db.execute(sql`
      INSERT INTO closed_ipo_resourcing (ipo_id, first_attempt_at, last_attempt_at, attempts, outcome, fields_written, fields_left_empty, resourced_at_version, status_at_attempt)
      VALUES (${IPO}::uuid, ${iso(5 * DAY)}::timestamptz, ${iso(2 * DAY)}::timestamptz, 1, 'DONE'::closed_ipo_resourcing_outcome, 1, 0, ${VERSION}, 'LISTED')`);
    await db.execute(sql`
      INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, state, manifest_version, last_attempt_at)
      VALUES (${IPO}::uuid, 'ipo_details', '', 'company_pincode', 'DOC', ${opts.state ?? 'CHECK_FAILED'}::field_plan_state, 2, ${iso(3 * DAY)}::timestamp)`);
    await db.execute(sql`
      INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sha256, extracted_at)
      VALUES (${DOC}::uuid, ${IPO}::uuid, 'RHP', 'Fl docread RHP', 'https://example.invalid/rhp.pdf', 'COMPLETED', ${'f'.repeat(64)}, ${iso(opts.rereadAgoMs)}::timestamp)`);
    await db.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value, source_text)
      VALUES (${DOC}::uuid, 'ipo_details', '', ${opts.receiptField ?? 'companyPincode'}, ${opts.receiptValue ?? '411057'}, 'TEXT')`);
  }
  const picked = async () => (await job.selectClosedIpoCandidates(db as never, VERSION, 100000, false)).some((c) => c.id === IPO);

  beforeAll(async () => {
    db = await getTestDb();
    job = await import('../../src/scheduler/closed-ipo-job.js');
  }, 60000);
  afterAll(async () => { if (db) await clean(); await cleanupTestDb(); }, 60000);
  beforeEach(async () => { await clean(); });

  it('selects the IPO (walk, not answers-only) when a document was re-read after the job AND the plan row last attempted, with a value record for the field', async () => {
    await seed({ rereadAgoMs: DAY });
    const rows = await job.selectClosedIpoCandidates(db as never, VERSION, 100000, false);
    const mine = rows.find((c) => c.id === IPO);
    expect(mine).toBeDefined();
    expect(mine!.answersOnly).toBe(false);
  });

  it('does not select it when the re-read is older than the job\'s last attempt (the job already asked after it)', async () => {
    await seed({ rereadAgoMs: 2.5 * DAY });
    expect(await picked()).toBe(false);
  });

  it('does not select it when the re-read record is for a different field', async () => {
    await seed({ rereadAgoMs: DAY, receiptField: 'companyCity' });
    expect(await picked()).toBe(false);
  });

  it('does not select it when the record value is empty', async () => {
    await seed({ rereadAgoMs: DAY, receiptValue: '' });
    expect(await picked()).toBe(false);
  });

  it('does not select it when the plan row is SUPPLIED (OD-56/OD-65: a settled field is never re-opened by a record)', async () => {
    await seed({ rereadAgoMs: DAY, state: 'SUPPLIED' });
    expect(await picked()).toBe(false);
  });

  it('the walk deps the closed-IPO job spreads carry the receipt doc types and the fetcher-change marker (fail-closed otherwise)', async () => {
    const { buildFieldPlanWalkReopenDeps } = await import('../../src/services/field-plan-walk-deps.js');
    const deps = buildFieldPlanWalkReopenDeps(noRedis as never);
    expect(Object.keys(deps.receiptDocTypes ?? {}).length).toBeGreaterThan(50);
    expect(deps.receiptDocTypes?.['ipo_details.company_pincode']).toContain('RHP');
    expect(deps.fetcherChange?.since).toBeInstanceOf(Date);
  });
});
