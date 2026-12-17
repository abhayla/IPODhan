import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import { join } from 'node:path';
import {
  DocumentDiscoveryRunner,
  type DiscoveryIpo,
  type HttpFetcher,
  type HttpResponse,
} from '../../../src/services/document-discovery-runner.js';
import { InMemoryDocumentFetchStateStore } from '../../../src/services/in-memory-document-fetch-state-store.js';
import { NetworkCounter } from '../../../src/utils/network-counter.js';

/**
 * E1680: the verifier rung follows exchange links from the IPO's stored Chittorgarh page. Nothing proved the
 * page is about THIS company, and exchange documents were never identity-checked, so a wrong stored page
 * could store another company's filing. Now such a document is refused when its cover CIN is another
 * company's (same decision as the SEBI/COMPANY rungs, document-identity-binding.ts).
 * Cover fixtures mirror the Kanohar / Glass Wall case (wrong-document-contamination).
 */
const KANOHAR_CIN = 'U31909UP1972PLC003635';
const GLASS_WALL_CIN = 'U74999MH2010PLC207187';
const PDF_URL = 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/price-band-advertisement.pdf';

const res = (body: Buffer | string, contentType: string, url: string): HttpResponse => ({
  status: 200,
  contentType,
  body: Buffer.from(body),
  url,
});
const realisticPdf = () => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('A'.repeat(80_000))]);

const IPO: DiscoveryIpo = {
  id: 'ipo-kanohar',
  companyName: 'Kanohar Packaging Limited',
  symbol: 'KANOHAR',
  segment: 'SME',
  stage: 'OPEN',
  cin: KANOHAR_CIN,
  openDate: '2026-12-10',
  closeDate: '2026-12-12',
  listingDate: '2026-12-17',
  verifierUrl: 'https://www.chittorgarh.com/ipo/kanohar-packaging-ipo/9999/',
} as DiscoveryIpo;

let storeDir: string;
beforeEach(async () => {
  storeDir = await fsp.mkdtemp(join(os.tmpdir(), 'e1680-'));
});
afterEach(async () => {
  await fsp.rm(storeDir, { recursive: true, force: true });
});

function run(coverCin: string | null) {
  const fetcher: HttpFetcher = async (url) => {
    if (url.includes('chittorgarh.com')) {
      return res(`<html><a href="${PDF_URL}">Price Band Advertisement</a></html>`, 'text/html', url);
    }
    if (url === PDF_URL) return res(realisticPdf(), 'application/pdf', url);
    return { status: 404, contentType: 'text/html', body: Buffer.from('x'), url };
  };
  const rows: { type: string; exchange: string }[] = [];
  const runner = new DocumentDiscoveryRunner({
    fetcher,
    store: new InMemoryDocumentFetchStateStore(),
    documents: {
      async upsertDocument(d: { type: string; exchange: string }) {
        rows.push(d);
        return { id: 'doc-' + rows.length };
      },
    } as never,
    counter: new NetworkCounter(),
    now: () => new Date('2026-12-11T06:00:00Z'),
    storeDir,
    sleep: async () => undefined,
    extractCoverText: async () => ({
      usable: true,
      text: `Kanohar Packaging Limited Price Band Advertisement ${coverCin ? `Corporate Identity Number: ${coverCin}` : ''}`,
    }),
  });
  return { runner, rows };
}

const outcomes = (r: { attempts: { source: string; outcome: string }[] }) =>
  r.attempts.map((a) => `${a.source}:${a.outcome}`).join(' | ');

describe('verifier rung binds exchange documents to the IPO by cover CIN (E1680)', () => {
  it('refuses a document whose cover CIN is another company (wrong stored page)', async () => {
    const { runner, rows } = run(GLASS_WALL_CIN);
    const result = await runner.runIpo(IPO, [] as never);
    expect(rows.filter((r) => r.type === 'PRICE_BAND_AD')).toEqual([]);
    expect(result.found).not.toContain('PRICE_BAND_AD');
    expect(outcomes(result as never)).toContain('identity_cin_mismatch');
  }, 60_000);

  it('still stores the document when the cover CIN is the IPO\'s own', async () => {
    const { runner, rows } = run(KANOHAR_CIN);
    const result = await runner.runIpo(IPO, [] as never);
    expect(result.found).toContain('PRICE_BAND_AD');
    expect(rows.some((r) => r.type === 'PRICE_BAND_AD')).toBe(true);
  }, 60_000);

  it('does not lose a document that prints no CIN (nothing to contradict)', async () => {
    const { runner, rows } = run(null);
    const result = await runner.runIpo(IPO, [] as never);
    expect(result.found).toContain('PRICE_BAND_AD');
    expect(rows.some((r) => r.type === 'PRICE_BAND_AD')).toBe(true);
  }, 60_000);
});
