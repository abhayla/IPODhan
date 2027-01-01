import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fsp from 'node:fs/promises';
import { readFileSync } from 'node:fs';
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
import { extractThirdPartyCopyLinks, extractVerifierLinks } from '../../../src/services/company-host-source.js';
import { compareDocumentsForField, noteThirdPartyCopy } from '../../../config/document-field-order.mjs';

/**
 * OD-375: when no exchange, SEBI or company-site step gives the final offer document, the copy linked on the
 * IPO's own Chittorgarh page is stored as a stand-in. It must prove it is this company's document, it never
 * closes the search for the official copy, and it is never fetched twice. Class: any IPO whose only linked
 * prospectus is Chittorgarh's own copy (measured: Utazzo Services, BSE SME, 26 Dec 2026).
 */
const COPY = 'https://www.chittorgarh.net/reports/ipo_notes/utazzo_final_prospectus_.pdf';
const DRAFT = 'https://www.bsesme.com/download/1/Utazzo_DP.zip';
const PAGE = 'https://www.chittorgarh.com/ipo/utazzo-services-ipo/2900/';
/** Chittorgarh prints the link in its embedded page data, not as an anchor (real page, 26 Dec 2026). */
const PAGE_HTML = `<html><script>self.__next_f.push([1,"{\\"final_prospectus\\":\\"${COPY}\\",\\"prospectus_rhp\\":\\"\\"}"])</script></html>`;

const res = (body: Buffer | string, contentType: string, url: string): HttpResponse => ({
  status: 200,
  contentType,
  body: Buffer.from(body),
  url,
});
const pdf = () => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('A'.repeat(80_000))]);

const IPO: DiscoveryIpo = {
  id: 'ipo-utazzo',
  companyName: 'Utazzo Services Limited',
  symbol: null,
  segment: 'SME',
  stage: 'PRE_OPEN',
  cin: null,
  openDate: '2026-12-28',
  closeDate: '2026-12-30',
  listingExchanges: ['BSE'],
  issue: { isFixedPrice: true },
  verifierUrl: PAGE,
} as DiscoveryIpo;

// As the PDF text layer prints it: the superscript ordinal comes out apart from the day.
const OWN_COVER = 'Please scan this QR code to view the\nProspectus & Abridged Prospectus\nPROSPECTUS\nDated: 21 st December, 2026\n100% Fixed Price Issue\nUTAZZO SERVICES LIMITED\nCorporate Identity Number: U63040DL2012PLC232652';

let storeDir: string;
beforeEach(async () => {
  storeDir = await fsp.mkdtemp(join(os.tmpdir(), 'od375-'));
});
afterEach(async () => {
  await fsp.rm(storeDir, { recursive: true, force: true });
});

function run(cover: string, held: { url: string; sha256?: string }[] = []) {
  const requested: string[] = [];
  const fetcher: HttpFetcher = async (url) => {
    requested.push(url);
    if (url === PAGE) return res(PAGE_HTML, 'text/html', url);
    if (url === COPY) return res(pdf(), 'application/pdf', url);
    return { status: 404, contentType: 'text/html', body: Buffer.from('x'), url };
  };
  const rows: { type: string; url: string; exchange: string }[] = [];
  const store = new InMemoryDocumentFetchStateStore();
  const runner = new DocumentDiscoveryRunner({
    fetcher,
    store,
    documents: {
      async upsertDocument(d: { type: string; url: string; exchange: string }) {
        rows.push(d);
        return { id: 'doc-' + rows.length };
      },
      async findByIPO() {
        return held;
      },
    } as never,
    counter: new NetworkCounter(),
    now: () => new Date('2026-12-26T06:00:00Z'),
    storeDir,
    sleep: async () => undefined,
    extractCoverText: async () => ({ usable: true, text: cover }),
  });
  return { runner, store, rows, requested };
}

const log = (r: unknown) =>
  (r as { attempts: { source: string; outcome: string }[] }).attempts.map((a) => `${a.source}:${a.outcome}`).join(' | ');

