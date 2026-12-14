import { describe, it, expect } from 'vitest';
import { foldListIdentity } from '../../src/services/list-name-fold.js';
import { foldCompanyIdentity } from '@ipodhan/shared/utils/company-identity-fold';

// Real names: the Chittorgarh list (report 82) prints a trailing brand alias that the stored legal name lacks.
describe('foldListIdentity (trailing brand alias on the list name)', () => {
  it.each([
    ['Encompass Design India (ScaleSauce)', 'Encompass Design India Limited'],
    ['OnEMI Technology Solutions (Kissht)', 'OnEMI Technology Solutions Ltd.'],
  ])('%s matches %s', (listName, stored) => {
    expect(foldCompanyIdentity(listName)).not.toBe(foldCompanyIdentity(stored));
    expect(foldListIdentity(listName)).toBe(foldListIdentity(stored));
  });
  it('keeps a mid-name bracket and distinct companies apart', () => {
    expect(foldListIdentity('Shree Balaji (Mala) Textiles')).toBe(foldCompanyIdentity('Shree Balaji (Mala) Textiles'));
    expect(foldListIdentity('Alpha Foods (Beta)')).not.toBe(foldListIdentity('Gamma Foods'));
  });
  it('never folds a name to empty', () => {
    expect(foldListIdentity('(Kissht)')).toBe(foldCompanyIdentity('(Kissht)'));
  });
});
