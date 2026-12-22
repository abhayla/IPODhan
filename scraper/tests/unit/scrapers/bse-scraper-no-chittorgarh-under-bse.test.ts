import { describe, it, expect, vi } from 'vitest';

// A rights issue row as BSE's list states it: no issue size, lot, registrar or lead manager.
const page = {
  evaluate: vi.fn(async () => ({
    ipos: [{
      companyName: 'Example Industries Limited', platform: 'BSE', startDate: '01/10/2025', endDate: '10/10/2025',
      offerPrice: '100.00', faceValue: '10', typeOfIssue: 'RI', issueStatus: 'Open', detailUrl: null,
    }],
    subscriptions: [],
  })),
};
vi.mock('../../../src/utils/browser.js', () => ({
  launchBrowser: vi.fn(async () => ({})),
  createPage: vi.fn(async () => page),
  closeBrowser: vi.fn(async () => {}),
  navigateToUrl: vi.fn(async () => {}),
  waitForSelector: vi.fn(async () => {}),
}));
const chittorgarhRow = {
  companyName: 'Example Industries Limited', issueSize: 500000000, lotSize: 50, faceValue: 5, priceRangeMin: 100, priceRangeMax: 100,
  openDate: '2025-10-01', registrar: 'Chittorgarh Registrar', leadManagers: ['Chittorgarh Capital Advisors Ltd'],
  category: 'RIGHTS' as const, dataSource: 'CHITTORGARH' as const,
};
vi.mock('../../../src/scrapers/chittorgarh-rights-debt-adapter.js', () => ({
  fetchRightsIssuesFromChittorgarh: vi.fn(async () => [chittorgarhRow]),
  fetchDebtIssuesFromChittorgarh: vi.fn(async () => []),
}));

import { scrapeBSEIPOs } from '../../../src/scrapers/bse-scraper.js';

// The BSE scraper's output is stored with source BSE, so it may carry only what BSE stated.
describe('scrapeBSEIPOs never carries a Chittorgarh value', () => {
  it('leaves a rights issue without the lead manager, registrar, lot and size Chittorgarh states', async () => {
    const { ipos } = await scrapeBSEIPOs();
    expect(ipos).toHaveLength(1);
    const ipo = ipos[0] as typeof ipos[number] & { leadManagers?: string[]; registrar?: string };
    expect(ipo.leadManagers).toBeUndefined();
    expect(ipo.registrar).toBeUndefined();
    expect(ipo.lotSize).toBeUndefined();
    expect(ipo.issueSize).toBe(0);
  });
});
