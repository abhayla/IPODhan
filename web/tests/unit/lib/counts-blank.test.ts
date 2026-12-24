import { describe, it, expect } from 'vitest';
import { countsBlankInFiling } from '@/lib/ipo-detail/counts-blank';

const record = (docType: string) => [
  { tableName: 'ipo_details', fieldName: 'qibSharesOffered', ruleId: 'NOT_PRINTED', cause: `${docType} rsv_qib: category_counts_printed_blank` },
];

describe('countsBlankInFiling', () => {
  it('holds for a red herring record while no prospectus is on file', () => {
    expect(countsBlankInFiling(record('RHP'), [{ type: 'RHP' }])).toBe(true);
  });

  it('drops a red herring record once a prospectus is on file, read or not', () => {
    expect(countsBlankInFiling(record('RHP'), [{ type: 'RHP' }, { type: 'PROSPECTUS' }])).toBe(false);
  });

  it('holds when the prospectus itself prints no counts', () => {
    expect(countsBlankInFiling(record('PROSPECTUS'), [{ type: 'PROSPECTUS' }])).toBe(true);
  });

  it('never rests on a draft', () => {
    expect(countsBlankInFiling(record('DRHP'), [{ type: 'DRHP' }])).toBe(false);
  });
});
