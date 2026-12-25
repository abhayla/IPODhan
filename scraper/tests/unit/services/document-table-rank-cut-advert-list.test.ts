import { describe, it, expect } from 'vitest';
import { higherDocumentWouldLose, type TableReceipt } from '../../../src/services/document-table-rank';

// Paptech: the price band advert printed 3 of the 5 promoters the RHP's cover states.
const AD = { documentId: 'ad', docType: 'PRICE_BAND_AD', filingDate: '2026-12-11' };
const receipt = (key: string, value: string, document = AD): TableReceipt =>
  ({ rowKey: key, fieldName: 'name', value, document }) as TableReceipt;
const complete = ['hardik savla', 'pritesh shah', 'rushabh savla'].map((n) => receipt(n, n));
// The advert's latest read gave no complete list, so its stored receipts carry the STALE mark (OD-340).
const advert = complete.map((r) => ({ ...r, sourceText: 'STALE' }));
const rows = (names: string[]) => new Map(names.map((n) => [n, { name: n }]));
const five = rows(['hardik savla', 'pritesh shah', 'rushabh savla', 'kirtikumar gala', 'pritesh shah huf']);
const lose = (docType: string, r: ReturnType<typeof rows>, held = advert) =>
  higherDocumentWouldLose(held, { documentId: 'x', docType }, 'promoters', r, { advertListMayBeCut: true });

describe('a promoter list an advert printed short', () => {
  it('is completed by the RHP that prints every name the advert did', () => {
    expect(lose('RHP', five)).toBeNull();
  });

  it('keeps the advert winning when its latest read gave a complete list', () => {
    expect(lose('RHP', five, complete)).toContain('PRICE_BAND_AD');
  });

  it('keeps the advert winning after a later complete read rewrote the names it still prints', () => {
    expect(lose('RHP', five, [complete[0], complete[1], advert[2]])).toContain('PRICE_BAND_AD');
  });

  it('still blocks an RHP that lacks a name the advert printed', () => {
    expect(lose('RHP', rows(['hardik savla', 'kirtikumar gala']))).toContain('PRICE_BAND_AD');
  });

  it('still blocks a DRHP, which may name promoters who have since left', () => {
    expect(lose('DRHP', five)).toContain('PRICE_BAND_AD');
  });

  it('keeps the old rule where the table does not ask for it', () => {
    expect(higherDocumentWouldLose(advert, { documentId: 'x', docType: 'RHP' }, 'promoters', five)).toContain('without this row');
  });

  it('still protects a prospectus list from the RHP', () => {
    const prospectus = advert.map((r) => ({ ...r, document: { documentId: 'p', docType: 'PROSPECTUS', filingDate: null } }));
    expect(lose('RHP', five, prospectus)).toContain('PROSPECTUS');
  });
});
