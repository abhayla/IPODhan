// implements: OD-241 (spec Appendix A rows 61-66, CHITTORGARH rank 2): the walk's Chittorgarh fetcher serves the
// six ipo_details company_* columns from the IPO's own page (real excerpt, fixture meta has provenance).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildChittorgarhFetcher, ChittorgarhFieldFetcherState } from '../../../src/services/field-plan-walk-chittorgarh-fetcher.js';
import { getFieldRules } from '../../../src/config/field-priority-matrix.js';

const FIX = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '../../fixtures/chittorgarh');
const PAGE = readFileSync(nodePath.join(FIX, 'issuer-contact-infrax-renewable-3163.txt'), 'utf8');
const LIST = JSON.stringify({ aaData: [] });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(LIST, { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

vi.mock('../../../src/scrapers/chittorgarh-scraper.js', () => ({
  scrapeChittorgarhIPOs: async () => ({
    ipos: [{ companyName: 'Infrax Renewable Limited', verifierUrl: 'https://www.chittorgarh.com/ipo/infrax-renewable-ipo/3163/' }],
    errors: [],
  }),
}));

const ask = (field: string, html = PAGE) =>
  buildChittorgarhFetcher(
    {
      ipoRepository: { findById: vi.fn().mockResolvedValue({ companyName: 'Infrax Renewable Limited' }) } as any,
      isChittorgarhCapable: () => true,
      fetchDetailHtml: vi.fn().mockResolvedValue(html),
    },
    new ChittorgarhFieldFetcherState()
  )('00000000-0000-4000-8000-000000000241', 'ipo_details', '', field);

describe('Chittorgarh fetcher: issuer contact (OD-241)', () => {
  it.each([
    ['company_address', '402-403, R K Prime 2, Mahapuja Dham Chok, 150 Feet Road, Malviyanagar'],
    ['company_city', 'Rajkot'],
    ['company_state', 'Gujarat'],
    ['company_pincode', '360004'],
    ['company_phone', '+91 7874074000'],
    ['company_email', 'investor@infraxrenewable.com'],
  ])('%s is supplied as the page prints it', async (field, expected) => {
    expect(await ask(field)).toEqual({ outcome: 'SUPPLIED', value: expected });
  });

  it('a page with no issuer record answers not available yet, never a value', async () => {
    expect(await ask('company_city', '<html>nothing</html>')).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });

  it('the matrix puts the document above the Chittorgarh page for every column', () => {
    for (const c of ['companyAddress', 'companyCity', 'companyState', 'companyPincode', 'companyPhone', 'companyEmail']) {
      const s = getFieldRules(c).sources as string[];
      expect(s.indexOf('DRHP')).toBeGreaterThan(-1);
      expect(s.indexOf('DRHP')).toBeLessThan(s.indexOf('CHITTORGARH'));
      expect(s.indexOf('ADMIN')).toBeLessThan(s.indexOf('DRHP'));
    }
  });
});
