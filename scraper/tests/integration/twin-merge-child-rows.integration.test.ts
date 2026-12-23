import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { IPORepository } from '@ipodhan/shared';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { planIdentityTwins, type TwinRow } from '../../src/services/identity-twin-plan.js';
import { applyTwinPairs } from '../../src/services/identity-twin-apply.js';

/**
 * A proven twin (same CIN, same bid dates) merges with its child rows: they move to the survivor, exact duplicates
 * go, and unmerge puts every one back (row E-A36i). The pair is rays-of-belief-ltd (NSE, older) and
 * rays-of-belief-ltd-o: names, CIN, dates, sizes, documents, financials and listing values read from example.com on
 * 23 Dec 2026, with the wrong 74.99 cr already blanked (E-rays-issue-size). The subscription and ipo_details rows are
 * MADE UP: production serves neither publicly.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const [NSE, AGG] = ['00000000-0000-4000-9904-0000000000a1', '00000000-0000-4000-9904-0000000000a2'];
const IDS = [NSE, AGG];
const CHILD = ['subscriptions', 'documents', 'financial_data', 'listing_performance', 'ipo_details'];
const RHP_SHA = '6f9a10442c3bdf6d489802d0c17f94dfdcd3945969f1a7b3cf3404a26c155de2';

let pool: Pool;
let db: Awaited<ReturnType<typeof getTestDb>>;
const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;
const repo = () => new IPORepository(db as never, redis);

async function cleanup() {
  await pool.query(`DELETE FROM ipo_merge_log WHERE drop_ipo_id = ANY($1::uuid[]) OR keep_ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipo_slug_redirects WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM field_sources WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipos WHERE id = ANY($1::uuid[])`, [IDS]);
}

const sub = (ipoId: string, at: string, total: string, qib: string | null) =>
  pool.query(`INSERT INTO subscriptions (ipo_id, timestamp, total_subscription, qib_subscription) VALUES ($1, $2, $3, $4)`, [ipoId, at, total, qib]);

async function seed(overrides: { nseClose?: string } = {}) {
  await cleanup();
  await pool.query(
    `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, cin, symbol, issue_size, lot_size, price_range_min, price_range_max, registrar, created_at)
     VALUES ($1, 'Rays of Belief Limited- For Profit Social Enterprise', 't-rays-ltd', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01', $3, '2026-09-08', 'U85110DL2017PLC322623', 'T-MOMSB', NULL, 62, 227, 239, 'Kfin Technologies Limited', '2026-08-20T14:55:04Z'),
            ($2, 'Rays of Belief Ltd.', 't-rays-ltd-o', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01', '2026-09-03', '2026-09-08', 'U85110DL2017PLC322623', NULL, 1250000000, 62, 227, 239, 'Kfin Technologies Ltd.', '2026-09-01T00:30:29Z')`,
    [NSE, AGG, overrides.nseClose ?? '2026-09-03']
  );
  await pool.query(
    `INSERT INTO documents (ipo_id, type, title, url, sha256, exchange) VALUES
       ($1, 'RHP', 'MOMSBELIEF — Red Herring Prospectus', 'https://nsearchives.nseindia.com/content/ipo/RHP_MOMSBELIEF.zip#t', $3, 'NSE'),
       ($2, 'RHP', 'Rays of Belief Limited - RHP', 'https://www.sebi.gov.in/sebi_data/attachdocs/aug-2026/1787198534534.pdf#t', $3, 'SEBI')`,
    [NSE, AGG, RHP_SHA]
  );
  await pool.query(`INSERT INTO financial_data (ipo_id, net_worth, total_income_fy2023, total_income_fy2024) VALUES ($1, 12102.08, NULL, 30.76), ($2, 12102.08, 22.27, 30.76)`, IDS);
  await pool.query(
    `INSERT INTO listing_performance (ipo_id, symbol, company_name, listing_date, listing_price, issue_price, current_price) VALUES
       ($1, 'MOMSBELIEF', 'Rays of Belief Limited- For Profit Social Enterprise', '2026-09-08', 228.25, 239, 291.10),
       ($2, 'MOMSBELIEF', 'Rays of Belief Ltd.', '2026-09-08', 228.25, 239, 290.75)`,
    IDS
  );
  // made up
  await pool.query(`INSERT INTO ipo_details (ipo_id, fresh_issue, data_source) VALUES ($1, 1250000000, 'DRHP')`, [NSE]);
  await sub(NSE, '2026-09-01T11:30:00', '0.40', null); // only here
  await sub(NSE, '2026-09-02T11:30:00', '1.10', '0.50'); // exact duplicate of the survivor's
  await sub(NSE, '2026-09-03T11:30:00', '3.00', '2.00'); // same time, fills the survivor's blank QIB
  await sub(AGG, '2026-09-02T11:30:00', '1.10', '0.50');
  await sub(AGG, '2026-09-03T11:30:00', '3.00', null);
}

const snapshot = async () => {
  const out: Record<string, unknown[]> = {};
  for (const t of CHILD) {
    out[t] = (await pool.query(`SELECT to_jsonb(t.*) AS r FROM ${t} t WHERE ipo_id = ANY($1::uuid[]) ORDER BY ipo_id, id`, [IDS])).rows.map((x) => x.r);
  }
  return out;
};
const count = async (t: string, id: string) => (await pool.query(`SELECT count(*)::int n FROM ${t} WHERE ipo_id = $1`, [id])).rows[0].n as number;

async function sweep() {
  const rows = (
    await pool.query(
      `SELECT id, slug, cin, isin, status, segment, offering_type AS "offeringType", open_date::text AS "openDate", close_date::text AS "closeDate",
              issue_size AS "issueSize", lot_size AS "lotSize", price_range_max AS "priceRangeMax", registrar, created_at AS "createdAt", false AS "writeBlocked"
       FROM ipos WHERE id = ANY($1::uuid[])`,
      [IDS]
    )
  ).rows as TwinRow[];
  const subs = new Map<string, number>(await Promise.all(IDS.map(async (id) => [id, await count('subscriptions', id)] as [string, number])));
  const plan = planIdentityTwins(rows, subs);
  const out = await applyTwinPairs(plan.pairs, { repo: repo() as never, notify: () => {}, mergedBy: 'child.test', allowProd: false });
  return { plan, out };
}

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

describe.skipIf(!DATABASE_URL)('a proven twin merges with its child rows (E-A36i)', () => {
  it('moves them to the survivor on the older link, drops duplicates, and unmerge restores every row', async () => {
    await seed();
    const before = await snapshot();
    const { out } = await sweep();
    expect(out.map((o) => [o.result, o.detail])).toEqual([['MERGED', 'merged']]);
    expect((await pool.query(`SELECT slug FROM ipos WHERE id = $1`, [AGG])).rows[0].slug).toBe('t-rays-ltd');
    expect(await count('documents', AGG)).toBe(2);
    expect(await count('ipo_details', AGG)).toBe(1);
    expect(await count('financial_data', AGG)).toBe(1);
    expect(await count('listing_performance', AGG)).toBe(1);
    const subs = await pool.query(`SELECT total_subscription AS t, qib_subscription AS q FROM subscriptions WHERE ipo_id = $1 ORDER BY timestamp`, [AGG]);
    expect(subs.rows).toEqual([{ t: '0.40', q: null }, { t: '1.10', q: '0.50' }, { t: '3.00', q: '2.00' }]);

    const id = (await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1 AND unmerged_at IS NULL`, [NSE])).rows[0].id;
    await repo().unmergeDuplicate(id, { apply: true, unmergedBy: 'child.test' });
    expect(await snapshot()).toEqual(before);
  });

  const mergeId = async () =>
    (await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1 AND unmerged_at IS NULL`, [NSE])).rows[0].id as string;
  const unmerge = async (opts: { partial?: boolean; forceFields?: string[] } = {}) =>
    repo().unmergeDuplicate(await mergeId(), { apply: true, unmergedBy: 'child.test', ...opts });
  const pages = async () =>
    (await pool.query(`SELECT to_jsonb(p.*) AS r FROM document_pages p JOIN documents d ON d.id = p.document_id WHERE d.ipo_id = ANY($1::uuid[]) ORDER BY p.id`, [IDS])).rows.map((x) => x.r);
  const listing = async (id: string) =>
    (await pool.query(`SELECT id, listing_price, current_price, current_price_nse FROM listing_performance WHERE ipo_id = $1`, [id])).rows[0];
  const refreshPrice = () =>
    new ListingPerformanceRepository(db as never, redis).writeCurrentQuotes({ ipoId: AGG, now: new Date(), nse: { price: 300, asOf: new Date() } });

  it('a price refresh on a filled listing row does not block the unmerge, and the newer price stays (W5)', async () => {
    await seed();
    await pool.query(`UPDATE listing_performance SET listing_price = NULL WHERE ipo_id = $1`, [AGG]);
    const before = await snapshot();
    await sweep();
    expect((await listing(AGG)).listing_price).toBe('228.25');
    await refreshPrice();

    const r = await unmerge();
    expect(r.applied).toBe(true);
    expect(await listing(AGG)).toMatchObject({ listing_price: null, current_price_nse: '300.00', current_price: '300.00' });
    expect(r.keptNewer.find((k) => k.table === 'listing_performance')?.columns).toContain('current_price_nse');
    expect((await snapshot()).listing_performance.filter((x) => (x as { ipo_id: string }).ipo_id === NSE)).toEqual(
      before.listing_performance.filter((x) => (x as { ipo_id: string }).ipo_id === NSE)
    );
  });

  it('a filled column that was itself changed still refuses, and forcing it keeps the other newer values', async () => {
    await seed();
    await pool.query(`UPDATE listing_performance SET listing_price = NULL WHERE ipo_id = $1`, [AGG]);
    await sweep();
    await refreshPrice();
    await pool.query(`UPDATE listing_performance SET listing_price = 230 WHERE ipo_id = $1`, [AGG]);
    const key = `relaunch:listing_performance:${(await listing(AGG)).id}`;
    await expect(unmerge()).rejects.toThrow(key);
    await unmerge({ forceFields: [key] });
    expect(await listing(AGG)).toMatchObject({ listing_price: null, current_price_nse: '300.00' });
  });

  it('restores moved and duplicate rows deleted after the merge, with their dependants (W6)', async () => {
    await seed();
    await pool.query(`INSERT INTO document_pages (document_id, page_number, text) SELECT id, 1, type::text FROM documents WHERE ipo_id = $1`, [NSE]);
    const before = await snapshot();
    const pagesBefore = await pages();
    await sweep();
    // the moved exchange RHP (its page goes by cascade) and the one subscription only the dropped row had
    await pool.query(`DELETE FROM documents WHERE ipo_id = $1 AND exchange = 'NSE'`, [AGG]);
    await pool.query(`DELETE FROM subscriptions WHERE ipo_id = $1 AND total_subscription = 0.40`, [AGG]);

    const r = await unmerge();
    expect(await snapshot()).toEqual(before);
    expect(await pages()).toEqual(pagesBefore);
    expect(r.restoredDeleted).toEqual(expect.arrayContaining([{ table: 'documents', count: 1 }, { table: 'subscriptions', count: 1 }]));
  });

  it('a moved document re-read under the same link goes back to the dropped row, and the unmerge still runs', async () => {
    await seed();
    await pool.query(
      `INSERT INTO document_fetch_state (ipo_id, doc_type, state, document_id) SELECT ipo_id, 'RHP', 'FOUND', id FROM documents WHERE ipo_id = $1`,
      [NSE]
    );
    await sweep();
    const url = (await pool.query(`SELECT url FROM documents WHERE ipo_id = $1 AND exchange = 'NSE'`, [AGG])).rows[0].url as string;
    // a later re-read deleted the moved exchange RHP and fetched the same link again: a new row, on the survivor
    await pool.query(`DELETE FROM documents WHERE ipo_id = $1 AND exchange = 'NSE'`, [AGG]);
    const fresh = (
      await pool.query(`INSERT INTO documents (ipo_id, type, title, url, sha256, exchange) VALUES ($1, 'RHP', 'fetched again', $2, $3, 'NSE') RETURNING id`, [AGG, url, RHP_SHA])
    ).rows[0].id as string;
    await pool.query(`INSERT INTO document_pages (document_id, page_number, text) VALUES ($1, 1, 'fetched again')`, [fresh]);

    const r = await unmerge();
    const docs = await pool.query(`SELECT id, ipo_id, title FROM documents WHERE ipo_id = ANY($1::uuid[]) ORDER BY exchange`, [IDS]);
    expect(docs.rows.filter((d) => d.ipo_id === NSE)).toEqual([{ id: fresh, ipo_id: NSE, title: 'fetched again' }]);
    expect(docs.rows.filter((d) => d.ipo_id === AGG).map((d) => d.title)).toEqual(['Rays of Belief Limited - RHP']);
    expect((await pages()).map((p) => (p as { document_id: string }).document_id)).toEqual([fresh]);
    expect(r.refetched).toEqual([{ table: 'documents', id: fresh }]);
    expect((await pool.query(`SELECT document_id FROM document_fetch_state WHERE ipo_id = $1`, [NSE])).rows).toEqual([{ document_id: fresh }]);
  });

  const PLAN = `INSERT INTO ipo_field_plan (ipo_id, table_name, field_name, state, chosen_source, chosen_document_id, superseded_by, reopened_under_policy, manifest_version)
    VALUES ($1, 'ipo_details', $3, 'SUPPLIED', 'DRHP', $2, $2, 'override:t', 1)`;
  /** What the survivor wrote since the merge about the exchange RHP it was holding. */
  const survivorReads = async (documentId: string) => {
    await pool.query(
      `INSERT INTO document_fetch_state (ipo_id, doc_type, state, document_id, attempts, extracted_at) VALUES ($1, 'RHP', 'EXTRACTED', $2, 2, now())
       ON CONFLICT (ipo_id, doc_type) DO UPDATE SET state = 'EXTRACTED', document_id = $2, attempts = 2, extracted_at = now()`,
      [AGG, documentId]
    );
    await pool.query(PLAN, [AGG, documentId, 'fresh_issue']);
    await pool.query(
      `INSERT INTO field_extraction_failures (ipo_id, table_name, field_name, document_id, rule_id, rank_attempted, cause) VALUES ($1, 'ipo_details', 'ofs_issue', $2, 't', 'DRHP', 't')`,
      [AGG, documentId]
    );
    await pool.query(
      `INSERT INTO data_conflicts (ipo_id, table_name, field_name, source1, source2, document_id, resolved_at, suggestion_key) VALUES
         ($1, 'ipos', 'lot_size', 'BSE', 'DRHP', $2, NULL, 't-9904-open'), ($1, 'ipos', 'face_value', 'BSE', 'DRHP', $2, now(), 't-9904-decided')`,
      [AGG, documentId]
    );
  };
  const pointers = async () => ({
    state: (await pool.query(`SELECT state, document_id, attempts, extracted_at FROM document_fetch_state WHERE ipo_id = $1`, [AGG])).rows,
    plan: (await pool.query(`SELECT state, chosen_source, chosen_document_id, superseded_by, reopened_under_policy AS policy, next_due_at IS NOT NULL AS due FROM ipo_field_plan WHERE ipo_id = $1`, [AGG])).rows,
    failures: (await pool.query(`SELECT document_id FROM field_extraction_failures WHERE ipo_id = $1`, [AGG])).rows,
    conflicts: (await pool.query(`SELECT field_name, document_id, suggestion_key FROM data_conflicts WHERE ipo_id = $1`, [AGG])).rows,
  });
  const released = {
    state: [{ state: 'WANTED', document_id: null, attempts: 0, extracted_at: null }],
    plan: [{ state: 'PENDING', chosen_source: null, chosen_document_id: null, superseded_by: null, policy: null, due: true }],
    failures: [],
    conflicts: [{ field_name: 'face_value', document_id: null, suggestion_key: null }],
  };
  const exchangeDoc = async () =>
    (await pool.query(`SELECT id, url FROM documents WHERE ipo_id = $1 AND exchange = 'NSE'`, [AGG])).rows[0] as { id: string; url: string };

  it('the survivor stops pointing at a moved document once it goes back (E-id-unmerge-refetch-state)', async () => {
    await seed();
    await sweep();
    await survivorReads((await exchangeDoc()).id);
    await unmerge();
    expect(await pointers()).toEqual(released);
  });

  it('nor at one it fetched again, and its pointer to its own document stays', async () => {
    await seed();
    await sweep();
    const { id, url } = await exchangeDoc();
    await pool.query(`DELETE FROM documents WHERE id = $1`, [id]);
    const fresh = (
      await pool.query(`INSERT INTO documents (ipo_id, type, title, url, sha256, exchange) VALUES ($1, 'RHP', 'fetched again', $2, $3, 'NSE') RETURNING id`, [AGG, url, RHP_SHA])
    ).rows[0].id as string;
    await survivorReads(fresh);
    const own = (await pool.query(`SELECT id FROM documents WHERE ipo_id = $1 AND exchange = 'SEBI'`, [AGG])).rows[0].id as string;
    await pool.query(PLAN, [AGG, own, 'company_description']);
    await unmerge();
    const after = await pointers();
    const mine = after.plan.filter((p) => p.chosen_document_id === own);
    expect(mine).toEqual([{ state: 'SUPPLIED', chosen_source: 'DRHP', chosen_document_id: own, superseded_by: own, policy: 'override:t', due: false }]);
    expect({ ...after, plan: after.plan.filter((p) => p.chosen_document_id !== own) }).toEqual(released);
  });

  it('a link held by a row the survivor had before the merge still refuses the unmerge', async () => {
    await seed();
    await sweep();
    const url = (await pool.query(`SELECT url FROM documents WHERE ipo_id = $1 AND exchange = 'NSE'`, [AGG])).rows[0].url as string;
    await pool.query(`DELETE FROM documents WHERE ipo_id = $1 AND exchange = 'NSE'`, [AGG]);
    await pool.query(`UPDATE documents SET url = $2 WHERE ipo_id = $1 AND exchange = 'SEBI'`, [AGG, url]);
    await expect(unmerge()).rejects.toThrow(/unique_url/);
  });

  it('reports a merge recorded without the moved rows as not fully restorable', async () => {
    await seed();
    await sweep();
    const id = await mergeId();
    await pool.query(`UPDATE ipo_merge_log SET restore_data = restore_data - 'movedRows' WHERE id = $1`, [id]);
    await pool.query(`DELETE FROM subscriptions WHERE ipo_id = $1 AND total_subscription = 0.40`, [AGG]);

    const listed = (await repo().listUnrestorableMerges()).find((m) => m.mergeId === id);
    expect(listed?.lost).toEqual([{ table: 'subscriptions', count: 1 }]);
    await expect(unmerge()).rejects.toThrow(/subscriptions: 1 moved row/);
    const r = await unmerge({ partial: true });
    expect(r.partial).toBe(true);
    expect(await count('subscriptions', NSE)).toBe(2);
  });

  it('holds when the two sets disagree for one time and category, and writes nothing', async () => {
    await seed();
    await sub(NSE, '2026-09-03T17:00:00', '9.00', null);
    await sub(AGG, '2026-09-03T17:00:00', '7.00', null);
    const before = await snapshot();
    const { out } = await sweep();
    expect(out[0].result).toBe('REFUSED');
    expect(out[0].detail).toContain('subscriptions');
    expect(out[0].detail).toContain('total_subscription');
    expect(await snapshot()).toEqual(before);
    expect(await count('subscriptions', NSE)).toBe(4);
  });

  it('still holds when the bid dates differ (two issues)', async () => {
    await seed({ nseClose: '2026-09-04' });
    const { out } = await sweep();
    expect(out[0].result).toBe('SKIPPED_VERDICT');
    expect(out[0].detail).toContain('HOLD');
    expect(await count('subscriptions', NSE)).toBe(3);
  });
  const anchor = (ipoId: string, total: string) =>
    pool.query(`INSERT INTO anchor_investors (ipo_id, bid_date, total_shares_offered, total_amount_raised, anchor_investors_count, investor_list, lock_in_50_percent_date, lock_in_remaining_date) VALUES ($1, '2026-08-31', 100, $2, 1, '[]', '2026-10-01', '2026-12-01')`, [ipoId, total]);
  const waca = (ipoId: string, value: string) =>
    pool.query(`INSERT INTO promoter_acquisition_ranges (ipo_id, period, waca) VALUES ($1, '1Y', $2)`, [ipoId, value]);

  it.each([
    ['anchor_investors', async () => { await anchor(NSE, '1000'); await anchor(AGG, '2000'); }],
    ['promoter_acquisition_ranges', async () => { await waca(NSE, '10'); await waca(AGG, '99'); }],
  ])('refuses when the two %s rows disagree, and writes nothing', async (table, arrange) => {
    await seed();
    await arrange();
    const { out } = await sweep();
    expect(out[0].result).toBe('REFUSED');
    expect(out[0].detail).toContain(table);
    expect(await count(table, NSE)).toBe(1);
    expect(await count(table, AGG)).toBe(1);
  });

  it('two dropped rows filling one survivor row still unmerge', async () => {
    await seed();
    await sub(NSE, '2026-09-03T17:00:00', '5.00', '4.00');
    await pool.query(`INSERT INTO subscriptions (ipo_id, timestamp, total_subscription, nii_subscription) VALUES ($1, '2026-09-03T17:00:00', '5.00', '6.00')`, [NSE]);
    await sub(AGG, '2026-09-03T17:00:00', '5.00', null);
    const before = await snapshot();
    const { out } = await sweep();
    expect(out[0].result).toBe('MERGED');
    const id = (await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1 AND unmerged_at IS NULL`, [NSE])).rows[0].id;
    await repo().unmergeDuplicate(id, { apply: true, unmergedBy: 'child.test' });
    expect(await snapshot()).toEqual(before);
  });
});
