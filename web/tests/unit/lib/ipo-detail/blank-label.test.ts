import { describe, it, expect } from 'vitest';
import { blankLabels, refusedColumns } from '@/lib/ipo-detail/blank-label';
import { buildInShort } from '@/lib/ipo-detail/in-short';

const none = new Set<string>();

describe('wording of an empty value', () => {
  it('says To be declared only while the IPO has not opened and nothing of ours failed', () => {
    expect(blankLabels('UPCOMING', none).price).toBe('To be declared');
    expect(blankLabels('UPCOMING', none).lot).toBe('To be declared');
  });

  it('says Not available yet once the value must have been declared', () => {
    for (const status of ['OPEN', 'CLOSED', 'LISTED']) {
      expect(blankLabels(status, none).price).toBe('Not available yet');
      expect(blankLabels(status, none).registrar).toBe('Not available yet');
    }
  });

  it('says Not available yet for a value a check refused, and only for that value', () => {
    const labels = blankLabels('UPCOMING', new Set(['ipos.priceRangeMax']));
    expect(labels.price).toBe('Not available yet');
    expect(labels.lot).toBe('To be declared');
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
  it('says Not available yet, never To be declared', () => {
    const s = buildInShort({
      companyName: 'Old Limited', segment: 'SME', issueSize: null, issueType: null, freshIssue: null, ofsIssue: null,
      priceRangeMin: null, priceRangeMax: null, lotSize: null, openDate: null, closeDate: null, allotmentDate: null,
      listingDate: null, registrar: null, status: 'LISTED', blank: blankLabels('LISTED', none),
    });
    expect(s).toContain('Price band: Not available yet');
    expect(s).toContain('Lot size: Not available yet');
    expect(s).toContain('Bidding dates: Not available yet');
    expect(s).toContain('with the size not available yet');
    expect(s).not.toContain('To be declared');
  });
});
