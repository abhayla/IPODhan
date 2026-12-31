import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { mapBSESubscription } from '../../../src/scrapers/bse-api-scraper.js';
import { transformActiveCategorySubscription } from '../../../src/scrapers/nse-subscription-parser.js';
import { createSubscriptionSnapshot } from '../../../src/services/data-persister.js';
import { validateSubscriptionData } from '../../../src/utils/validators.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures');
const load = (f: string) => JSON.parse(readFileSync(join(FIXTURES, f), 'utf-8'));
const bse = (name: string) => load(`bse/bse-subscription-${name}-2026-12-23.json`).table2;

afterEach(() => vi.useRealTimers());

/** E-sub-detail: every category keeps the shares offered and bid, exactly as the exchange prints them. */
describe('subscription category detail (BSE, real captures)', () => {
  it('keeps every Krishna category equal to the exchange rows', () => {
    expect(mapBSESubscription(bse('krishna-8163'), 'Krishna Buildspace Limited')).toEqual({
      ipoCompanyName: 'Krishna Buildspace Limited',
      timestamp: '2026-12-22T11:30:00.000Z',
      exchangeTimed: true,
      qibSubscription: 0.4642, qibSharesOffered: 1980000, qibSharesBid: 919160,
      niiSubscription: 0.1589, niiSharesOffered: 1485000, niiSharesBid: 235950,
      bNIISubscription: 0.2237, bNiiSharesOffered: 990000, bNiiSharesBid: 221430,
      sNIISubscription: 0.0293, sNiiSharesOffered: 495000, sNiiSharesBid: 14520,
      retailSubscription: 0.1708, retailSharesOffered: 3465000, retailSharesBid: 591690,
      totalSubscription: 0.2521, sharesOffered: 6930000, totalSharesBid: 1746800,
      // No employee row: BSE prints "0" bid with no shares offered and no multiple.
    });
  });

  it('keeps a real 0.00x QIB and the Sagar employee category', () => {
    const sub = mapBSESubscription(bse('sagar-8165'), 'Sagar');
    expect(sub).toMatchObject({
      qibSubscription: 0, qibSharesOffered: 112598278, qibSharesBid: 0,
      bNIISubscription: 0.0209, bNiiSharesOffered: 36637096, bNiiSharesBid: 766071,
      sNIISubscription: 0.0595, sNiiSharesOffered: 18318547, sNiiSharesBid: 1089360,
      employeeSubscription: 0.7968, employeeSharesOffered: 267857, employeeSharesBid: 213435,
      totalSubscription: 0.0404, sharesOffered: 204458873, totalSharesBid: 8266743,
    });
  });

  it('leaves a missing row blank instead of filling zero', () => {
    const rows = bse('krishna-8163').filter((r: any) => !['1', '2.2'].includes(r.SRNo));
    const sub = mapBSESubscription(rows, 'Krishna Buildspace Limited')!;
    expect(sub.qibSubscription).toBeUndefined();
    expect(sub.qibSharesBid).toBeUndefined();
    expect(sub.sNIISubscription).toBeUndefined();
    expect(sub.niiSharesBid).toBe(235950);
    expect(validateSubscriptionData(sub).success).toBe(true);
  });

  it('marks a reading that carries no exchange time', () => {
    const rows = bse('krishna-8163').map((r: any) => ({ ...r, Maxdt: '' }));
    expect(mapBSESubscription(rows, 'Krishna Buildspace Limited')!.exchangeTimed).toBeUndefined();
  });

  it('returns no snapshot when there is no Total row', () => {
    const rows = bse('krishna-8163').filter((r: any) => r.col2 !== 'Total');
    expect(mapBSESubscription(rows, 'Krishna Buildspace Limited')).toBeNull();
  });
});

describe('subscription category detail (NSE, saved capture)', () => {
  const augmont = () =>
    transformActiveCategorySubscription(load('nse/ipo-active-category-AUGMONT.live-2026-08-22.json'), 'AUGMONT', 'Augmont')!;

  it('keeps offered and bid shares for every category', () => {
    expect(augmont()).toMatchObject({
      qibSharesOffered: 2189333, qibSharesBid: 3847557,
      niiSharesOffered: 1642000, niiSharesBid: 6525835,
      bNiiSharesOffered: 1094667, bNiiSharesBid: 3339991,
      sNiiSharesOffered: 547333, sNiiSharesBid: 3185844,
      retailSharesOffered: 3831333, retailSharesBid: 10694454,
      employeeSharesOffered: 53333, employeeSharesBid: 75183,
      sharesOffered: 7715999, totalSharesBid: 21143029,
    });
  });

  it("stamps the exchange's own update time (IST), not the fetch time", () => {
    expect(augmont().timestamp).toBe('2026-08-21T11:30:00.000Z');
  });

  it('leaves a missing category blank instead of 0', () => {
    const payload = load('nse/ipo-active-category-AUGMONT.live-2026-08-22.json');
    payload.dataList = payload.dataList.filter((r: any) => r.srNo !== '1');
    const sub = transformActiveCategorySubscription(payload, 'AUGMONT', 'Augmont')!;
    expect(sub.qibSubscription).toBeUndefined();
  });
});

describe('subscription category detail reaches the stored row', () => {
  it('writes the category counts and stores a blank category as null, not 0', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
    const written: any[] = [];
    const repo = {
      findLatest: async () => null,
      findIssueContext: async () => null,
      createSnapshot: async (data: any) => {
        written.push(data);
        return { id: 'snap-1' };
      },
    };
    const rows = bse('krishna-8163').filter((r: any) => r.SRNo !== '1');
    const sub = mapBSESubscription(rows, 'Krishna Buildspace Limited')!;

    await createSubscriptionSnapshot(repo as any, 'ipo-1', sub, { source: 'BSE' });

    expect(written[0]).toMatchObject({
      niiSharesOffered: 1485000, niiSharesBid: 235950,
      bNiiSharesOffered: 990000, bNiiSharesBid: 221430,
      sNiiSharesOffered: 495000, sNiiSharesBid: 14520,
      retailSharesOffered: 3465000, retailSharesBid: 591690,
      sharesOffered: 6930000, totalSharesBid: 1746800,
    });
    expect(written[0].qibSubscription).toBeUndefined();
    expect(written[0].qibSharesBid).toBeUndefined();
  });
});
