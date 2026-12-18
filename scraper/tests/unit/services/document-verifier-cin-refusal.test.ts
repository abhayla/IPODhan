import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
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
import { dueDocTypesForStage } from '../../../src/services/document-state-machine.js';
import { NetworkCounter } from '../../../src/utils/network-counter.js';

/**
 * E1680b (P2, identity binding): a verifier-linked document whose cover prints another company's
 * CIN is a SETTLED miss. It used to end the rung as `corrected_link_failed`, which the chain reads
 * as an outage: BLOCKED_ALL, the retry ladder and a P2 page, for bytes that will never change.
 *
 * Both covers are REAL captures: Dove Soft's RHP (CIN U74900MH2011PLC221087, captured 2026-10-02)
 * and Adisoft's Prospectus (CIN U31108PN2013PLC146157, captured 2026-04-28).
 */

const COVERS = join(__dirname, '../../fixtures/chittorgarh-untyped-covers');
const DOVE_COVER = readFileSync(join(COVERS, 'dove-soft-rhp.cover.txt'), 'utf8');
const ADISOFT_COVER = readFileSync(join(COVERS, 'adisoft-997.cover.txt'), 'utf8');
const DOVE_CIN = 'U74900MH2011PLC221087';
const ADISOFT_CIN = 'U31108PN2013PLC146157';
const SEBI_LISTING = readFileSync(join(__dirname, '../../fixtures/documents/sebi-rhp-listing.html'), 'utf8');

const res = (status: number, contentType: string, body: Buffer | string): HttpResponse => ({
  status,
  contentType,
  body: Buffer.from(body),
  url: 'x',
});
const bigPdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('P'.repeat(80_000))]);

const BASE_IPO: DiscoveryIpo = {
  id: 'ipo-dove',
  companyName: 'Dove Soft Limited',
  symbol: 'DOVE',
  segment: 'MAINBOARD',
  stage: 'CLOSED',
  bseIpoNo: 7916,
  verifierUrl: 'https://www.chittorgarh.com/ipo/dove-soft/1/',
};

const dueOnlyProspectus = dueDocTypesForStage('CLOSED')
  .filter((docType) => docType !== 'PROSPECTUS')
  .map((docType) => ({
    docType,
    state: 'FOUND' as const,
    attempts: 1,
    nextRetryAt: null,
    blockedSinceAt: null,
    filingDate: null,
    extractorVersion: null,
    lastAttemptAt: null,
  }));

let storeDir: string;
beforeEach(async () => {
  storeDir = await fsp.mkdtemp(join(os.tmpdir(), 'e1680b-'));
});
afterEach(async () => {
  await fsp.rm(storeDir, { recursive: true, force: true });
});

function makeRunner(cover: string, extraLink = false) {
  const responses: Record<string, HttpResponse> = {
    IPO_HomePageDetail: res(200, 'text/html', '{"Table":[]}'),
    GetMkt_ISSUE_BBS_IPO: res(200, 'application/json', JSON.stringify({ IPONO_0: [{ IPO_NO: '7916' }] })),
    'ipo-detail': res(200, 'application/json', JSON.stringify({ issueInfo: { dataList: [] } })),
    'smid=12': res(200, 'text/html', SEBI_LISTING),
    'HomeAction.do;jsessionid': res(200, 'text/html', '<table id="sample_1"></table>'),
    chittorgarh: res(
      200,
      'text/html',
      '<a href="https://listing.bseindia.com/Download/Prospectus_Linked.pdf">Prospectus</a>' +
        (extraLink ? '<a href="https://listing.bseindia.com/Download/Prospectus_Dead.pdf">Prospectus</a>' : '')
    ),
    ...(extraLink ? { 'Prospectus_Dead.pdf': res(500, 'text/html', 'x') } : {}),
    'Prospectus_Linked.pdf': res(200, 'application/pdf', bigPdf),
  };
  const fetcher: HttpFetcher = async (url) => {
    for (const [needle, response] of Object.entries(responses)) if (url.includes(needle)) return response;
    return res(404, 'text/html', 'x');
  };
  const store = new InMemoryDocumentFetchStateStore();
  const documents = {
    rows: [] as { type: string; url: string }[],
    async upsertDocument(doc: { type: string; url: string }) {
      this.rows.push(doc);
      return { id: `doc-${this.rows.length}` };
    },
  };
  const runner = new DocumentDiscoveryRunner({
    fetcher,
    store,
    documents: documents as never,
    counter: new NetworkCounter(),
    now: () => new Date('2026-10-05T06:00:00Z'),
    storeDir,
    sleep: async () => undefined,
    extractCoverText: async () => ({ usable: true, text: cover }),
  });
  return { runner, store, documents };
}

const chain = (attempts: { source: string; outcome: string }[]) =>
  attempts.find((a) => a.source === 'CHAIN' && a.outcome.startsWith('rungs[PROSPECTUS]'))?.outcome ?? '';

describe('E1680b verifier link refused on CIN', () => {
  it("a real Dove Soft cover on an IPO whose CIN is Adisoft's is a settled miss, not an outage", async () => {
    const { runner, store, documents } = makeRunner(DOVE_COVER);
    const result = await runner.runIpo({ ...BASE_IPO, cin: ADISOFT_CIN }, dueOnlyProspectus as never);

    expect(documents.rows).toEqual([]);
    expect(chain(result.attempts as never)).toContain('VERIFIER:refused:identity_cin_mismatch');
    expect(chain(result.attempts as never)).not.toContain('corrected_link_failed');
    expect(result.blocked).toEqual([]);
    expect(store.all().find((r) => r.docType === 'PROSPECTUS')!.state).not.toBe('BLOCKED_ALL');
  }, 60_000);

  it("the same link on the IPO that owns the cover (CIN match) is still stored (control)", async () => {
    const { runner, documents } = makeRunner(DOVE_COVER);
    const result = await runner.runIpo({ ...BASE_IPO, cin: DOVE_CIN }, dueOnlyProspectus as never);

    expect(documents.rows.map((d) => d.type)).toEqual(['PROSPECTUS']);
    expect(chain(result.attempts as never)).toContain('VERIFIER:found_via_corrected_link');
  }, 60_000);

  it("a real Adisoft cover on a same-name IPO that stores Dove Soft's CIN is refused the same way (second real cover)", async () => {
    const { runner, store } = makeRunner(ADISOFT_COVER);
    const result = await runner.runIpo({ ...BASE_IPO, companyName: 'Adisoft Technologies Limited', cin: DOVE_CIN }, dueOnlyProspectus as never);

    expect(chain(result.attempts as never)).toContain('VERIFIER:refused:identity_cin_mismatch');
    expect(store.all().find((r) => r.docType === 'PROSPECTUS')!.state).not.toBe('BLOCKED_ALL');
  }, 60_000);

  it('a CIN-refused link next to a link that fails to download is still a failed rung (outage stays an outage)', async () => {
    const { runner } = makeRunner(DOVE_COVER, true);
    const result = await runner.runIpo({ ...BASE_IPO, cin: ADISOFT_CIN }, dueOnlyProspectus as never);

    expect(chain(result.attempts as never)).toContain('VERIFIER:failed:corrected_link_failed');
  }, 60_000);
});
