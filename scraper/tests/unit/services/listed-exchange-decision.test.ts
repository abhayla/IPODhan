import { describe, it, expect } from 'vitest';
import { decideListedIdentity, type ListedRecords, type ListedRow } from '../../../src/services/listed-exchange-decision.js';

const MIN = 0.85;
const row = (over: Partial<ListedRow> = {}): ListedRow => ({
  companyName: 'Deepa Jewellers Limited', segment: 'MAINBOARD', symbol: 'DEEPA', stored: ['NSE'],
  storedSource: 'DRHP', documentExchanges: ['NSE', 'BSE'], ...over,
});
const both: ListedRecords = {
  nse: { symbol: 'DEEPA', name: 'Deepa Jewellers Limited', board: 'MAIN' },
  bse: { name: 'Deepa Jewellers Ltd' },
};

describe('decideListedIdentity', () => {
  it('adds BSE to the Deepa shape: document-held [NSE] while the document itself names both', () => {
    expect(decideListedIdentity(row(), both, MIN)).toEqual({ exchanges: ['NSE', 'BSE'], held: [] });
  });

  it('takes the NSE list symbol over the issue symbol (M.K. Sons)', () => {
    const d = decideListedIdentity(
      row({ companyName: 'M. K. Sons Fine Jewels Ltd', symbol: 'MKSONS', stored: ['NSE', 'BSE'] }),
      { nse: { symbol: 'MKJEWELS', name: 'M. K. Sons Fine Jewels Limited', board: 'MAIN' }, bse: null },
      MIN,
    );
    expect(d).toEqual({ symbol: 'MKJEWELS', unlisted: ['BSE'], held: [] });
  });

  it('adds nothing and changes no symbol when the ISIN names another company', () => {
    const d = decideListedIdentity(row({ companyName: 'Kanohar Electricals Ltd', symbol: 'KANOHAR' }), both, MIN);
    expect(d).toEqual({ held: ['NAME_DIFFERS'] });
  });

  it('leaves a document-held set alone when the document does not name the board (NSE lists on BSE only)', () => {
    const d = decideListedIdentity(row({ stored: ['BSE'], documentExchanges: ['BSE'] }), both, MIN);
    expect(d).toEqual({ held: ['DOCUMENT_SILENT'] });
  });

  it('widens a feed-held set on the list alone', () => {
    const d = decideListedIdentity(row({ stored: ['BSE'], storedSource: 'BSE', documentExchanges: null }), both, MIN);
    expect(d.exchanges).toEqual(['BSE', 'NSE']);
  });

  it('never replaces an admin set', () => {
    expect(decideListedIdentity(row({ storedSource: 'ADMIN' }), both, MIN)).toEqual({ held: ['ADMIN_HELD'] });
  });

  it('never gives an SME row a second board', () => {
    const d = decideListedIdentity(row({ segment: 'SME', storedSource: 'NSE' }), both, MIN);
    expect(d).toEqual({ held: ['SME_ONE_BOARD'] });
  });

  it('gives an SME row with no board the one list that names it', () => {
    const d = decideListedIdentity(
      row({ segment: 'SME', stored: [], storedSource: null }), { nse: null, bse: both.bse }, MIN,
    );
    expect(d.exchanges).toEqual(['BSE']);
  });

  it('treats an unknown segment as mainboard only when NSE lists it on its main board', () => {
    const unknown = row({ segment: null, stored: ['BSE'], storedSource: null });
    expect(decideListedIdentity(unknown, both, MIN).exchanges).toEqual(['BSE', 'NSE']);
    const bseOnly = row({ segment: null, stored: ['NSE'], storedSource: null });
    expect(decideListedIdentity(bseOnly, { nse: null, bse: both.bse }, MIN)).toEqual({ unlisted: ['NSE'], held: ['SME_ONE_BOARD'] });
  });

  it('reports a stored board its list does not hold, and removes nothing', () => {
    const d = decideListedIdentity(row({ stored: ['NSE', 'BSE'] }), { nse: both.nse, bse: null }, MIN);
    expect(d).toEqual({ held: [], unlisted: ['BSE'] });
  });

  it('never replaces a symbol an admin set', () => {
    const d = decideListedIdentity(row({ symbol: 'OURS', stored: ['NSE', 'BSE'], symbolSource: 'ADMIN' }), both, MIN);
    expect(d).toEqual({ held: ['ADMIN_HELD'] });
  });
});
