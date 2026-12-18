import { describe, it, expect } from 'vitest';
import { evaluateWrite } from '@ipodhan/shared/write-path';
import { webClaim, exchangeSiteUrl, withWebRead, CHITTORGARH_REPORT_82_URL } from '../../../src/services/write-source-claims.js';
import { coverWebsiteEvidence } from '../../../src/services/filing-field-evidence.js';

describe('web claims name a real source the write gate accepts (D48)', () => {
  it('a Chittorgarh report 82 date claim carries the report URL and the read time', () => {
    const c = webClaim('CHITTORGARH', CHITTORGARH_REPORT_82_URL, '2026-12-18T10:00:00.000Z');
    const v = evaluateWrite({ door: 'ipo-repository.update:status', source: c.source, fields: { openDate: '2026-12-01' }, provenance: c.provenance });
    expect(v.wouldRefuse).toBe(false);
  });

  it('an exchange price claim passes with the exchange site and a read time', () => {
    const c = webClaim('NSE', exchangeSiteUrl('NSE'), new Date('2026-12-18T10:00:00Z'));
    expect(evaluateWrite({ door: 'x', source: c.source, fields: { currentPrice: '101.00' }, provenance: c.provenance }).wouldRefuse).toBe(false);
  });

  it('without a claim the same write is refused (what the gate saw before)', () => {
    expect(evaluateWrite({ door: 'x', source: 'update()', fields: { openDate: '2026-12-01' } }).wouldRefuse).toBe(true);
  });

  it('a script upsert wrapped in withWebRead carries the page URL', () => {
    const v = withWebRead('https://www.chittorgarh.com/ipo/a/1/', () => evaluateWrite({ door: 'x', source: 'CHITTORGARH', fields: { description: 'x' } }));
    expect(v.wouldRefuse).toBe(false);
  });

  it('a computed rating is no source claim', () => {
    expect(evaluateWrite({ door: 'x', source: 'updateRating', fields: { rating: 4, ratingRationale: 'why' } }).wouldRefuse).toBe(false);
  });

  it('the issuer website read off a cover gets its quote and cover page, or nothing', () => {
    const ev = coverWebsiteEvidence('ACME LTD\nWebsite: www.acme.in\nEmail: a@acme.in', 'https://www.acme.in');
    expect(ev?.page).toBe(1);
    expect(ev?.quote).toContain('acme.in');
    expect(coverWebsiteEvidence('no site printed here', 'https://www.acme.in')).toBeUndefined();
  });
});
