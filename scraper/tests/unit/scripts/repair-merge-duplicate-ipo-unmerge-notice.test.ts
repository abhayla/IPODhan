import { describe, it, expect } from 'vitest';
import { unmergeNotice } from '../../../scripts/repair-merge-duplicate-ipo';

// Item 19 / OD-92, spec §2.3.3.3 "a live merge is announced": the unmerge of a merge touching an
// OPEN or UPCOMING IPO is announced the same way; anything else is not.
const base = {
  mergeId: 'm1',
  keepId: 'k',
  dropId: 'd',
  keepSlug: 'acme-ltd',
  dropSlug: 'acme-ltd-o',
  keepStatus: 'CLOSED',
  dropStatus: 'CLOSED',
  partial: false,
  missing: [],
  drift: [],
  restoredRows: [{ table: 'gmp_records', count: 3 }],
  repointedBack: [],
  restoredDeleted: [],
  keptNewer: [],
  released: [],
  refetched: [],
  documentValues: { blanked: [], setByHand: [], sourceUnknown: [], cannotBlank: [], rereadDocumentIds: [] },
  applied: true,
};

describe('unmergeNotice', () => {
  it('announces when either IPO is OPEN or UPCOMING', () => {
    expect(unmergeNotice({ ...base, keepStatus: 'OPEN' })?.title).toBe('IPO unmerge: /acme-ltd-o restored from /acme-ltd');
    expect(unmergeNotice({ ...base, dropStatus: 'UPCOMING' })?.body).toMatch(/gmp_records 3/);
  });
  it('says which rows were put back and what stayed on the survivor', () => {
    const body = unmergeNotice({
      ...base,
      keepStatus: 'OPEN',
      restoredDeleted: [{ table: 'documents', count: 1 }],
      keptNewer: [{ table: 'listing_performance', id: 'l1', columns: ['current_price'] }],
    })?.body;
    expect(body).toContain('put back after a later delete: documents 1.');
    expect(body).toContain('newer values left on the survivor: listing_performance current_price.');
  });
  it('names the survivor rows released from returned documents', () => {
    const body = unmergeNotice({ ...base, keepStatus: 'OPEN', released: [{ table: 'ipo_field_plan', count: 2 }] })?.body;
    expect(body).toContain('survivor rows released from returned documents: ipo_field_plan 2.');
  });

  it('names a row fetched again since the merge that moved back', () => {
    const body = unmergeNotice({ ...base, keepStatus: 'OPEN', refetched: [{ table: 'documents', id: 'doc-9' }] })?.body;
    expect(body).toContain('fetched again since the merge, moved back: documents doc-9.');
  });
  it('lists blanked values and those to check by hand', () => {
    const body = unmergeNotice({
      ...base,
      keepStatus: 'OPEN',
      documentValues: {
        ...base.documentValues,
        blanked: [{ tableName: 'ipos', rowKey: '', fieldName: 'issueSize' }],
        sourceUnknown: [{ tableName: 'financial_statements', rowKey: '2025:RESTATED', fieldName: 'pat' }],
      },
    })?.body;
    expect(body).toContain('blanked and asked again, read from a returned document: ipos.issueSize.');
    expect(body).toContain('CHECK BY HAND, source document not recorded: financial_statements[2025:RESTATED].pat.');
  });
  it('stays silent for CLOSED / LISTED pairs', () => {
    expect(unmergeNotice(base)).toBeNull();
    expect(unmergeNotice({ ...base, keepStatus: 'LISTED' })).toBeNull();
  });
  it('says PARTIAL and what is missing for a pre-OD-92 entry', () => {
    expect(unmergeNotice({ ...base, keepStatus: 'OPEN', partial: true, missing: ['gmp_records: 3 deleted row(s) logged as a count only'] })?.body).toMatch(
      /PARTIAL: gmp_records: 3/
    );
  });
});
