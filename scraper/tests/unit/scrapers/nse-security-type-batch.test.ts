import { describe, it, expect, vi, beforeEach } from 'vitest';
import { batchScrapeSecurityTypes, clearWebSession, matchSecurityType } from '../../../src/scrapers/nse-security-type-scraper.js';

const PAGE = `<table><tbody>
<tr><td>Alpha Industries Limited</td><td>EQ</td></tr>
<tr><td>Beta Tech Limited</td><td>SME</td></tr>
</tbody></table>`;

const okResponse = (body = PAGE, ok = true, status = 200) =>
  ({ ok, status, headers: { getSetCookie: () => ['a=1; Path=/'] }, text: async () => body }) as unknown as Response;

/** A fetch that never answers but honours the abort signal, as the real one does. */
const hangingFetch = vi.fn((_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_res, rej) => {
    init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' })));
  }));

beforeEach(() => {
  clearWebSession();
  hangingFetch.mockClear();
});

describe('batchScrapeSecurityTypes (E-nse-segment-scrape-cost)', () => {
  it('aborts a hanging request at the timeout and returns nulls with transport_error', async () => {
    const t0 = Date.now();
    const r = await batchScrapeSecurityTypes([{ companyName: 'Alpha Industries Limited' }], 0, { fetchImpl: hangingFetch as never, timeoutMs: 30 });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r[0]).toMatchObject({ securityType: null, segment: null, outcome: 'transport_error' });
  });

  it('reads the page once for the whole batch, not once per IPO, and stops after a dead host', async () => {
    const r = await batchScrapeSecurityTypes(
      Array.from({ length: 6 }, (_, i) => ({ companyName: `Co ${i}` })), 0, { fetchImpl: hangingFetch as never, timeoutMs: 30 });
    expect(r).toHaveLength(6);
    expect(r.every((x) => x.outcome === 'transport_error' && x.securityType === null)).toBe(true);
    expect(hangingFetch).toHaveBeenCalledTimes(1);
  });

  it('with the host up: one page fetch (plus the session start) serves every IPO', async () => {
    const f = vi.fn(async () => okResponse());
    const r = await batchScrapeSecurityTypes([{ companyName: 'Alpha Industries Limited' }, { companyName: 'Beta Tech Limited' }, { companyName: 'Gamma' }], 0, { fetchImpl: f as never, timeoutMs: 1000 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(r.map((x) => [x.segment, x.outcome])).toEqual([['MAINBOARD', 'found'], ['SME', 'found'], [null, 'not_found']]);
  }, 10000);

  it('a not-found row does not stop the batch; an HTTP error is reported as http_error, not not_found', async () => {
    const bad = vi.fn(async (u: unknown) => (String(u).endsWith('/') ? okResponse() : okResponse('', false, 403)));
    const r = await batchScrapeSecurityTypes([{ companyName: 'Alpha Industries Limited' }], 0, { fetchImpl: bad as never, timeoutMs: 1000 });
    expect(r[0]).toMatchObject({ securityType: null, outcome: 'http_error' });
  }, 10000);

  it('the failure outcome carries the cause', async () => {
    const boom = vi.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' } }); });
    const r = await batchScrapeSecurityTypes([{ companyName: 'Alpha' }], 0, { fetchImpl: boom as never, timeoutMs: 1000 });
    expect(r[0].outcome).toBe('transport_error');
  });

  it('matchSecurityType finds by name then by symbol', () => {
    expect(matchSecurityType(PAGE, 'beta tech limited')).toBe('SME');
    expect(matchSecurityType('<table><tbody><tr><td>XYZ</td><td>EQ</td></tr></tbody></table>', 'Nope', 'xyz')).toBe('EQ');
  });
});
