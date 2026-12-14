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
  it('does not break a bracket that is part of the legal name (list leaves out Ltd, stored keeps it)', () => {
    const list = 'Amir Chand Jagdish Kumar (Exports)';
    const stored = 'Amir Chand Jagdish Kumar (Exports) Ltd.';
    expect(foldCompanyIdentity(list)).toBe(foldCompanyIdentity(stored));
    expect(foldListIdentity(list)).toBe(foldListIdentity(stored));
  });
  it('keeps a mid-name bracket and distinct companies apart', () => {
    expect(foldListIdentity('Shree Balaji (Mala) Textiles')).toBe(foldCompanyIdentity('Shree Balaji (Mala) Textiles'));
    expect(foldListIdentity('Alpha Foods (Beta)')).not.toBe(foldListIdentity('Gamma Foods'));
  });
  it('never folds a name to empty', () => {
    expect(foldListIdentity('(Kissht)')).toBe(foldCompanyIdentity('(Kissht)'));
  });
});

import { planPageLinks } from '../../src/services/chittorgarh-page-link-plan.js';
describe('page link plan with the list fold (real Encompass record)', () => {
  const stored = { id: 'r1', slug: 'encompass-design-india-ltd', companyName: 'Encompass Design India Limited', status: 'LISTED', openDate: '2025-12-05', closeDate: '2025-12-09', verifierUrl: null, held: false };
  const page = { pageId: '2547', url: 'https://www.chittorgarh.com/ipo/scalesauce-ipo/2547/', name: 'Encompass Design India (ScaleSauce)', openDate: '2025-12-05', closeDate: '2025-12-09' };
  it('is NO_NAME_MATCH with the shared fold and LINK with the list fold', () => {
    expect(planPageLinks([stored], [page], new Map(), foldCompanyIdentity)[0].verdict).toBe('NO_NAME_MATCH');
    expect(planPageLinks([stored], [page], new Map(), foldListIdentity)[0].verdict).toBe('LINK');
  });
  it('still needs the open date: a different window is not linked', () => {
    expect(planPageLinks([{ ...stored, openDate: '2026-01-05', closeDate: '2026-01-09' }], [page], new Map(), foldListIdentity)[0].verdict).toBe('OPEN_DATE_DIFFERS');
  });
});
