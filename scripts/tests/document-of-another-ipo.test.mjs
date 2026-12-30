// Nightly check `d_document_of_another_ipo` (OD-177). Builtins only: the pure parts and the shape
// of the SQL. The SQL legs themselves were run on Postgres (ipodhan_test, seeded pair, rolled back):
// see the manifest note for what was seeded and what each leg returned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CIN_LEG_SQL, SHA_LEG_SQL, TWIN_OPEN_WINDOW_DAYS, describeForeignDocument, mergeForeignDocumentFindings,
} from '../lib/document-of-another-ipo.mjs';

const kanohar = {
  leg: 'cin', documentId: '5c2352ec-ced7-4925-b8a1-a208d03dcb5e', docType: 'PRICE_BAND_AD', sha8: 'acd5ae37',
  slug: 'kanohar-electricals-ltd', companyName: 'Kanohar Electricals Ltd', ownerSlug: 'glass-wall-systems-india-ltd',
  printedCin: 'U74999MH2010PLC207187',
};

test('(d_document_of_another_ipo) a finding names the IPO, the document and the owner, never a bare count', () => {
  const line = describeForeignDocument(kanohar);
  for (const part of ['kanohar-electricals-ltd', 'PRICE_BAND_AD', '5c2352ec', 'acd5ae37', 'U74999MH2010PLC207187', 'glass-wall-systems-india-ltd']) {
    assert.ok(line.includes(part), `${part} missing from: ${line}`);
  }
  assert.match(describeForeignDocument({ ...kanohar, leg: 'sha256', printedCin: null }), /same bytes as a document of glass-wall-systems-india-ltd .*repair-foreign-documents/);
});

test('(d_document_of_another_ipo) a document named by the cin leg is not listed again by the sha256 leg', () => {
  const sha = [
    { ...kanohar, leg: 'sha256', printedCin: null },
    { ...kanohar, leg: 'sha256', printedCin: null, documentId: 'glass-own-doc', slug: 'glass-wall-systems-india-ltd', ownerSlug: 'kanohar-electricals-ltd' },
  ];
  const merged = mergeForeignDocumentFindings([kanohar], sha);
  assert.deepEqual(merged.map((r) => [r.leg, r.documentId]), [['cin', kanohar.documentId], ['sha256', 'glass-own-doc']]);
  // the owner company has two rows: the cin leg returns the document twice, it is listed once
  assert.equal(mergeForeignDocumentFindings([kanohar, { ...kanohar, ownerSlug: 'glass-wall-2' }], []).length, 1);
});

test('(d_document_of_another_ipo) both legs apply the guard conditions: active document, different company, CINs differ, open dates within the window', () => {
  assert.equal(TWIN_OPEN_WINDOW_DAYS, 30);
  for (const sql of [CIN_LEG_SQL, SHA_LEG_SQL]) {
    assert.match(sql, /is_active IS NOT FALSE/);
    assert.match(sql, /\(private\)\?\(limited\|ltd\)\$/); // the guard's company key, not a bare name compare
    assert.match(sql, /open_date::date - o\.open_date::date\) <= 30/);
  }
  assert.match(CIN_LEG_SQL, /\^\[A-Z0-9\]\{21\}\$/);
  assert.match(CIN_LEG_SQL, /IS DISTINCT FROM/);
  // two spellings of one company's CIN are one company: both legs compare state, year and registration number
  for (const sql of [CIN_LEG_SQL, SHA_LEG_SQL]) assert.match(sql, /substr\(upper\(regexp_replace\(i\.cin[^)]*\)\), 7, 6\)/);
  assert.match(SHA_LEG_SQL, /e3b0c44298fc1c149afbf4c8996fb924/);
});
