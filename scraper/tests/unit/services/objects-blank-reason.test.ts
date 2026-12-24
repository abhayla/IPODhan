import { describe, expect, it } from 'vitest';
import { objectsBlankReason } from '../../../src/services/objects-blank-reason';

const ofs = { value: null, page: 40, check: { passed: true, detail: 'no_fresh_issue_pure_offer_for_sale' } };

describe('objectsBlankReason', () => {
  it('records a pure offer for sale', () => {
    expect(objectsBlankReason({ objects_of_offer: ofs }, 'RHP')).toEqual({
      ruleId: 'NOT_PRINTED',
      cause: 'RHP objects_of_offer: no_fresh_issue_pure_offer_for_sale',
    });
  });
  it('says nothing when the same read found a fresh issue', () => {
    expect(objectsBlankReason({ objects_of_offer: ofs, fresh_issue_amount: { value: 200 } }, 'RHP')).toBeNull();
  });
  it('records differing figures with their page', () => {
    const table = { value: null, page: 24, check: { passed: true, detail: 'objects_figures_differ_between_pages' } };
    expect(objectsBlankReason({ objects_table: table }, 'RHP')?.cause).toBe(
      'RHP objects_table: objects_figures_differ_between_pages (page 25)'
    );
  });
  it('a reader miss is not a reason', () => {
    expect(objectsBlankReason({ objects_table: { value: null, check: { passed: true, detail: 'objects_table_not_found' } } }, 'RHP')).toBeNull();
  });
});
