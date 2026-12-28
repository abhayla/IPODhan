import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readBsePrice } from '../../../src/scrapers/post-listing-quote.js';
import { fetchBseScripMaster } from '../../../src/scrapers/bse-scrip-master.js';

/**
 * api.bseindia.com refuses (403 Access Denied) a request that carries no `Origin` of its own site.
 * Both answers below are the real ones, captured 2026-12-28 for a BSE SME scrip.
 */
const captured = JSON.parse(
  readFileSync(resolve(__dirname, '../../fixtures/post-listing-price/bse-sme-origin-2026-12-28.json'), 'utf8'),
);

function bseAsItBehaves(okBody: string) {
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    const origin = new Headers(init?.headers).get('Origin');
    const answer = origin === 'https://www.bseindia.com' ? { status: 200, body: okBody } : captured.withoutOrigin;
    return new Response(answer.body, { status: answer.status });
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('BSE requests carry the Origin header BSE requires', () => {
  it('reads the price of a BSE SME scrip', async () => {
    bseAsItBehaves(captured.withOrigin.body);
    const quote = await readBsePrice(captured.scripCode);
    expect(quote).toMatchObject({ kind: 'price', exchange: 'BSE', price: 102.6, asOfText: '28 Dec 26 | 12:41' });
  });

  it('reads the active scrip list the scrip code comes from', async () => {
    bseAsItBehaves(JSON.stringify(captured.scripListRows));
    const master = await fetchBseScripMaster();
    expect(master.byIsin.get('INE2WC201013')?.scripCode).toBe('545072');
  });
});