describe('third-party hosted copy of the final prospectus (OD-375)', () => {
  it.each(['DRAFT PROSPECTUS', 'RED HERRING PROSPECTUS'])('refuses a %s offered as the final prospectus', async (title) => {
    const { runner, rows } = run(OWN_COVER.replace('\nPROSPECTUS\n', `\n${title}\n`));
    await runner.runIpo(IPO, [] as never);
    expect(rows.filter((r) => r.type === 'PROSPECTUS')).toEqual([]);
  }, 60_000);

  it('takes a single PDF only, never a zip', () => {
    const html = '<a href="https://www.chittorgarh.net/reports/x_rhp.zip">RHP</a>';
    expect(extractThirdPartyCopyLinks(html, PAGE)).toEqual([]);
  });

  it('loses to an official final document whatever the dates, and still beats an official draft', () => {
    noteThirdPartyCopy('copy-1');
    const copy = { docType: 'PROSPECTUS', documentId: 'copy-1', filingDate: '2026-12-21' };
    for (const order of ['PRICE', 'POST_ISSUE'] as const) {
      for (const docType of ['PROSPECTUS', 'RHP']) {
        const official = { docType, documentId: 'official-1', filingDate: '2026-12-01' };
        expect(compareDocumentsForField(copy, official, order).outranks).toBe(true);
        expect(compareDocumentsForField(official, copy, order).outranks).toBe(false);
      }
      expect(compareDocumentsForField({ docType: 'DRHP', documentId: 'draft-1' }, copy, order).outranks).toBe(true);
    }
  });

  it('stores the IPO own prospectus and keeps looking for the official one', async () => {
    const { runner, store, rows } = run(OWN_COVER);
    const result = await runner.runIpo(IPO, [] as never);
    expect(rows.map((r) => [r.type, r.url, r.exchange])).toEqual([['PROSPECTUS', COPY, 'BSE']]);
    expect(result.found).not.toContain('PROSPECTUS');
    const state = (await store.listForIpo(IPO.id)).find((r) => r.docType === 'PROSPECTUS');
    expect(state?.state).not.toBe('FOUND');
  }, 60_000);

  it('refuses another company file and records why', async () => {
    const { runner, rows } = run('PROSPECTUS\nDated: 21st December, 2026\nGLASS WALL SYSTEMS (INDIA) LIMITED');
    const result = await runner.runIpo(IPO, [] as never);
    expect(rows).toEqual([]);
    expect(log(result)).toContain('wrong_company');
  }, 60_000);

  it('refuses its own name with a date that does not fit the IPO', async () => {
    const { runner, rows } = run('PROSPECTUS\nDated: 3rd March, 2024\nUTAZZO SERVICES LIMITED');
    const result = await runner.runIpo(IPO, [] as never);
    expect(rows).toEqual([]);
    expect(log(result)).toContain('identity_date_outside_window');
  }, 60_000);

  it('does not download a copy it already holds', async () => {
    const { runner, rows, requested } = run(OWN_COVER, [{ url: COPY, sha256: 'a'.repeat(64) }]);
    await runner.runIpo(IPO, [] as never);
    expect(rows).toEqual([]);
    expect(requested).not.toContain(COPY);
  }, 60_000);

  it('never takes a draft or any other document from the third-party host', async () => {
    const { runner, rows } = run(OWN_COVER);
    await runner.runIpo(IPO, [] as never);
    expect(rows.every((r) => r.type === 'PROSPECTUS' && r.url !== DRAFT)).toBe(true);
  }, 60_000);
});

/**
 * Row E-nexa-documents-missing: an official document can be linked ONLY in the page's embedded data. The
 * verifier read anchors alone, so Nexa Defence's NSE draft was never found. Class: any IPO, every segment.
 */
describe('official links in the Chittorgarh page data (verifier)', () => {
  const page = (fields: Record<string, string>, anchors = '') =>
    `<html>${anchors}<script>self.__next_f.push([1,${JSON.stringify(JSON.stringify(fields).replace(/&/g, '\\u0026'))}])</script></html>`;
  const links = (html: string, tried: string[] = []) =>
    extractVerifierLinks(html, PAGE, tried).map((l) => [l.docType, l.url]);

  it.each([
    ['mainboard', 'prospectus_rhp', 'RHP', 'https://nsearchives.nseindia.com/content/ipo/RHP_VNL.zip'],
    ['NSE SME', 'prospectus_drhp', 'DRHP', 'https://nsearchives.nseindia.com/emerge/corporates/content/DRHP_NEXA.pdf'],
    ['BSE SME', 'final_prospectus', 'PROSPECTUS', 'https://www.bsesme.com/download/1/SME_IPO%20Prospectus_HRIL.pdf'],
  ])('%s: a link only in %s is returned as %s', (_segment, field, docType, url) => {
    expect(links(page({ [field]: url }))).toEqual([[docType, url]]);
  });

  it('decodes an escaped ampersand in the address', () => {
    const url = 'https://www.bseindia.com/downloads/ipo/RHP&GID_Kwick_260820260911.zip';
    expect(links(page({ prospectus_rhp: url }))).toEqual([['RHP', url]]);
  });

  it('never returns a chittorgarh or other untrusted address', () => {
    expect(
      links(page({ prospectus_rhp: COPY, prospectus_drhp: 'https://dovesoft.io/images/investor/DRHP.pdf' }))
    ).toEqual([]);
  });

  it.each([
    ['empty', ''],
    ['not an address', 'coming soon'],
    ['cut off', 'https://'],
    ['a web page, not a file', 'https://www.sebi.gov.in/filings/public-issues/x_1.html'],
    ['an abridged summary', 'https://www.bsesme.com/download/1/Abridged_Prospectus_X.pdf'],
  ])('returns nothing for a field that is %s', (_name, value) => {
    expect(links(page({ prospectus_drhp: value }))).toEqual([]);
  });

  it('returns a link once when it is both an anchor and page data, and skips a tried one', () => {
    const url = 'https://nsearchives.nseindia.com/content/ipo/RHP_VNL.zip';
    const html = page({ prospectus_rhp: url }, `<a href="${url}">RHP</a>`);
    expect(links(html)).toEqual([['RHP', url]]);
    expect(links(html, [url])).toEqual([]);
  });

  it('reads the links of a real page', () => {
    const html = readFileSync(
      new URL('../../fixtures/chittorgarh/chittorgarh-dove-soft-detail-2026-10-03.html', import.meta.url),
      'utf8'
    );
    const found = links(html);
    expect(found).toContainEqual(['RHP', 'https://www.bseindia.com/downloads/ipo/RHP&GID_Dove_280920261523.zip']);
    expect(found.map(([t]) => t)).toContain('DRHP');
  });
});

