import { describe, it, expect } from 'vitest';
import { blankLabels, refusedColumns } from '@/lib/ipo-detail/blank-label';
import { buildInShort } from '@/lib/ipo-detail/in-short';

describe('wording of an empty value', () => {
  it('uses the proven reason of its field, and "Not confirmed yet" without one', () => {
    const labels = blankLabels({ 'ipos.priceRangeMax': 'NOT_ANNOUNCED_YET', 'ipos.issueSize': 'NOT_IN_FILING' });
    expect(labels.price).toBe('Not announced yet');
    expect(labels.issueSize).toBe('Not stated in the offer document');
    expect(labels.registrar).toBe('Not confirmed yet');
  });

  it('does not count a value the document does not print as ours', () => {
    const rows = [
      { tableName: 'ipos', fieldName: 'lotSize', ruleId: 'NOT_PRINTED' },
      { tableName: 'ipos', fieldName: 'faceValue', ruleId: 'DOC_CHECK:face_value' },
    ];
    expect([...refusedColumns(rows)]).toEqual(['ipos.faceValue']);
  });
});

describe('in short paragraph for an old IPO with no price or lot', () => {
  it('says Not confirmed yet, never a promise', () => {
    const s = buildInShort({
      companyName: 'Old Limited', segment: 'SME', issueSize: null, issueType: null, freshIssue: null, ofsIssue: null,
      priceRangeMin: null, priceRangeMax: null, lotSize: null, openDate: null, closeDate: null, allotmentDate: null,
      listingDate: null, registrar: null, status: 'LISTED', blank: blankLabels(),
    });
    expect(s).toContain('Price band: Not confirmed yet');
    expect(s).toContain('Lot size: Not confirmed yet');
    expect(s).toContain('Bidding dates: Not confirmed yet');
    expect(s).toContain('with the size not confirmed yet');
    expect(s).not.toContain('To be declared');
  });
});
