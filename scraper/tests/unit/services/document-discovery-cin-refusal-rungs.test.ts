import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import { join } from 'node:path';
import { readCins, verifyDocumentIdentity } from '../../../src/services/document-identity-binding.js';
import {
  DocumentDiscoveryRunner,
  type DiscoveryIpo,
  type HttpFetcher,
  type HttpResponse,
} from '../../../src/services/document-discovery-runner.js';
import { InMemoryDocumentFetchStateStore } from '../../../src/services/in-memory-document-fetch-state-store.js';
import { NetworkCounter } from '../../../src/utils/network-counter.js';

const FIXTURES = join(__dirname, '../../fixtures/documents');
const fixture = (n: string) => readFileSync(join(FIXTURES, n), 'utf8');

const realisticPdf = (marker = 'A') =>
  Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(marker.repeat(80_000))]);

const html = (body: string, url = 'https://x/page'): HttpResponse => ({
  status: 200,
  contentType: 'text/html; charset=utf-8',
  body: Buffer.from(body),
  url,
});
const json = (body: string, url = 'https://x/api'): HttpResponse => ({
  status: 200,
  contentType: 'application/json',
  body: Buffer.from(body),
  url,
});
const pdf = (body: Buffer, url = 'https://x/doc.pdf'): HttpResponse => ({
  status: 200,
  contentType: 'application/pdf',
  body,
  url,
});

/** Both exchanges answer normally and fully cover the issue. */
const CLEAN_EXCHANGES = {
  IPO_HomePageDetail: json(fixture('bse-ipo-homepage.json')),
  GetMkt_ISSUE_BBS_IPO: json(fixture('bse-skyways-core.json')),
  'ipo-detail': json(fixture('nse-skyways.json')),
};

const done = (docType: string) => ({
  docType,
  state: 'FOUND' as const,
  attempts: 1,
  nextRetryAt: null,
  blockedSinceAt: null,
  filingDate: null,
  extractorVersion: null,
  lastAttemptAt: null,
});

const allBut = (...open: string[]) =>
  [
    'DRHP', 'RHP', 'PRICE_BAND_AD', 'CORRIGENDUM', 'RATIOS_BASIS_ISSUE_PRICE', 'ANCHOR_ALLOCATION_REPORT',
    'ADDENDUM', 'BASIS_OF_ALLOTMENT_AD', 'PROSPECTUS',
  ]
    .filter((t) => !open.includes(t))
    .map(done);

let storeDir: string;
beforeEach(async () => {
  storeDir = await fsp.mkdtemp(join(os.tmpdir(), 'item44-'));
});
afterEach(async () => {
  await fsp.rm(storeDir, { recursive: true, force: true });
});

/**
 * E1680c (P2, identity binding): a SEBI or company-page document whose cover prints another
 * company's CIN is a SETTLED miss, like the verifier rung of E1680b (PR 1956). It used to end the
 * rung as `failed`, which the chain reads as an outage: BLOCKED_ALL, the retry ladder and a P2 page,
 * for bytes that will never change.
 */
const ACME_CIN = 'U12345MH2001PLC123456';
const OTHER_CIN = 'U99999DL1990PLC000001';
const ACME = {
  id: 'ipo-acme',
  companyName: 'Acme Industries Limited',
  symbol: 'ACME',
  segment: 'MAINBOARD',
  bseIpoNo: 7903,
  cin: ACME_CIN,
  openDate: '2026-09-17',
  closeDate: '2026-09-21',
  listingDate: '2026-09-24',
};

const sebiProspectus = (date: string) => ({
  'smid=12': html(
    `<table id="sample_1"><tr><td>${date}</td>` +
      '<td><a href="https://www.sebi.gov.in/filings/public-issues/sep-2026/acme-prospectus_104637.html" ' +
      'title="Acme Industries Limited - Prospectus">Acme Industries Limited - Prospectus</a></td></tr></table>'
  ),
  'acme-prospectus_104637.html': html(
    '<a href="https://www.sebi.gov.in/sebi_data/attachdocs/sep-2026/104637.pdf">Prospectus</a>'
  ),
  'attachdocs/sep-2026/104637.pdf': pdf(realisticPdf('P')),
});

const sebiEmpty = {
  'smid=12': html(fixture('sebi-rhp-listing.html')),
  'HomeAction.do;jsessionid': html('<table id="sample_1"></table>'),
};
const companyPage = {
  ...sebiEmpty,
  'acme.example/investors': html('<a href="https://acme.example/docs/prospectus.pdf">Prospectus</a>'),
  'acme.example/docs/prospectus.pdf': pdf(realisticPdf('C')),
};

function makeRunner(responses: Record<string, HttpResponse>, cover: string) {
  const fetcher: HttpFetcher = async (url) => {
    for (const [needle, response] of Object.entries(responses)) if (url.includes(needle)) return response;
    return { status: 404, contentType: 'text/html', body: Buffer.from('x'), url };
  };
  const documents = {
    rows: [] as { type: string; exchange: string }[],
    async upsertDocument(doc: { type: string; exchange: string }) {
      this.rows.push(doc);
      return { id: 'doc-' + this.rows.length };
    },
  };
  const store = new InMemoryDocumentFetchStateStore();
  const runner = new DocumentDiscoveryRunner({
    fetcher,
    store,
    documents: documents as never,
    counter: new NetworkCounter(),
    now: () => new Date('2026-10-02T06:00:00Z'),
    storeDir,
    sleep: async () => undefined,
    extractCoverText: async () => ({ usable: true, text: cover }),
  });
  return { runner, documents, store };
}

