import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { IPORepository } from '@ipodhan/shared';
import { planIdentityTwins, type TwinRow } from '../../src/services/identity-twin-plan.js';
import { applyTwinPairs } from '../../src/services/identity-twin-apply.js';

/**
 * Row E-id-unmerge-doc-values: after a merge is undone, a value the survivor read from the other IPO's document
 * is blanked and asked again. Values from any other source, and values a person set, stay. A document value whose
 * document is not recorded is listed, never guessed. All values here are made up.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const [OTHER, KEEP] = ['00000000-0000-4000-9905-0000000000a1', '00000000-0000-4000-9905-0000000000a2'];
const IDS = [OTHER, KEEP];
const OTHER_SHA = 'a'.repeat(64);
const OWN_SHA = 'b'.repeat(64);

let pool: Pool;
let db: Awaited<ReturnType<typeof getTestDb>>;
const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;
const repo = () => new IPORepository(db as never, redis);

async function cleanup() {
  await pool.query(`DELETE FROM ipo_merge_log WHERE drop_ipo_id = ANY($1::uuid[]) OR keep_ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipo_slug_redirects WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipos WHERE id = ANY($1::uuid[])`, [IDS]);
}

const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0] as T;
const docId = async (sha: string) => (await one<{ id: string }>(`SELECT id::text AS id FROM documents WHERE sha256 = $1 AND url LIKE '%#t9905%'`, [sha])).id;

async function mergeThenReadDocuments(
  { anchorReports = false }: { anchorReports?: boolean } = {}
): Promise<{ mergeId: string; other: string; own: string }> {
  await cleanup();
  await pool.query(
    `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, cin, symbol, issue_size, lot_size, price_range_min, price_range_max, face_value, registrar, created_at)
     VALUES ($1, 'Unmerge Values Limited', 't-unmerge-values-ltd', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01', '2026-09-03', '2026-09-08', 'U85110DL2017PLC999905', 'T-UNMV', NULL, 62, 227, 239, NULL, 'Kfin Technologies Limited', '2026-08-20T14:55:04Z'),
            ($2, 'Unmerge Values Ltd.', 't-unmerge-values-ltd-o', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01', '2026-09-03', '2026-09-08', 'U85110DL2017PLC999905', NULL, 1250000000, 62, 227, 239, NULL, 'Kfin Technologies Ltd.', '2026-09-01T00:30:29Z')`,
    IDS
  );
  await pool.query(
    `INSERT INTO documents (ipo_id, type, title, url, sha256, exchange, extraction_status) VALUES
       ($1, 'RHP', 'other RHP', 'https://nsearchives.nseindia.com/content/ipo/other.zip#t9905', $3, 'NSE', 'COMPLETED'),
       ($2, 'RHP', 'own RHP', 'https://www.sebi.gov.in/sebi_data/own.pdf#t9905', $4, 'SEBI', 'COMPLETED')`,
    [...IDS, OTHER_SHA, OWN_SHA]
  );
  if (anchorReports) {
    await pool.query(
      `INSERT INTO documents (ipo_id, type, title, url, sha256, exchange, extraction_status) VALUES
         ($1, 'ANCHOR_ALLOCATION_REPORT', 'other anchor', 'https://nsearchives.nseindia.com/content/ipo/other-anchor.zip#t9905', $2, 'NSE', 'COMPLETED')`,
      [OTHER, 'c'.repeat(64)]
    );
  }
  const rows = (
    await pool.query(
      `SELECT id, slug, cin, isin, status, segment, offering_type AS "offeringType", open_date::text AS "openDate", close_date::text AS "closeDate",
              issue_size AS "issueSize", lot_size AS "lotSize", price_range_max AS "priceRangeMax", registrar, created_at AS "createdAt", false AS "writeBlocked"
       FROM ipos WHERE id = ANY($1::uuid[])`,
      [IDS]
    )
  ).rows as TwinRow[];
  const plan = planIdentityTwins(rows, new Map(IDS.map((id) => [id, 0] as [string, number])));
  const out = await applyTwinPairs(plan.pairs, { repo: repo() as never, notify: () => {}, mergedBy: 'docvalues.test', allowProd: false });
  expect(out.map((o) => [o.result, o.detail])).toEqual([['MERGED', 'merged']]);
  const mergeId = (await one<{ id: string }>(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1 AND unmerged_at IS NULL`, [OTHER])).id;
  const other = await docId(OTHER_SHA);
  const own = await docId(OWN_SHA);

  // what the survivor reads AFTER the merge
  await pool.query(`UPDATE ipos SET issue_size = 749900000, face_value = 10, lot_size = 62, company_website = 'typed by a person', sector = 'document not recorded' WHERE id = $1`, [KEEP]);
  await pool.query(
    `INSERT INTO ipo_details (ipo_id, fresh_issue, ofs_issue, data_source) VALUES ($1, 500000000, 249900000, 'DRHP')`,
    [KEEP]
  );
  const prov = (table: string, field: string, source: string, lineage: object, rowKey = '') =>
    pool.query(
      `INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, data_lineage) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (ipo_id, table_name, row_key, field_name) DO UPDATE SET source = excluded.source, data_lineage = excluded.data_lineage, updated_at = now()`,
      [KEEP, table, rowKey, field, source, JSON.stringify(lineage)]
    );
  const fromOther = { method: 'FILING_EXTRACTION', docType: 'RHP', documentId: other, sourceSha: OTHER_SHA };
  const fromOwn = { method: 'FILING_EXTRACTION', docType: 'RHP', documentId: own, sourceSha: OWN_SHA };
  await prov('ipos', 'issueSize', 'DRHP', fromOther);
  await prov('ipos', 'faceValue', 'BSE', { method: 'API' });
  await prov('ipos', 'lotSize', 'DRHP', fromOwn);
  await prov('ipos', 'companyWebsite', 'ADMIN', {});
  await prov('ipos', 'sector', 'DRHP', { method: 'OLD' });
  await prov('ipo_details', 'freshIssue', 'DRHP', fromOther);
  await prov('ipo_details', 'ofsIssue', 'DRHP', fromOther);
  await pool.query(
    `INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES ($1, 'ipo_details', 'ofsIssue', true)`,
    [KEEP]
  );
  await pool.query(`INSERT INTO promoters (ipo_id, name, normalized_name) VALUES ($1, 'Other Company Promoter', 'other company promoter')`, [KEEP]);
  await prov('promoters', 'rows', 'DRHP', fromOther);
  await pool.query(`INSERT INTO ipo_valuation (ipo_id, pricing_event, price_cap) VALUES ($1, 'PRICE_BAND_AD', 999)`, [KEEP]);
  await prov('ipo_valuation', 'PRICE_BAND_AD', 'DRHP', fromOther);
  await pool.query(
    `INSERT INTO ipo_field_plan (ipo_id, table_name, field_name, manifest_version, state) VALUES ($1, 'ipos', 'issue_size', 1, 'SUPPLIED')
     ON CONFLICT DO NOTHING`,
    [KEEP]
  );
  // the survivor's own document prints promoters too: it must be read again for them
  await pool.query(`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value) VALUES ($1, 'promoters', 'own promoter', 'name', 'Own Promoter')`, [own]);
  return { mergeId, other, own };
}

const values = () =>
  one(
    `SELECT i.issue_size::text AS issue_size, i.face_value::text AS face_value, i.lot_size, i.company_website, i.sector,
            d.fresh_issue::text AS fresh_issue, d.ofs_issue::text AS ofs_issue,
            (SELECT count(*)::int FROM promoters WHERE ipo_id = i.id) AS promoters,
            (SELECT count(*)::int FROM ipo_valuation WHERE ipo_id = i.id) AS valuations
       FROM ipos i LEFT JOIN ipo_details d ON d.ipo_id = i.id WHERE i.id = $1`,
    [KEEP]
  );

const names = (l: { tableName: string; fieldName: string }[]) => l.map((v) => `${v.tableName}.${v.fieldName}`).sort();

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

describe.skipIf(!DATABASE_URL)('unmerge takes back what the survivor read from the other document', () => {
  it('blanks those values and asks again, keeps other sources and hand-set values, lists unrecorded ones', async () => {
    const { mergeId, own } = await mergeThenReadDocuments();
    const before = await values();

    const dry = await repo().unmergeDuplicate(mergeId, { apply: false });
    expect(names(dry.documentValues.blanked)).toEqual(['ipo_details.freshIssue', 'ipo_valuation.PRICE_BAND_AD', 'ipos.issueSize', 'promoters.rows']);
    expect(await values()).toEqual(before);

    const r = await repo().unmergeDuplicate(mergeId, { apply: true, unmergedBy: 'docvalues.test' });

    expect(await values()).toEqual({
      issue_size: null,
      face_value: '10',
      lot_size: 62,
      company_website: 'typed by a person',
      sector: 'document not recorded',
      fresh_issue: null,
      ofs_issue: '249900000.00',
      promoters: 0,
      valuations: 0,
    });
    expect(names(r.documentValues.blanked)).toEqual(['ipo_details.freshIssue', 'ipo_valuation.PRICE_BAND_AD', 'ipos.issueSize', 'promoters.rows']);
    expect(names(r.documentValues.setByHand)).toEqual(['ipo_details.ofsIssue']);
    expect(names(r.documentValues.sourceUnknown)).toEqual(['ipos.sector']);
    const prov = await pool.query(`SELECT table_name || '.' || field_name AS f FROM field_sources WHERE ipo_id = $1 ORDER BY 1`, [KEEP]);
    expect(prov.rows.map((x) => x.f)).toEqual(['ipo_details.ofsIssue', 'ipos.companyWebsite', 'ipos.faceValue', 'ipos.lotSize', 'ipos.sector']);
    expect((await one(`SELECT state::text AS state FROM ipo_field_plan WHERE ipo_id = $1 AND field_name = 'issue_size'`, [KEEP])).state).toBe('PENDING');
    expect(r.documentValues.rereadDocumentIds).toEqual([own]);
    expect((await one(`SELECT extraction_status::text AS s FROM documents WHERE id = $1`, [own])).s).toBe('PENDING');
  });

  it('deletes only the named statement cell when each cell has its own record', async () => {
    const { mergeId, other, own } = await mergeThenReadDocuments();
    await pool.query(
      `INSERT INTO financial_statements (ipo_id, fiscal_year, basis, unit, revenue, pat) VALUES ($1, 2025, 'RESTATED', 'LAKH', 100, 7)`,
      [KEEP]
    );
    for (const [field, documentId] of [['revenue', other], ['pat', own]]) {
      await pool.query(
        `INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, data_lineage) VALUES ($1, 'financial_statements', '2025:RESTATED', $2, 'DRHP', $3)`,
        [KEEP, field, JSON.stringify({ documentId })]
      );
    }
    await repo().unmergeDuplicate(mergeId, { apply: true, unmergedBy: 'docvalues.test' });
    expect(await one(`SELECT revenue::text AS revenue, pat::text AS pat FROM financial_statements WHERE ipo_id = $1`, [KEEP])).toEqual({ revenue: null, pat: '7.00' });
  });
});

/**
 * Row E-unmerge-missed-tables (review of PR 2160, W1): selling shareholders, the reservation split, the lead managers'
 * track record, the shareholding table and the anchor book are also read from documents. None of the other IPO's may
 * stay; the survivor's own and a person's stay.
 */
