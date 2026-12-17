/**
 * E3 (spec Appendix A rows 61-66, OD-96, OD-154, OD-30): the issuer's registered office and contact reach
 * `ipo_details` (six columns, one write each) and nothing blanks another document's value.
 *
 * Values are the NSE DRHP cover as the reader returns them (scraper/scripts/test_issuer_address.py asserts the
 * same values from the printed text). Each case runs with ENABLE_CHILD_TABLE_CONSOLIDATION off and on.
 *
 * Proved: (1) an RHP-family document writes the six columns with a receipt each; (2) a MISSED answer writes
 * nothing and files no receipt; (3) an over-long value is refused alone; (4) a PRICE_BAND_AD writes none of the
 * columns (OD-96) and an earlier RHP address stays; (5) the OD-154 order inside the family, PROSPECTUS > RHP >
 * DRHP, with the stored side read from field_sources; (6) the same document read again writes (B8); two
 * different documents of one type are ordered by filing date (OD-30) and kept when no date orders them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';

const IPO_ID = 'b3b0f3c6-0f2e-4b9a-9f0c-1d2e3f4a5b6d';
const COLUMNS = ['companyAddress', 'companyCity', 'companyState', 'companyPincode', 'companyPhone', 'companyEmail'] as const;

type Field = FilingExtraction['fields'][string];
function value(v: unknown, page = 1): Field {
  return { value: v, page, check: { name: 'c', passed: true }, state: 'VALUE' } as unknown as Field;
}
function missed(reason: string): Field {
  return { value: null, page: null, check: { name: 'not_extractable', passed: true, detail: reason }, state: 'MISSED' } as unknown as Field;
}

const NSE = {
  company_address: value('Exchange Plaza, C-1, Block G, Bandra Kurla Complex, Bandra (East) Mumbai 400 051, Maharashtra, India'),
  company_city: value('Mumbai'),
  company_state: value('Maharashtra'),
  company_pincode: value('400051'),
  company_phone: value('+91 22 2659 8100'),
  company_email: value('nse_ipo@nse.co.in'),
};

function extraction(docType: string, fields: Record<string, Field>): FilingExtraction {
  return { doc_type: docType, source_doc: 'nse.pdf', pages: 500, extraction_status: 'OK', unit: 'lakhs', fiscal_years: [], fields } as FilingExtraction;
}

const storedSource: Record<string, string> = {};
interface Stored {
  [column: string]: { docType?: string; documentId?: string | null; sourceSha?: string | null } | undefined;
}

function makeDeps(stored: Stored = {}, dates: Record<string, string | null> | null = null, heldColumns: string[] = []) {
  const detailsUpsert = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'NSE Ltd', slug: 'nse-ltd', segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING' })) },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: {
      findByField: vi.fn(async (_ipo: string, table: string, column: string) =>
        table === 'ipo_details' && stored[column] ? { source: storedSource[column] ?? 'DRHP', dataLineage: stored[column] } : null
      ),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert: detailsUpsert, insertIfMissing: vi.fn(async () => false) },
    // The consolidator passes the offered columns through (the order guard runs before it).
    childRowConsolidator: {
      consolidatedUpsertChildRows: vi.fn(async (_i: string, _t: string, rows: Array<{ rowKey: string; data: Record<string, unknown> }>) => ({
        rowsProcessed: 1,
        rowsUpdated: 1,
        rowsSkipped: 0,
        conflictsDetected: 0,
        rows: rows.map((r) => ({ rowKey: r.rowKey, consolidatedData: r.data, fieldsProcessed: 1, fieldsUpdated: 1, conflictsDetected: 0, skipped: false })),
      })),
    },
    ...(heldColumns.length
      ? {
          protectionFilter: vi.fn(async (_i: string, _t: string, data: Record<string, unknown>) => ({
            filtered: Object.fromEntries(Object.entries(data).filter(([c]) => !heldColumns.includes(c))),
          })),
        }
      : {}),
    ...(dates ? { documentFilingDates: vi.fn(async (ids: readonly string[]) => Object.fromEntries(ids.map((i) => [i, dates[i] ?? null]))) } : {}),
  } as unknown as FilingPersisterDeps;
  return { deps, detailsUpsert };
}

const written = (h: ReturnType<typeof makeDeps>): Record<string, unknown> => (h.detailsUpsert.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
const receipt = (s: Awaited<ReturnType<typeof persistFilingExtraction>>, col: string) =>
  s.receipt_fields?.find((r) => r.tableName === 'ipo_details' && r.fieldName === col);

for (const flag of [false, true]) {
  describe(`filing-persister: issuer address and contact (ENABLE_CHILD_TABLE_CONSOLIDATION=${flag})`, () => {
    const original = FEATURE_FLAGS.ENABLE_CHILD_TABLE_CONSOLIDATION;
    beforeEach(() => {
      upsertIPOMock.mockClear();
      (FEATURE_FLAGS as any).ENABLE_CHILD_TABLE_CONSOLIDATION = flag;
    });
    afterEach(() => {
      (FEATURE_FLAGS as any).ENABLE_CHILD_TABLE_CONSOLIDATION = original;
    });

    const run = (docType: string, fields: Record<string, Field>, h: ReturnType<typeof makeDeps>, opts: Record<string, unknown> = {}) =>
      persistFilingExtraction(IPO_ID, extraction(docType, fields), { docType, apply: true, documentId: 'doc-new', sourceSha: 'sha-new', ...opts } as never, h.deps);

    it('an RHP-family document writes the six columns with a receipt each', async () => {
      for (const docType of ['RHP', 'DRHP', 'PROSPECTUS']) {
        const h = makeDeps();
        const summary = await run(docType, NSE, h);
        const w = written(h);
        expect(w.companyAddress).toContain('Exchange Plaza');
        expect(w.companyCity).toBe('Mumbai');
        expect(w.companyState).toBe('Maharashtra');
        expect(w.companyPincode).toBe('400051');
        expect(w.companyPhone).toBe('+91 22 2659 8100');
        expect(w.companyEmail).toBe('nse_ipo@nse.co.in');
        for (const c of COLUMNS) expect(receipt(summary, c), `${docType} ${c}`).toBeDefined();
      }
    });

    it('a MISSED city writes nothing for it and files no receipt; the other five are written', async () => {
      const h = makeDeps();
      const summary = await run('RHP', { ...NSE, company_city: missed('company_address_city_unreadable') }, h);
      expect(written(h)).not.toHaveProperty('companyCity');
      expect(written(h).companyPincode).toBe('400051');
      expect(receipt(summary, 'companyCity')).toBeUndefined();
    });

    it('an over-long city is refused alone, with a named reason; the other five are written', async () => {
      const h = makeDeps();
      const summary = await run('RHP', { ...NSE, company_city: value('x'.repeat(101)) }, h);
      expect(written(h)).not.toHaveProperty('companyCity');
      expect(written(h).companyAddress).toContain('Exchange Plaza');
      expect(JSON.stringify(summary.skipped_failed_check ?? [])).toContain('persist-value-too-long');
    });

    it('a PRICE_BAND_AD writes none of the six columns (OD-96); its readings are filed as receipts only', async () => {
      const h = makeDeps({ companyAddress: { docType: 'RHP', documentId: 'doc-rhp', sourceSha: 'sha-rhp' } });
      const summary = await run('PRICE_BAND_AD', NSE, h);
      for (const c of COLUMNS) expect(written(h)).not.toHaveProperty(c);
      expect(receipt(summary, 'companyAddress')).toBeDefined();
      expect(JSON.stringify(summary.skipped_no_column ?? [])).toContain('OD-96');
    });

    it('order (OD-154): a DRHP never replaces an RHP or PROSPECTUS value; an RHP never replaces a PROSPECTUS value', async () => {
      const rhp = { docType: 'RHP', documentId: 'doc-rhp', sourceSha: 'sha-rhp' };
      const prospectus = { docType: 'PROSPECTUS', documentId: 'doc-p', sourceSha: 'sha-p' };
      const allStored = (lin: typeof rhp): Stored => Object.fromEntries(COLUMNS.map((c) => [c, lin]));
      const a = makeDeps(allStored(rhp));
      await run('DRHP', NSE, a);
      for (const c of COLUMNS) expect(written(a)).not.toHaveProperty(c);
      const b = makeDeps(allStored(prospectus));
      await run('RHP', NSE, b);
      for (const c of COLUMNS) expect(written(b)).not.toHaveProperty(c);
      const c2 = makeDeps(allStored(rhp));
      await run('PROSPECTUS', NSE, c2);
      expect(written(c2).companyAddress).toContain('Exchange Plaza');
      expect(written(c2).companyCity).toBe('Mumbai');
    });

    it('A13 (Yogiraj): a DRHP read after the PROSPECTUS never replaces the compliance officer contact; a PROSPECTUS replaces a DRHP one', async () => {
      const cols = ['complianceOfficer', 'complianceOfficerPhone', 'complianceOfficerEmail'];
      const contact = (phone: string) => ({
        compliance_officer: value('Vikash Jain'),
        compliance_officer_phone: value(phone),
        compliance_officer_email: value('cs@yogirajpowertech.com'),
      });
      const stored = (lin: { docType: string; documentId: string; sourceSha: string }): Stored => Object.fromEntries(cols.map((c) => [c, lin]));
      const a = makeDeps(stored({ docType: 'PROSPECTUS', documentId: 'doc-p', sourceSha: 'sha-p' }));
      await run('DRHP', contact('022 2780 1213'), a);
      for (const c of cols) expect(written(a)).not.toHaveProperty(c);
      const b = makeDeps(stored({ docType: 'DRHP', documentId: 'doc-d', sourceSha: 'sha-d' }));
      await run('PROSPECTUS', contact('022 2780 1213 / 1218'), b);
      expect(written(b).complianceOfficerPhone).toBe('022 2780 1213 / 1218');
    });

    it('mixed case: a PROSPECTUS with a MISSED city keeps its address, and an RHP city fills the blank in either read order', async () => {
      const { company_city: _city, ...noCity } = NSE;
      const prospectusFields = { ...noCity, company_city: missed('not printed') };
      // PROSPECTUS first (city MISSED), then the RHP: the RHP city is written, the PROSPECTUS address stays.
      const prospectus = { docType: 'PROSPECTUS', documentId: 'doc-p', sourceSha: 'sha-p' };
      const stored: Stored = Object.fromEntries(COLUMNS.filter((c) => c !== 'companyCity').map((c) => [c, prospectus]));
      const a = makeDeps(stored);
      await run('RHP', NSE, a);
      expect(written(a).companyCity).toBe('Mumbai');
      for (const c of COLUMNS.filter((c2) => c2 !== 'companyCity')) expect(written(a)).not.toHaveProperty(c);
      // RHP first (all six stored), then a PROSPECTUS with the city MISSED: the RHP city is kept, the rest are replaced.
      const rhp = { docType: 'RHP', documentId: 'doc-rhp', sourceSha: 'sha-rhp' };
      const b = makeDeps(Object.fromEntries(COLUMNS.map((c) => [c, rhp])));
      await run('PROSPECTUS', prospectusFields, b);
      expect(written(b)).not.toHaveProperty('companyCity');
      expect(written(b).companyAddress).toContain('Exchange Plaza');
    });

    it('an admin-held column stays: the protection filter drops it and the others are still written', async () => {
      const h = makeDeps({}, null, ['companyAddress']);
      await run('RHP', NSE, h);
      expect(written(h)).not.toHaveProperty('companyAddress');
      expect(written(h).companyCity).toBe('Mumbai');
    });

    it('a stored value with no doc-type provenance is kept', async () => {
      const h = makeDeps({ companyAddress: {} });
      await run('PROSPECTUS', NSE, h);
      expect(written(h)).not.toHaveProperty('companyAddress');
      expect(written(h).companyCity).toBe('Mumbai');
    });

    it('OD-241: a value the Chittorgarh page filled is replaced by any offer document (DRHP too), column by column', async () => {
      for (const col of COLUMNS) storedSource[col] = 'CHITTORGARH';
      try {
        for (const docType of ['DRHP', 'RHP', 'PROSPECTUS']) {
          const h = makeDeps({ companyAddress: {}, companyCity: {}, companyState: {}, companyPincode: {}, companyPhone: {}, companyEmail: {} });
          await run(docType, NSE, h);
          for (const col of COLUMNS) expect(written(h), `${docType} ${col}`).toHaveProperty(col);
        }
      } finally {
        for (const col of COLUMNS) delete storedSource[col];
      }
    });

    it('B8: the same document read again (same id, or same sha) writes its newer value, even with no filing date', async () => {
      const lin = { docType: 'PROSPECTUS', documentId: 'doc-p', sourceSha: 'sha-p' };
      const byId = makeDeps({ companyCity: lin });
      await run('PROSPECTUS', { ...NSE, company_city: value('Navi Mumbai') }, byId, { documentId: 'doc-p', sourceSha: 'sha-other' });
      expect(written(byId).companyCity).toBe('Navi Mumbai');
      const bySha = makeDeps({ companyCity: lin });
      await run('PROSPECTUS', { ...NSE, company_city: value('Navi Mumbai') }, bySha, { documentId: 'doc-p2', sourceSha: 'sha-p' });
      expect(written(bySha).companyCity).toBe('Navi Mumbai');
    });

    it('OD-30: two different documents of one type, the later filing wins; no date or the same date keeps the stored value', async () => {
      const lin = { docType: 'RHP', documentId: 'doc-old', sourceSha: 'sha-old' };
      const later = makeDeps({ companyCity: lin }, { 'doc-old': '2026-11-01', 'doc-new': '2026-11-20' });
      await run('RHP', { ...NSE, company_city: value('Navi Mumbai') }, later);
      expect(written(later).companyCity).toBe('Navi Mumbai');

      const earlier = makeDeps({ companyCity: lin }, { 'doc-old': '2026-11-20', 'doc-new': '2026-11-01' });
      await run('RHP', { ...NSE, company_city: value('Navi Mumbai') }, earlier);
      expect(written(earlier)).not.toHaveProperty('companyCity');

      const noDates = makeDeps({ companyCity: lin }, {});
      await run('RHP', { ...NSE, company_city: value('Navi Mumbai') }, noDates);
      expect(written(noDates)).not.toHaveProperty('companyCity');

      const sameDate = makeDeps({ companyCity: lin }, { 'doc-old': '2026-11-01', 'doc-new': '2026-11-01' });
      await run('RHP', { ...NSE, company_city: value('Navi Mumbai') }, sameDate);
      expect(written(sameDate)).not.toHaveProperty('companyCity');

      const unwired = makeDeps({ companyCity: lin }, null);
      await run('RHP', { ...NSE, company_city: value('Navi Mumbai') }, unwired);
      expect(written(unwired)).not.toHaveProperty('companyCity');
    });

    it('an unreadable provenance keeps the stored value', async () => {
      const h = makeDeps();
      (h.deps.fieldSources.findByField as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('db down'));
      await run('RHP', NSE, h);
      for (const c of COLUMNS) expect(written(h)).not.toHaveProperty(c);
    });
  });
}
