// implements: OD-344 — one linked document goes through the runner's own verify, bind and store path.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import { join } from 'node:path';
import { DocumentDiscoveryRunner, type DiscoveryIpo, type HttpResponse } from '../../../src/services/document-discovery-runner.js';
import { InMemoryDocumentFetchStateStore } from '../../../src/services/in-memory-document-fetch-state-store.js';
import { fetchOutcomeFromAttempts, linkSource } from '../../../src/services/linked-final-doc-backfill.js';
import { NetworkCounter } from '../../../src/utils/network-counter.js';

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('A'.repeat(80_000))]);
const IPO: DiscoveryIpo = {
  id: 'ipo-acme',
  companyName: 'Acme Widgets Limited',
  symbol: 'ACME',
  segment: 'SME',
  stage: 'LISTED',
  openDate: '2026-02-02',
  closeDate: '2026-02-04',
  listingDate: '2026-02-09',
};

let storeDir: string;
beforeEach(async () => {
  storeDir = await fsp.mkdtemp(join(os.tmpdir(), 'linked-doc-'));
});
afterEach(async () => {
  await fsp.rm(storeDir, { recursive: true, force: true });
});

async function fetchLink(url: string, response: Partial<HttpResponse>, cover: string | null) {
  const rows: Array<{ url: string; sha256?: string | null }> = [];
  const runner = new DocumentDiscoveryRunner({
    fetcher: async () => ({ status: 200, contentType: 'application/pdf', body: PDF, url, ...response }),
    store: new InMemoryDocumentFetchStateStore(),
    documents: {
      async upsertDocument(doc: { url: string; sha256?: string | null }) {
        rows.push(doc);
        return { id: 'doc-1' };
      },
    } as never,
    counter: new NetworkCounter(),
    storeDir,
    extractCoverText: async () => (cover === null ? { usable: false, reason: 'no_text_layer' } : { usable: true, text: cover }) as never,
    ocrCoverText: async () => null,
  });
  const { attempts } = await runner.fetchLinkedDocument(IPO, {
    url,
    type: 'PROSPECTUS',
    source: linkSource({ url }),
    title: IPO.companyName,
  });
  return { rows, outcome: fetchOutcomeFromAttempts(attempts) };
}

describe('fetchLinkedDocument', () => {
  const exchange = 'https://nsearchives.nseindia.com/content/ipo/PROS_20260201.pdf';

  it('stores the file and writes its hash on the row that holds the link', async () => {
    const { rows } = await fetchLink(exchange, {}, 'ACME WIDGETS LIMITED PROSPECTUS');
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toBe(exchange);
    expect(rows[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await fsp.readdir(storeDir, { recursive: true })).not.toHaveLength(0);
  }, 60_000);

  it('stores nothing when the cover is a scan and OCR cannot run, so no company check happened', async () => {
    const { rows, outcome } = await fetchLink(exchange, {}, null);
    expect(rows).toHaveLength(0);
    expect(outcome).toBe('unreachable');
  });

  it('calls a 404 a dead link and stores nothing', async () => {
    const { rows, outcome } = await fetchLink(exchange, { status: 404, contentType: 'text/html', body: Buffer.from('x') }, '');
    expect(rows).toHaveLength(0);
    expect(outcome).toBe('link_dead');
  });

  it("refuses another company's prospectus", async () => {
    const { rows, outcome } = await fetchLink(exchange, {}, 'PROSPECTUS Madhur Knit Crafts Limited');
    expect(rows).toHaveLength(0);
    expect(outcome).toBe('refused');
  });

  it('refuses a company-hosted prospectus that neither CIN nor date binds to this IPO', async () => {
    const { rows, outcome } = await fetchLink('https://acme.example/pros.pdf', {}, 'ACME WIDGETS LIMITED PROSPECTUS');
    expect(rows).toHaveLength(0);
    expect(outcome).toBe('refused');
  });
});
