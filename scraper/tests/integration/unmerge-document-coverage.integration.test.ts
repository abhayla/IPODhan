import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { getTableColumns } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { unmergeDocumentTables, planReturnedDocumentValues } from '@ipodhan/shared/repositories/unmerge-document-values';
import { getTestDb, cleanupTestDb } from '../test-utils/db';

/**
 * Row E-unmerge-missed-tables: every table and field the document reader writes must be covered by the unmerge. A new
 * write door in the persisters, a new table, or a new column the undo cannot empty fails here.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const KEEP = '00000000-0000-4000-9906-0000000000a1';
const DOC = '00000000-0000-4000-9906-0000000000d1';
const MERGE = '00000000-0000-4000-9906-0000000000e1';
const source = (name: string) => readFileSync(fileURLToPath(new URL(`../../src/services/${name}`, import.meta.url)), 'utf8');

/** Each dependency of the two persisters that writes, and the table it writes. `null` = holds no page value. */
const WRITE_DOORS: Record<string, string | null> = {
  'brlmTrackRecord.upsert': 'brlm_track_record',
  'financialData.upsert': 'financial_data',
  'financialStatements.upsert': 'financial_statements',
  'intermediaries.replaceForIpo': 'ipo_intermediaries',
  'intermediaries.fillRegistrarContact': 'ipo_intermediaries',
  'ipoDetailsWriter.upsert': 'ipo_details',
  'ipoDetailsWriter.insertIfMissing': 'ipo_details',
  'ipoValuation.upsert': 'ipo_valuation',
  'peerCompanies.replaceForIpo': 'peer_companies',
  'promoters.replacePromoters': 'promoters',
  'promoters.replaceAcquisitionRanges': 'promoter_acquisition_ranges',
  'reservation.replaceForIpo': 'ipo_reservation',
  'riskFactors.replaceForIpo': 'ipo_risk_factors',
  'sellingShareholders.replaceForIpo': 'ipo_selling_shareholders',
  'shareholding.replaceForIpo': 'ipo_shareholding',
  'documentFilingDateWriter.setFilingDate': 'documents',
  // removes rows, writes no value
  'financialStatements.deleteYears': null,
  // records about a read, released with the document by releaseSurvivorDocumentPointers
  'adminListing.listForAdmin': null,
  'fieldExtractionFailures.recordFailure': null,
  'fieldExtractionFailures.markResolved': null,
  'fieldSources.trackFieldUpdate': null,
  'fieldSources.mergeLineage': null,
  // provenance of a child row, not the row
  'childRowConsolidator.consolidatedUpsertChildRows': null,
};
const READS = /\.(find|list|get|textReceipts|tableReceipts|listingDocuments)[A-Za-z]*$/;

/** Columns a filled row always has: the undo cannot empty them, and they are never a figure of the document. */
const NEVER_BLANKED: Record<string, readonly string[]> = {
  ipos: ['id', 'companyName', 'slug', 'segment', 'status', 'offeringType', 'scraperLocked', 'delistingStrikes', 'createdAt', 'updatedAt'],
  // dataSource: the row's bookkeeping, not a figure of the offer
  ipo_details: ['id', 'ipoId', 'dataSource', 'createdAt', 'updatedAt'],
  financial_data: ['id', 'ipoId', 'createdAt', 'updatedAt'],
};
const tableByName = new Map(
  Object.values(schema as Record<string, unknown>).flatMap((t) => {
    const name = (t as Record<symbol, unknown> | null)?.[Symbol.for('drizzle:Name')];
    return typeof name === 'string' ? [[name, t] as const] : [];
  })
);

let pool: Pool;
let db: Awaited<ReturnType<typeof getTestDb>>;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  db = await getTestDb();
  pool = (db as unknown as { $client: Pool }).$client;
});
afterAll(async () => {
  if (!pool) return;
  await pool.query(`DELETE FROM ipo_merge_log WHERE id = $1`, [MERGE]);
  await pool.query(`DELETE FROM ipos WHERE id = $1`, [KEEP]);
  await cleanupTestDb();
});

describe('every document write is covered by the unmerge', () => {
  const persisters = source('filing-persister.ts') + source('anchor-persister.ts');

  it('knows every write door of the persisters', () => {
    const calls = [...persisters.matchAll(/\bdeps\.(\w+)[?!]?\.(\w+)[?!]?\(/g)].map((m) => `${m[1]}.${m[2]}`);
    expect([...new Set(calls)].filter((c) => !READS.test(c) && !(c in WRITE_DOORS))).toEqual([]);
  });

  it('covers every table the persisters name', () => {
    const named = [...persisters.matchAll(/(?:trackField|childReceipts|receipt|replaceAllowed|filterFields)\(\s*'([a-z_]+)'/g)].map((m) => m[1]);
    const written = [...named, ...Object.values(WRITE_DOORS).filter((t): t is string => t !== null), 'ipos', 'anchor_investors'];
    // `documents`: the row itself goes back with the unmerge
    expect([...new Set(written)].filter((t) => t !== 'documents' && !unmergeDocumentTables().includes(t)).sort()).toEqual([]);
  });

  it.skipIf(!DATABASE_URL)('empties every recorded column of the one-row tables', async () => {
    await pool.query(`DELETE FROM ipos WHERE id = $1`, [KEEP]);
    await pool.query(
      `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status) VALUES ($1, 'Coverage Limited', 't-unmerge-coverage', 'IPO', 'MAINBOARD', 'LISTED')`,
      [KEEP]
    );
    await pool.query(`DELETE FROM ipo_merge_log WHERE id = $1`, [MERGE]);
    await pool.query(
      `INSERT INTO ipo_merge_log (id, keep_ipo_id, keep_slug, drop_ipo_id, drop_slug, drop_row, merged_by, merged_at)
       VALUES ($1, $2, 't-unmerge-coverage', $1, 't-unmerge-coverage-b', '{}', 'coverage.test', now() - interval '1 day')`,
      [MERGE, KEEP]
    );
    for (const name of Object.keys(NEVER_BLANKED)) {
      const columns = Object.keys(getTableColumns(tableByName.get(name) as never));
      for (const field of columns) {
        await pool.query(
          `INSERT INTO field_sources (ipo_id, table_name, field_name, source, data_lineage) VALUES ($1, $2, $3, 'DRHP', $4)`,
          [KEEP, name, field, JSON.stringify({ documentId: DOC })]
        );
      }
      const { report } = await planReturnedDocumentValues(db as never, {
        mergeId: MERGE,
        keepId: KEEP,
        returningDocumentIds: [DOC],
        carriedFields: [],
      });
      const blanked = new Set(report.blanked.filter((v) => v.tableName === name).map((v) => v.fieldName));
      expect(columns.filter((c) => !blanked.has(c) && !NEVER_BLANKED[name].includes(c)), name).toEqual([]);
      await pool.query(`DELETE FROM field_sources WHERE ipo_id = $1`, [KEEP]);
    }
  });
});
