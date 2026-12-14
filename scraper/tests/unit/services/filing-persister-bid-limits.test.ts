/**
 * E3b (spec Appendix A rows 73-74, OD-96): the maximum bid amounts for a retail individual bidder and an eligible
 * employee reach `ipo_details` from an RHP-family document. Source rank is DOC above NSE: a stored NSE value is
 * replaced by a document reading, an ADMIN value is kept. Each case runs with ENABLE_CHILD_TABLE_CONSOLIDATION off and on.
 *
 * Proved: (1) RHP, DRHP and PROSPECTUS write both columns with a receipt each; (2) a MISSED answer writes nothing and
 * files no receipt; (3) a price band advert (in the manifest family, printing no bid limit) writes nothing; (4) a stored NSE value (no doc-type in its
 * lineage) is replaced, flag off and on; (5) a stored ADMIN value, an admin hold and an unreadable provenance stay;
 * (6) the same document read again writes and a document of lower rank does not replace a higher one.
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

interface Stored {
  [column: string]: { source?: string; docType?: string; documentId?: string | null; sourceSha?: string | null } | 'broken' | undefined;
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
      findByField: vi.fn(async (_ipo: string, table: string, column: string) => {
        const s = table === 'ipo_details' ? stored[column] : undefined;
        if (s === 'broken') throw new Error('db down');
        if (!s) return null;
        const { source, ...lineage } = s;
        return { source: source ?? 'DRHP', dataLineage: lineage };
      }),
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

const BOTH = { max_retail_subscription: value(200000), max_employee_subscription: value(500000) };

for (const flag of [false, true]) {
  describe(`filing-persister: bid limits (ENABLE_CHILD_TABLE_CONSOLIDATION=${flag})`, () => {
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

    it('RHP, DRHP and PROSPECTUS write both columns with a receipt each', async () => {
      for (const docType of ['RHP', 'DRHP', 'PROSPECTUS']) {
        const h = makeDeps();
        const summary = await run(docType, BOTH, h);
        expect(Number(written(h).maxRetailSubscription)).toBe(200000);
        expect(Number(written(h).maxEmployeeSubscription)).toBe(500000);
        expect(receipt(summary, 'maxRetailSubscription')).toBeDefined();
        expect(receipt(summary, 'maxEmployeeSubscription')).toBeDefined();
      }
    });

    it('a MISSED answer writes nothing and files no receipt', async () => {
      const h = makeDeps();
      const summary = await run('RHP', { max_retail_subscription: missed('max_retail_subscription_not_found'), max_employee_subscription: missed('max_employee_subscription_sources_disagree') }, h);
      expect(written(h).maxRetailSubscription).toBeUndefined();
      expect(written(h).maxEmployeeSubscription).toBeUndefined();
      expect(receipt(summary, 'maxRetailSubscription')).toBeUndefined();
    });

    it('a price band advert is in the manifest family but prints no bid limit, so it answers nothing and writes nothing', async () => {
      const h = makeDeps();
      await run('PRICE_BAND_AD', {}, h);
      expect(written(h).maxRetailSubscription).toBeUndefined();
      expect(written(h).maxEmployeeSubscription).toBeUndefined();
    });

    it('a stored NSE value is replaced by a document reading, and a different later reading wins', async () => {
      const nse = { source: 'NSE' } as const;
      const h = makeDeps({ maxRetailSubscription: nse, maxEmployeeSubscription: nse });
      await run('RHP', BOTH, h);
      expect(Number(written(h).maxRetailSubscription)).toBe(200000);
      const h2 = makeDeps({ maxRetailSubscription: nse });
      await run('PROSPECTUS', { max_retail_subscription: value(250000) }, h2);
      expect(Number(written(h2).maxRetailSubscription)).toBe(250000);
    });

    it('a stored ADMIN value and an unreadable provenance stay; an admin hold stays', async () => {
      const a = makeDeps({ maxRetailSubscription: { source: 'ADMIN' } });
      await run('RHP', BOTH, a);
      expect(written(a).maxRetailSubscription).toBeUndefined();
      expect(Number(written(a).maxEmployeeSubscription)).toBe(500000);
      const b = makeDeps({ maxRetailSubscription: 'broken' });
      await run('RHP', BOTH, b);
      expect(written(b).maxRetailSubscription).toBeUndefined();
      const c = makeDeps({}, null, ['maxRetailSubscription']);
      await run('RHP', BOTH, c);
      expect(written(c).maxRetailSubscription).toBeUndefined();
    });

    it('the same document read again writes; a lower-ranked document does not replace a higher one', async () => {
      const same = makeDeps({ maxRetailSubscription: { source: 'DRHP', docType: 'RHP', documentId: 'doc-new' } });
      await run('RHP', { max_retail_subscription: value(300000) }, same);
      expect(Number(written(same).maxRetailSubscription)).toBe(300000);
      const lower = makeDeps({ maxRetailSubscription: { source: 'DRHP', docType: 'PROSPECTUS', documentId: 'doc-old' } });
      await run('DRHP', { max_retail_subscription: value(300000) }, lower);
      expect(written(lower).maxRetailSubscription).toBeUndefined();
    });
  });
}
