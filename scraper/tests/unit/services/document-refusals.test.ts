import { describe, it, expect, vi } from 'vitest';
import { recordDocumentRefusals } from '../../../src/services/document-refusals.js';

// Every value a check refused is kept, so the admin list and the page can tell it from a value not printed.
const extraction = {
  fields: {
    face_value: { value: null, state: 'REFUSED', refused_value: 710, check: { name: 'face_value_set', passed: false, detail: 'check_failed: 710' } },
    lot_size: { value: 84, state: 'VALUE', check: { passed: true } },
    cin: { value: null, state: 'MISSED', check: { passed: false } },
  },
};
const ctx = { ipoId: 'ipo-1', documentId: 'doc-1', sourceSha: 'a'.repeat(64), docType: 'PRICE_BAND_AD', source: 'DRHP' as const };
const repo = (open: Array<Record<string, unknown>> = []) => ({
  recordFailure: vi.fn(async (r: unknown) => r),
  markResolved: vi.fn(async () => 1),
  findUnresolvedForIPO: vi.fn(async () => open),
});

describe('recordDocumentRefusals', () => {
  it('records a value the reader refused and a value the write refused, never a miss', async () => {
    const r = repo();
    await recordDocumentRefusals(r as never, extraction, [{ tableName: 'ipos', fieldName: 'openDate', ruleId: 'FIELD_RULE:CLOSE_BEFORE_OPEN', value: '2026-09-09', cause: 'field rule failed' }], ctx, []);
    const rows = r.recordFailure.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(rows.map((x) => `${x.tableName}.${x.fieldName} ${x.ruleId} ${x.extractedValue}`)).toEqual([
      'ipos.openDate FIELD_RULE:CLOSE_BEFORE_OPEN 2026-09-09',
      'ipos.faceValue DOC_CHECK:face_value_set 710',
    ]);
    expect(rows[1].cause).toContain('PRICE_BAND_AD');
  });

  it('does not record the same refusal twice', async () => {
    const r = repo([{ tableName: 'ipos', fieldName: 'faceValue', ruleId: 'DOC_CHECK:face_value_set', extractedValue: '710' }]);
    await recordDocumentRefusals(r as never, extraction, [], ctx, []);
    expect(r.recordFailure).not.toHaveBeenCalled();
  });

  it('closes an earlier refusal once a value for that field is accepted', async () => {
    const r = repo([
      { tableName: 'ipos', fieldName: 'lotSize', ruleId: 'DOC_CHECK:lot', extractedValue: '1' },
      { tableName: 'ipos', fieldName: 'issueSize', ruleId: 'WRITE_GATE:VALUE_NOT_IN_QUOTE', extractedValue: '5' },
      { tableName: 'promoters', fieldName: 'name', ruleId: 'EXTRACTION_FAILED', extractedValue: null },
    ]);
    await recordDocumentRefusals(r as never, { fields: { lot_size: extraction.fields.lot_size } }, [], ctx, ['ipos.issueSize']);
    expect(r.markResolved.mock.calls).toEqual([
      ['ipo-1', 'ipos', 'lotSize', ''],
      ['ipo-1', 'ipos', 'issueSize', ''],
    ]);
  });

  it('closes a held offer-for-sale figure once a later document reads it', async () => {
    const r = repo([
      { tableName: 'ipo_details', fieldName: 'ofsIssue', ruleId: 'DOC_HOLD:FRESH_OFS_TOTAL', extractedValue: '5' },
    ]);
    await recordDocumentRefusals(r as never, { fields: { ofs_amount_at_cap: { value: 2097.16, state: 'VALUE' } } } as never, [], ctx, []);
    expect(r.markResolved.mock.calls).toEqual([['ipo-1', 'ipo_details', 'ofsIssue', '']]);
  });

  it('never fails the document write when the store is down', async () => {
    const r = repo();
    r.findUnresolvedForIPO.mockRejectedValueOnce(new Error('down'));
    await expect(recordDocumentRefusals(r as never, extraction, [], ctx, [])).resolves.toBeUndefined();
  });
});
