/**
 * W11-02: the nightly check s_settled_field_rewritten must allow exactly the window the save step allows.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import { inDocumentRefreshWindow as writer, documentOrderForField } from '../../../src/config/field-priority-matrix.js';
// @ts-expect-error plain ESM script library, no types
import { inDocumentRefreshWindow as check, documentOrderOfSettledField, documentRewriteAllowed, SETTLED_FIELD_COLUMNS } from '../../../../scripts/lib/detection-floor-checks.mjs';

describe('the nightly rewrite check uses the save step window', () => {
  const statuses = ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED', 'WITHDRAWN', 'POSTPONED', null];
  const listings = [null, '2026-12-31', '2026-12-25', '2026-12-24', '2026-12-23', '2026-11-01'];
  // 20:00Z on the 30th is already the 31st in India.
  const writes = ['2026-12-30 06:00:00', '2026-12-30 20:00:00'];

  it.each(writes)('agrees on every status and listing date for a write at %s UTC', (updatedAt) => {
    for (const status of statuses) {
      for (const listingDate of listings) {
        expect([status, listingDate, check({ status, listingDate, updatedAt })]).toEqual([
          status, listingDate, writer(status, listingDate, new Date(`${updatedAt.replace(' ', 'T')}Z`)),
        ]);
      }
    }
  });

  it('ranks two documents by the save step order for every settled field', () => {
    for (const field of Object.keys(SETTLED_FIELD_COLUMNS)) {
      expect([field, documentOrderOfSettledField(field)]).toEqual([field, documentOrderForField(field, 'ipos')]);
    }
  });
});

// Review W2: the shorter-list and filed-earlier rules are written twice, so both sides run one table.
describe('the save step and the nightly check agree on which document may replace a value', () => {
  const on = { ENABLE_DATA_CONSOLIDATION: true, ENABLE_SOURCE_TRACKING: true, CONSOLIDATION_PERCENTAGE: 100 };
  const original = Object.fromEntries(Object.keys(on).map((f) => [f, (FEATURE_FLAGS as any)[f]]));
  beforeAll(() => { Object.assign(FEATURE_FLAGS, on); });
  afterAll(() => { Object.assign(FEATURE_FLAGS, original); });
  const firms = ['Axis Capital Limited', 'ICICI Securities Limited'];
  const cases: Array<[string, string, unknown, unknown, [string, string], [string, string]]> = [
    ['later prospectus', 'faceValue', 10, 5, ['RHP', '2026-12-01'], ['PROSPECTUS', '2026-12-15']],
    ['draft over prospectus', 'faceValue', 10, 5, ['PROSPECTUS', '2026-12-01'], ['DRHP', '2026-12-15']],
    ['older filing of one type', 'faceValue', 10, 5, ['RHP', '2026-12-15'], ['RHP', '2026-12-01']],
    ['later filing of one type', 'faceValue', 10, 5, ['RHP', '2026-12-01'], ['RHP', '2026-12-15']],
    ['band advert filed earlier', 'openDate', '2027-01-11', '2027-01-12', ['RHP', '2026-12-15'], ['PRICE_BAND_AD', '2026-12-01']],
    ['shorter lead-manager list', 'leadManagers', firms, firms.slice(0, 1), ['DRHP', '2026-12-01'], ['RHP', '2026-12-15']],
    ['longer lead-manager list', 'leadManagers', firms.slice(0, 1), firms, ['DRHP', '2026-12-01'], ['RHP', '2026-12-15']],
  ];

  it.each(cases)('%s', async (_name, fieldName, stored, incoming, [storedType, storedDate], [incomingType, incomingDate]) => {
    const conflicts = { logConflict: async () => ({}), upsertConflict: async () => ({}), autoResolveConverged: async () => 0, findUnresolvedForIPO: async () => [], findByIPO: async () => [], resolveConflict: async () => ({}) };
    const row = { ipoId: 'i1', tableName: 'ipos', rowKey: '', fieldName, value: stored, source: 'DRHP', dataLineage: { docType: storedType, documentId: 'old' }, updatedAt: new Date('2026-12-20T00:00:00Z') };
    const service = new DataConsolidationService({ findByIPOId: async () => [row], trackFieldUpdate: async () => ({}), findByField: async () => null } as never, conflicts as never);
    const result = await service.consolidateIPOData({
      ipoId: 'i1', tableName: 'ipos', source: 'DRHP', incomingData: { [fieldName]: incoming, ...(fieldName === 'openDate' ? { closeDate: '2027-01-14' } : {}) },
      existingData: { status: 'CLOSED', segment: 'MAINBOARD', offeringType: 'IPO', companyName: 'Alpha Pumps Limited', [fieldName]: stored },
      scrapedAt: new Date('2026-12-30T06:00:00Z'), docType: incomingType, incomingLineage: { docType: incomingType, documentId: 'new' },
      documentFilingDates: async () => new Map([['old', storedDate], ['new', incomingDate]]),
    } as never);
    const replaced = JSON.stringify(result.consolidatedData[fieldName] ?? stored) === JSON.stringify(incoming);
    const text = (v: unknown) => (Array.isArray(v) ? JSON.stringify(v) : String(v));
    expect(documentRewriteAllowed({
      fieldName, previousValue: text(stored), currentValue: text(incoming), docType: incomingType, documentId: 'new', filingDate: incomingDate,
      receipts: [{ documentId: 'old', docType: storedType, value: text(stored), filingDate: storedDate }],
    })).toBe(replaced);
  });
});
