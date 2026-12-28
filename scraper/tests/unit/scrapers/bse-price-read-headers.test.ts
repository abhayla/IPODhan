import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readBsePrice } from '../../../src/scrapers/post-listing-quote.js';

const fixture = (name: string) =>
  JSON.parse(readFileSync(resolve(__dirname, '../../fixtures/post-listing-price', name), 'utf8'));

/** Real answers for BSE SME scrip 545072, each stored with the request headers that got it. */
const captured = fixture('bse-sme-user-agent-2026-12-28.json');
/** Real answer for a delisted scrip (HDFC, 500010): BSE puts "0" in EquityScrips. */
const delisted: string = fixture('delisting-read-shapes-2026-09-26.json').responses['bse:500010'].body;

/** BSE refuses a browser-like User-Agent (at times even with `Origin`); a short one is answered. */
function bseAsItBehaves() {
  const sent: Headers[] = [];
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    sent.push(headers);
    const browserLike = /Chrome\//.test(headers.get('User-Agent') ?? '');
    const answer = browserLike ? captured.fullChromeUserAgent : captured.shortUserAgent;
    return new Response(answer.body, { status: answer.status });
  });
  return sent;
}

const answering = (body: string) => ({ fetchRaw: async () => ({ status: 200, body }) });

/** The captured 200 with BSE's own scrip code replaced. */
function withScripCode(code: string | null | undefined) {
  const body = JSON.parse(captured.shortUserAgent.body);
  body.Cmpname.EquityScrips = code;
  return JSON.stringify(body);
}

afterEach(() => vi.unstubAllGlobals());

describe('the BSE price read is answered', () => {
  it('reads the price of a BSE SME scrip', async () => {
    const sent = bseAsItBehaves();
    const quote = await readBsePrice(captured.scripCode);
    expect(quote).toMatchObject({ kind: 'price', exchange: 'BSE' });
    expect(sent[0].get('Origin')).toBe('https://www.bseindia.com');
  });
});

describe('the BSE answer must be for the scrip that was asked', () => {
  it("refuses another scrip's price", async () => {
    const quote = await readBsePrice('545048', answering(captured.shortUserAgent.body));
    expect(quote).toMatchObject({ kind: 'refused' });
    expect(quote).not.toHaveProperty('price');
  });

  it.each([null, undefined, '', '0'])('refuses a price whose scrip code is %j', async (code) => {
    const quote = await readBsePrice(captured.scripCode, answering(withScripCode(code)));
    expect(quote).toMatchObject({ kind: 'refused' });
  });

  it('still reads a delisted answer, which names the scrip only in its page link', async () => {
    expect(await readBsePrice('500010', answering(delisted))).toMatchObject({ kind: 'delisted' });
  });

  it("does not count another scrip's delisted answer", async () => {
    expect(await readBsePrice('500102', answering(delisted))).toMatchObject({ kind: 'refused' });
  });
});