describe.skipIf(!DATABASE_URL)('unmerge takes back the row sets read from the other document', () => {
  const receipts = async (documentId: string, table: string, rowKey: string, cells: Record<string, string | number>) => {
    for (const [field, value] of Object.entries(cells)) {
      await pool.query(
        `INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value) VALUES ($1, $2, $3, $4, $5)`,
        [documentId, table, rowKey, field, String(value)]
      );
    }
  };
  const seller = (name: string, shares: number) =>
    pool.query(`INSERT INTO ipo_selling_shareholders (ipo_id, name, normalized_name, shares_offered) VALUES ($1, $2, $3, $4)`, [KEEP, name, name.toLowerCase(), shares]);
  const reservation = async (cells: Record<string, number>) => {
    for (const [category, shares] of Object.entries(cells)) {
      await pool.query(`INSERT INTO ipo_reservation (ipo_id, category, shares) VALUES ($1, $2, $3)`, [KEEP, category, shares]);
    }
  };
  // A real document's ipo_details receipts hold text cells too; no cast may reach one.
  const offered = (documentId: string, qib: number, nii: number, retail: number) =>
    receipts(documentId, 'ipo_details', '', { registrarName: 'KFin Technologies', qibSharesOffered: qib, niiSharesOffered: nii, retailSharesOffered: retail });
  const brlm = async (name: string, asOf: string, issues: number, sourceIpo = KEEP) =>
    pool.query(`INSERT INTO brlm_track_record (brlm_name, as_of_date, issues_3y, closed_below_issue_price, source_ipo_id) VALUES ($1, $2, $3, 1, $4)`, [name, asOf, issues, sourceIpo]);
  const brlmReceipts = (documentId: string, name: string, asOf: string, issues: number) =>
    receipts(documentId, 'brlm_track_record', `${name.toLowerCase()}:${asOf}`, { brlmName: name, asOfDate: asOf, issues3y: issues, closedBelowIssuePrice: 1 });
  const unmerge = (mergeId: string) => repo().unmergeDuplicate(mergeId, { apply: true, unmergedBy: 'docvalues.test' });
  const column = async (sql: string) => (await pool.query(sql, [KEEP])).rows.map((r) => r.v);

  it('removes the other IPO\'s selling shareholders and reads the own document again', async () => {
    const { mergeId, other, own } = await mergeThenReadDocuments();
    await seller('Other Fund', 500);
    await seller('Shared Name', 900);
    await receipts(other, 'ipo_selling_shareholders', 'other fund', { name: 'Other Fund', sharesOffered: 500 });
    await receipts(other, 'ipo_selling_shareholders', 'shared name', { name: 'Shared Name', sharesOffered: 900 });
    await receipts(own, 'ipo_selling_shareholders', 'shared name', { name: 'Shared Name', sharesOffered: 100 });
    const dry = await repo().unmergeDuplicate(mergeId, { apply: false });
    expect(names(dry.documentValues.blanked)).toContain('ipo_selling_shareholders.rows');
    const r = await unmerge(mergeId);
    expect(await column(`SELECT name AS v FROM ipo_selling_shareholders WHERE ipo_id = $1`)).toEqual([]);
    expect(r.documentValues.rereadDocumentIds).toContain(own);
  });

  it('keeps selling shareholders the own document prints', async () => {
    const { mergeId, own } = await mergeThenReadDocuments();
    await seller('Own Holder', 700);
    await receipts(own, 'ipo_selling_shareholders', 'own holder', { name: 'Own Holder', sharesOffered: 700 });
    await unmerge(mergeId);
    expect(await column(`SELECT name AS v FROM ipo_selling_shareholders WHERE ipo_id = $1`)).toEqual(['Own Holder']);
  });

  it('removes the other IPO\'s reservation split, keeps the own one', async () => {
    let m = await mergeThenReadDocuments();
    await reservation({ QIB: 500, NII: 150, RETAIL: 350, MARKET_MAKER: 20 });
    await offered(m.other, 500, 150, 350);
    await offered(m.own, 800, 240, 560);
    await unmerge(m.mergeId);
    expect(await column(`SELECT category AS v FROM ipo_reservation WHERE ipo_id = $1`)).toEqual([]);

    m = await mergeThenReadDocuments();
    await reservation({ QIB: 800, NII: 240, RETAIL: 560 });
    await offered(m.other, 500, 150, 350);
    await offered(m.own, 800, 240, 560);
    await unmerge(m.mergeId);
    expect(await column(`SELECT category AS v FROM ipo_reservation WHERE ipo_id = $1 ORDER BY 1`)).toEqual(['NII', 'QIB', 'RETAIL']);
  });

  it('gives the lead manager track record read from the other document back to that IPO, keeps the own rows', async () => {
    const { mergeId, other, own } = await mergeThenReadDocuments();
    await brlm('Other Capital', '2026-08-25', 12);
    await brlm('Own Advisors', '2026-08-26', 7);
    await brlmReceipts(other, 'Other Capital', '2026-08-25', 12);
    await brlmReceipts(own, 'Own Advisors', '2026-08-26', 7);
    await unmerge(mergeId);
    expect(await column(`SELECT brlm_name AS v FROM brlm_track_record WHERE source_ipo_id = $1`)).toEqual(['Own Advisors']);
    expect((await one<{ s: string }>(`SELECT source_ipo_id::text AS s FROM brlm_track_record WHERE brlm_name = 'Other Capital'`)).s).toBe(OTHER);
  });

  it('removes the shareholding table recorded against the other document', async () => {
    const { mergeId, other } = await mergeThenReadDocuments();
    await pool.query(`INSERT INTO ipo_shareholding (ipo_id, holder_class, pct_pre) VALUES ($1, 'PROMOTER', 70)`, [KEEP]);
    await pool.query(
      `INSERT INTO field_sources (ipo_id, table_name, field_name, source, data_lineage) VALUES ($1, 'ipo_shareholding', 'rows', 'DRHP', $2)`,
      [KEEP, JSON.stringify({ documentId: other })]
    );
    await unmerge(mergeId);
    expect(await column(`SELECT holder_class AS v FROM ipo_shareholding WHERE ipo_id = $1`)).toEqual([]);
  });

  it('removes the anchor book when only the returned IPO has an anchor report', async () => {
    const { mergeId } = await mergeThenReadDocuments({ anchorReports: true });
    await pool.query(
      `INSERT INTO anchor_investors (ipo_id, bid_date, total_shares_offered, total_amount_raised, anchor_investors_count) VALUES ($1, '2026-08-31', 100, 1000, 3)`,
      [KEEP]
    );
    await unmerge(mergeId);
    expect(await column(`SELECT total_shares_offered AS v FROM anchor_investors WHERE ipo_id = $1`)).toEqual([]);
  });

  it('keeps the anchor book when only the survivor has an anchor report', async () => {
    const { mergeId } = await mergeThenReadDocuments();
    await pool.query(
      `INSERT INTO documents (ipo_id, type, title, url, sha256, exchange, extraction_status) VALUES
         ($1, 'ANCHOR_ALLOCATION_REPORT', 'own anchor', 'https://www.sebi.gov.in/sebi_data/own-anchor.pdf#t9905', $2, 'SEBI', 'COMPLETED')`,
      [KEEP, 'd'.repeat(64)]
    );
    await pool.query(
      `INSERT INTO anchor_investors (ipo_id, bid_date, total_shares_offered, total_amount_raised, anchor_investors_count) VALUES ($1, '2026-08-31', 100, 1000, 3)`,
      [KEEP]
    );
    const r = await unmerge(mergeId);
    expect(await column(`SELECT total_shares_offered AS v FROM anchor_investors WHERE ipo_id = $1`)).toEqual(['100']);
    expect(names(r.documentValues.sourceUnknown)).not.toContain('anchor_investors.rows');
  });

  it('leaves a row set a person holds', async () => {
    const { mergeId, other } = await mergeThenReadDocuments();
    await seller('Typed Holder', 5);
    await receipts(other, 'ipo_selling_shareholders', 'typed holder', { name: 'Typed Holder', sharesOffered: 5 });
    await pool.query(
      `INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES ($1, 'ipo_selling_shareholders', 'name', true)`,
      [KEEP]
    );
    const r = await unmerge(mergeId);
    expect(await column(`SELECT name AS v FROM ipo_selling_shareholders WHERE ipo_id = $1`)).toEqual(['Typed Holder']);
    expect(names(r.documentValues.setByHand)).toContain('ipo_selling_shareholders.rows');
  });
});
