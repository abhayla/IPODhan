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

import { vi } from 'vitest';
import { writeDelistingState, writePostListingPrice, writePostListingState } from '../../../src/services/data-persister.js';
import { priceBandClaim } from '../../../src/services/price-band-pass.js';

describe('the live writers pass their claim to the repository', () => {
  it('writeDelistingState names the exchange and instant of the latest strike read', async () => {
    const update = vi.fn().mockResolvedValue({});
    await writeDelistingState({ ipoRepository: { update } as never, ipoId: 'i', delistAt: new Date('2026-12-18T10:00:00Z'),
      next: { strikes: 3, reads: [{ at: '2026-12-17T10:00:00.000Z', exchange: 'BSE', detail: 'a' }, { at: '2026-12-18T10:00:00.000Z', exchange: 'NSE', detail: 'b' }] } });
    const opts = update.mock.calls[0][2];
    expect(opts.door).toBe('ipo-repository.update:status');
    expect(opts.claim).toEqual({ source: 'NSE', provenance: { sourceUrl: 'https://www.nseindia.com/', fetchedAt: '2026-12-18T10:00:00.000Z' } });
  });

  it('writeDelistingState with no strike read sends no claim', async () => {
    const update = vi.fn().mockResolvedValue({});
    await writeDelistingState({ ipoRepository: { update } as never, ipoId: 'i', delistAt: null, next: { strikes: 0, reads: [] } });
    expect(update.mock.calls[0][2].claim).toBeUndefined();
  });

  it('writePostListingPrice claims the exchange with the exchange as-of instant', async () => {
    const updateReportingHolds = vi.fn().mockResolvedValue({ dropped: [] });
    const asOf = new Date('2026-12-18T09:30:00Z');
    await writePostListingPrice({ ipoRepository: { update: vi.fn(), updateReportingHolds } as never, fieldSources: { trackFieldUpdate: vi.fn() } as never,
      sourceTrackingEnabled: false, ipoId: 'i', existing: { currentPrice: null, currentPriceUpdatedAt: null }, price: 101, asOf, source: 'BSE' });
    expect(updateReportingHolds.mock.calls[0][2].claim).toEqual({ source: 'BSE', provenance: { sourceUrl: 'https://www.bseindia.com/', fetchedAt: asOf } });
  });

  it('writePostListingState claims NSE', async () => {
    const update = vi.fn().mockResolvedValue({});
    await writePostListingState({ ipoRepository: { update } as never, ipoId: 'i', patch: { nseSeries: 'EQ' } });
    expect(update.mock.calls[0][2].claim.source).toBe('NSE');
  });

  it('priceBandClaim: one owner -> that exchange; mixed or none -> the Chittorgarh page', () => {
    const page = 'https://www.chittorgarh.com/ipo/a/1/';
    expect(priceBandClaim([{ writeSource: 'NSE' }, { writeSource: 'NSE' }], page, 't').source).toBe('NSE');
    expect(priceBandClaim([{ writeSource: 'NSE' }, { writeSource: 'BSE' }], page, 't')).toEqual({ source: 'CHITTORGARH', provenance: { sourceUrl: page, fetchedAt: 't' } });
    expect(priceBandClaim([{}], page, 't').source).toBe('CHITTORGARH');
  });
});