/** Row E-nexa-documents-missing: a page-data field name is not proof of a file's type; its cover title must agree. */
describe('a link found only in the page data is typed by the file cover', () => {
  const FILE = 'https://nsearchives.nseindia.com/emerge/corporates/content/Registration_Utazzo_22-09-2026';
  const cover = (title: string) => OWN_COVER.replace('\nPROSPECTUS\n', `\n${title}\n`);

  /** One STORED member, as the exchanges' own zipped offer documents arrive. */
  function zipOf(name: string, content: Buffer): Buffer {
    const n = Buffer.from(name, 'latin1');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(content.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(n.length, 28);
    const head = Buffer.concat([local, n, content]);
    const dir = Buffer.concat([central, n]);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(head.length, 16);
    return Buffer.concat([head, dir, end]);
  }

  async function walk(field: string, title: string | null, ext: 'pdf' | 'zip' = 'pdf') {
    const url = `${FILE}.${ext}`;
    const body = ext === 'zip' ? zipOf('Utazzo.pdf', pdf()) : pdf();
    const fetcher: HttpFetcher = async (u) => {
      if (u === PAGE) return res(`<script>{"${field}":"${url}"}</script>`, 'text/html', u);
      if (u === url) return res(body, ext === 'zip' ? 'application/zip' : 'application/pdf', u);
      return { status: 404, contentType: 'text/html', body: Buffer.from('x'), url: u };
    };
    const rows: string[] = [];
    const runner = new DocumentDiscoveryRunner({
      fetcher,
      store: new InMemoryDocumentFetchStateStore(),
      documents: {
        async upsertDocument(d: { type: string }) {
          rows.push(d.type);
          return { id: 'doc-' + rows.length };
        },
        async findByIPO() {
          return [];
        },
      } as never,
      counter: new NetworkCounter(),
      now: () => new Date('2026-12-26T06:00:00Z'),
      storeDir,
      sleep: async () => undefined,
      extractCoverText: async () => (title === null ? { usable: false } : { usable: true, text: cover(title) }),
    });
    const result = await runner.runIpo(IPO, [] as never);
    return { rows, result };
  }

  it.each([
    ['prospectus_rhp', 'DRAFT RED HERRING PROSPECTUS'],
    ['final_prospectus', 'DRAFT RED HERRING PROSPECTUS'],
    ['final_prospectus', 'RED HERRING PROSPECTUS'],
    ['prospectus_drhp', 'PROSPECTUS'],
  ])('stores nothing from %s when the cover says %s, and logs why', async (field, title) => {
    const { rows, result } = await walk(field, title);
    expect(rows).toEqual([]);
    expect(log(result)).toContain('rejected:page_data_cover_title_differs');
  }, 60_000);

  it('stores nothing from a file with an unreadable cover', async () => {
    const { rows } = await walk('prospectus_rhp', null);
    expect(rows).toEqual([]);
  }, 60_000);

  it.each([
    ['prospectus_drhp', 'DRAFT RED HERRING PROSPECTUS', 'DRHP', 'pdf'],
    ['prospectus_rhp', 'RED HERRING PROSPECTUS', 'RHP', 'pdf'],
    ['final_prospectus', 'PROSPECTUS', 'PROSPECTUS', 'pdf'],
    ['prospectus_rhp', 'RED HERRING PROSPECTUS', 'RHP', 'zip'],
    ['final_prospectus', 'PROSPECTUS', 'PROSPECTUS', 'zip'],
  ] as const)('stores %s with the cover %s as %s (%s)', async (field, title, type, ext) => {
    const { rows } = await walk(field, title, ext);
    expect(rows).toEqual([type]);
  }, 60_000);
});