const chain = (attempts: { source: string; outcome: string }[]) =>
  attempts.find((a) => a.source === 'CHAIN' && a.outcome.startsWith('rungs[PROSPECTUS]'))?.outcome ?? '';

describe('E1680c SEBI and company rungs settle a CIN refusal', () => {
  it("SEBI: another company's cover CIN is a settled miss, not an outage", async () => {
    const { runner, documents, store } = makeRunner(
      { ...CLEAN_EXCHANGES, ...sebiProspectus('Sep 22, 2026') },
      `Acme Industries Limited Corporate Identity Number: ${OTHER_CIN}`
    );
    const result = await runner.runIpo({ ...ACME, stage: 'CLOSED' }, allBut('PROSPECTUS') as never);
    expect(documents.rows).toEqual([]);
    expect(chain(result.attempts as never)).toContain('SEBI:refused:identity_cin_mismatch');
    expect(result.blocked).toEqual([]);
    expect(store.all().find((r) => r.docType === 'PROSPECTUS')!.state).not.toBe('BLOCKED_ALL');
  }, 60_000);

  it("company page: another company's cover CIN is a settled miss, not an outage", async () => {
    const { runner, documents, store } = makeRunner(
      { ...CLEAN_EXCHANGES, ...companyPage },
      `Acme Industries Limited Corporate Identity Number: ${OTHER_CIN}`
    );
    const result = await runner.runIpo(
      { ...ACME, stage: 'CLOSED', companyWebsite: 'https://acme.example' } as never,
      allBut('PROSPECTUS') as never
    );
    expect(documents.rows).toEqual([]);
    expect(chain(result.attempts as never)).toContain('COMPANY:refused:identity_cin_mismatch');
    expect(chain(result.attempts as never)).not.toContain('COMPANY:failed:no_usable_link');
    expect(store.all().find((r) => r.docType === 'PROSPECTUS')!.state).not.toBe('BLOCKED_ALL');
  }, 60_000);

  it('company page: a refused link next to a link that will not download stays an outage', async () => {
    const { runner } = makeRunner(
      {
        ...CLEAN_EXCHANGES,
        ...sebiEmpty,
        'acme.example/investors': html(
          '<a href="https://acme.example/docs/prospectus.pdf">Prospectus</a>' +
            '<a href="https://acme.example/docs/prospectus-2.pdf">Prospectus</a>'
        ),
        'acme.example/docs/prospectus.pdf': pdf(realisticPdf('C')),
        'prospectus-2.pdf': { status: 500, contentType: 'text/html', body: Buffer.from('x'), url: 'x' },
      },
      `Acme Industries Limited Corporate Identity Number: ${OTHER_CIN}`
    );
    const result = await runner.runIpo(
      { ...ACME, stage: 'CLOSED', companyWebsite: 'https://acme.example' } as never,
      allBut('PROSPECTUS') as never
    );
    expect(chain(result.attempts as never)).toContain('COMPANY:failed:no_usable_link');
  }, 60_000);
});

/**
 * Real SME RHP covers print the registrar's, lead manager's and others' CINs next to the issuer's.
 * The issuer's own CIN is always among them, so the stored CIN is found and the real document binds;
 * a wrong stored CIN still refuses it. (Reviewer R1963-1: no heuristic that drops "intermediary"
 * CINs, because on these captures it removed none and could only loosen the identity check.)
 */
describe('E1680c real covers that print several CINs', () => {
  const cover = (name: string): string =>
    (JSON.parse(readFileSync(join(__dirname, '../../fixtures/cover-block', `${name}.json`), 'utf8')).pages as [number, string][])
      .map((p) => p[1])
      .join('\n');
  const real = [
    ['dove-soft-sme-rhp', 'U74900MH2011PLC221087'],
    ['rkfal-sme-rhp', 'U18109WB2010PLC144256'],
    ['rkfal-sme-drhp', 'U18109WB2010PLC144256'],
  ] as const;

  for (const [name, cin] of real) {
    it(`${name}: prints several CINs, the issuer's stored CIN still binds and a wrong one refuses`, () => {
      const text = cover(name);
      expect(readCins(text).length).toBeGreaterThan(1);
      expect(verifyDocumentIdentity({ source: 'SEBI', docType: 'RHP', ipo: { cin }, coverText: text })).toEqual({
        verdict: 'bound',
        by: 'cin',
      });
      expect(
        verifyDocumentIdentity({ source: 'SEBI', docType: 'RHP', ipo: { cin: OTHER_CIN }, coverText: text })
      ).toMatchObject({ verdict: 'refused', reason: 'identity_cin_mismatch' });
    });
  }
});
