import { describe, expect, it } from 'vitest';
import { statementFigureSource, type FigureEvidence } from '@ipodhan/shared/utils/final-figures';
import { figureSourceNote } from '@/lib/ipo-detail/figure-source-note';

const row = { fiscalYear: 2026, basis: 'RESTATED', totalIncome: '22.27', totalAssets: '14.26', ebitda: null };
const receipt = (fieldName: string, value: string) => ({
  tableName: 'financial_statements',
  rowKey: '2026:RESTATED',
  fieldName,
  value,
  docType: 'RHP',
});
const evidence = (over: Partial<FigureEvidence> = {}): FigureEvidence => ({
  documentTypes: [],
  receipts: [],
  adminHeld: new Set(),
  ...over,
});

describe('statementFigureSource', () => {
  it('claims nothing for figures only the second-site fill wrote (Utazzo: no document at all)', () => {
    const fills = [{ tableName: 'financial_statements', rowKey: '2026:RESTATED', fieldName: 'totalIncome', value: '22.27' }];
    const source = statementFigureSource([row], evidence({ checkedFills: fills }));
    expect(source).toBe('UNCONFIRMED');
    expect(figureSourceNote(source)).not.toMatch(/From the offer document/);
  });

  it('says both when only some figures are tied to a document', () => {
    const source = statementFigureSource([row], evidence({ receipts: [receipt('totalIncome', '22.27')] }));
    expect(source).toBe('MIXED');
    expect(figureSourceNote(source)).toMatch(/Some figures/);
  });

  it('says offer document only when every shown figure has a receipt with that number', () => {
    const receipts = [receipt('totalIncome', '22.27'), receipt('totalAssets', '14.26')];
    expect(statementFigureSource([row], evidence({ receipts }))).toBe('DOCUMENT');
    const changed = [receipt('totalIncome', '22.27'), receipt('totalAssets', '99.00')];
    expect(statementFigureSource([row], evidence({ receipts: changed }))).toBe('MIXED');
  });

  it('judges only the columns a table prints', () => {
    const source = statementFigureSource([row], evidence({ receipts: [receipt('totalAssets', '14.26')] }), ['totalAssets']);
    expect(source).toBe('DOCUMENT');
  });
});
