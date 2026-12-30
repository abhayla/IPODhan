import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import { join } from 'node:path';
import {
  DocumentDiscoveryRunner,
  type DiscoveryIpo,
  type DocumentSinkInput,
  type HttpFetcher,
} from '../../../src/services/document-discovery-runner.js';
import { demoteMissingFiles } from '../../../src/services/document-cycle.js';
import { storeDocument } from '../../../src/services/document-store.js';
import { isEarlierOfferDocument, isUnchangedSinceStored } from '../../../src/services/earlier-offer-document.js';
import { InMemoryDocumentFetchStateStore } from '../../../src/services/in-memory-document-fetch-state-store.js';
import { NetworkCounter } from '../../../src/utils/network-counter.js';

/**
 * Krishna Buildspace (Dec 2026): BSE's Prospectus_GID link served a zip holding the Red Herring
 * Prospectus. It was stored as RHP, the PROSPECTUS row was marked FOUND, the next wake looked for a
 * PROSPECTUS-<sha>.pdf, did not find it and downloaded the 11.9 MB again, on every wake.
 */

const fixture = (n: string) => readFileSync(join(__dirname, '../../fixtures/documents', n), 'utf8');
const pdf = (marker: string) => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(marker.repeat(80_000))]);

function zipOf(name: string, content: Buffer): Buffer {
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  const localAll = Buffer.concat([local, nameBuf, content]);
  const centralAll = Buffer.concat([central, nameBuf]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralAll.length, 12);
  eocd.writeUInt32LE(localAll.length, 16);
  return Buffer.concat([localAll, centralAll, eocd]);
}

const BSE_URL = 'https://listing.bseindia.com/Download//PreAnchor/Prospectus_20260801195442.zip';
const NEW_URL = 'https://listing.bseindia.com/Download//PreAnchor/Prospectus_20260826101010.zip';
const RHP_ZIP = zipOf('Red Herring Prospectus.pdf', pdf('R'));
const FINAL_ZIP = zipOf('Prospectus.pdf', pdf('P'));
const STORED_AT = new Date('2026-08-28T06:00:00Z');

const bseCore = (url: string) => {
  const core = JSON.parse(fixture('bse-skyways-core.json'));
  const row = core.IPONO_0[0];
  for (const k of ['Corrigendum', 'Addendum', 'Price_Band_Advertisement', 'Anchor_Details']) row[k] = '';
  row.Prospectus_GID = url;
  return Buffer.from(JSON.stringify(core));
};

type Row = DocumentSinkInput & { id: string; createdAt: Date };
function sink() {
  const rows: Row[] = [];
  const faults = { failNextSave: false };
  return {
    rows,
    faults,
    async upsertDocument(doc: DocumentSinkInput) {
      if (faults.failNextSave) {
        faults.failNextSave = false;
        throw new Error('save failed');
      }
      const hit = rows.find((r) => r.url === doc.url);
      if (hit) {
        Object.assign(hit, { sha256: doc.sha256, type: doc.type });
        return { id: hit.id };
      }
      rows.push({ ...doc, id: `doc-${rows.length + 1}`, createdAt: STORED_AT });
      return { id: rows[rows.length - 1].id };
    },
    async findByIPO() {
      return rows;
    },
  };
}

interface Source {
  url: string;
  zip: Buffer;
  lastModified: string;
  fail?: boolean;
}

let storeDir: string;
beforeEach(async () => {
  storeDir = await fsp.mkdtemp(join(os.tmpdir(), 'earlier-doc-'));
});
afterEach(async () => {
  await fsp.rm(storeDir, { recursive: true, force: true });
});

const ALL_BUT_PROSPECTUS = [
  'DRHP', 'RHP', 'PRICE_BAND_AD', 'CORRIGENDUM', 'ADDENDUM', 'RATIOS_BASIS_ISSUE_PRICE',
  'ANCHOR_ALLOCATION_REPORT', 'BASIS_OF_ALLOTMENT_AD',
];

async function harness(segment: 'MAINBOARD' | 'SME', listingExchanges: string[]) {
  const ipo: DiscoveryIpo = {
    id: 'ipo-x', companyName: 'Skyways Air Services Ltd.', symbol: 'SKYWAYS', segment,
    stage: 'CLOSED', bseIpoNo: 7903, listingExchanges,
  };
  const store = new InMemoryDocumentFetchStateStore();
  for (const docType of ALL_BUT_PROSPECTUS) {
    const row = await store.ensureRow(ipo.id, docType as never);
    await store.update(row.id, { state: 'NOT_APPLICABLE' as never });
  }
  const documents = sink();
  const source: Source = { url: BSE_URL, zip: RHP_ZIP, lastModified: 'Wed, 16 Aug 2026 07:00:00 GMT' };
  const gets: string[] = [];
  let day = 0;
  const run = async () => {
    const fetcher: HttpFetcher = async (url, init) => {
      const reply = (status: number, contentType: string, body: Buffer) => ({ status, contentType, body, url });
      if (url === source.url) {
        if (init.method === 'HEAD') {
          return { ...reply(200, 'application/zip', Buffer.alloc(0)), lastModified: source.lastModified };
        }
        gets.push(url);
        return source.fail ? reply(0, '', Buffer.alloc(0)) : reply(200, 'application/zip', source.zip);
      }
      if (url.includes('GetMkt_ISSUE_BBS_IPO')) return reply(200, 'application/json', bseCore(source.url));
      if (url.includes('IPO_HomePageDetail')) return reply(200, 'application/json', Buffer.from(fixture('bse-ipo-homepage.json')));
      return reply(404, 'text/html', Buffer.from('x'));
    };
    const runner = new DocumentDiscoveryRunner({
      fetcher, store, documents, counter: new NetworkCounter(), storeDir,
      now: () => new Date(Date.UTC(2026, 7, 28 + day++, 6)),
      extractCoverText: async () => ({ usable: true, text: 'SKYWAYS AIR SERVICES LIMITED' }),
      sleep: async () => undefined,
    });
    const rows = await store.listForIpo(ipo.id);
    await demoteMissingFiles(
      store, ipo.id, rows, storeDir,
      new Map(documents.rows.map((d) => [d.id, d.sha256 ?? null])),
      new Map(documents.rows.map((d) => [d.id, String(d.type)]))
    );
    await runner.runIpo(ipo, await store.listForIpo(ipo.id) as never);
    return (await store.listForIpo(ipo.id)).find((r) => r.docType === 'PROSPECTUS')!;
  };
  return { run, documents, source, gets };
}

describe('earlier offer document answered under the Prospectus link', () => {
  it('orders only the offer document series', () => {
    expect(isEarlierOfferDocument('RHP', 'PROSPECTUS')).toBe(true);
    expect(isEarlierOfferDocument('DRHP', 'RHP')).toBe(true);
    expect(isEarlierOfferDocument('PROSPECTUS', 'RHP')).toBe(false);
    expect(isEarlierOfferDocument('PRICE_BAND_AD', 'PROSPECTUS')).toBe(false);
    expect(isEarlierOfferDocument('PRICE_BAND_AD', 'RATIOS_BASIS_ISSUE_PRICE')).toBe(false);
  });

  it('trusts a stored address only when the server dates it no later than the file we know', () => {
    expect(isUnchangedSinceStored({ status: 200, lastModified: 'Wed, 16 Aug 2026 07:00:00 GMT' }, STORED_AT)).toBe(true);
    expect(isUnchangedSinceStored({ status: 200, lastModified: 'Sat, 29 Aug 2026 07:00:00 GMT' }, STORED_AT)).toBe(false);
    expect(isUnchangedSinceStored({ status: 200, lastModified: null }, STORED_AT)).toBe(false);
    expect(isUnchangedSinceStored({ status: 0 }, STORED_AT)).toBe(false);
  });

  it.each([
    ['mainboard', 'MAINBOARD', ['BSE', 'NSE']],
    ['NSE SME (asks NSE then BSE)', 'SME', []],
    ['BSE SME', 'SME', ['BSE']],
  ] as const)('%s: keeps the file as RHP, leaves the Prospectus open and downloads it once', async (_n, segment, ex) => {
    const h = await harness(segment, [...ex]);
    const first = await h.run();
    const second = await h.run();
    const third = await h.run();
    expect(h.gets).toEqual([BSE_URL]);
    expect(h.documents.rows.map((r) => r.type)).toEqual(['RHP']);
    for (const row of [first, second, third]) expect(row.state).not.toBe('FOUND');
  });

  it('fetches a file replaced at the same address', async () => {
    const h = await harness('MAINBOARD', ['BSE']);
    await h.run();
    h.source.zip = FINAL_ZIP;
    h.source.lastModified = 'Sat, 29 Aug 2026 07:00:00 GMT';
    const row = await h.run();
    expect(h.gets).toHaveLength(2);
    expect(row.state).toBe('FOUND');
    expect(h.documents.rows.map((r) => r.type)).toEqual(['PROSPECTUS']);
  });

  it.each([
    ['the same RHP', RHP_ZIP],
    ['a revised RHP', zipOf('Red Herring Prospectus.pdf', pdf('S'))],
  ])('downloads %s once when the server re-dates it, not on every run', async (_n, zip) => {
    const h = await harness('MAINBOARD', ['BSE']);
    await h.run();
    h.source.zip = zip;
    // Later than any time we hold: the comparison must be with the server's own date, not our clock.
    h.source.lastModified = 'Wed, 16 Aug 2034 07:00:00 GMT';
    for (let i = 0; i < 4; i++) await h.run();
    expect(h.gets).toHaveLength(2);
    h.source.lastModified = 'Thu, 17 Aug 2034 07:00:00 GMT';
    await h.run();
    await h.run();
    expect(h.gets).toHaveLength(3);
  });

  it('fetches a revised document again when saving it failed', async () => {
    const h = await harness('MAINBOARD', ['BSE']);
    await h.run();
    h.source.zip = zipOf('Red Herring Prospectus.pdf', pdf('S'));
    h.source.lastModified = 'Fri, 28 Aug 2026 12:00:00 GMT';
    const before = h.documents.rows[0].sha256;
    h.documents.faults.failNextSave = true;
    await h.run().catch(() => undefined);
    await h.run();
    await h.run();
    expect(h.documents.rows[0].sha256).not.toBe(before);
    expect(h.gets).toHaveLength(3);
  });

  it('keeps both when the final Prospectus arrives at a new address', async () => {
    const h = await harness('MAINBOARD', ['BSE']);
    await h.run();
    h.source.url = NEW_URL;
    h.source.zip = FINAL_ZIP;
    const row = await h.run();
    expect(row.state).toBe('FOUND');
    expect(h.documents.rows.map((r) => r.type)).toEqual(['RHP', 'PROSPECTUS']);
    await h.run();
    expect(h.gets).toEqual([BSE_URL, NEW_URL]);
  });

  it('stores nothing on a failed download and leaves the row open', async () => {
    const h = await harness('MAINBOARD', ['BSE']);
    h.source.fail = true;
    const row = await h.run();
    expect(row.state).not.toBe('FOUND');
    expect(h.documents.rows).toHaveLength(0);
  });
});

describe('demoteMissingFiles checks the file under the stored type', () => {
  const run = async (asked: string, stored: string, savedAs: string = stored) => {
    const store = new InMemoryDocumentFetchStateStore();
    const row = await store.ensureRow('ipo-x', asked as never);
    await store.update(row.id, { state: 'FOUND', documentId: 'doc-1' });
    const file = await storeDocument({ ipoId: 'ipo-x', docType: savedAs, pdf: pdf('Z'), storeDir });
    const rows = await store.listForIpo('ipo-x');
    return demoteMissingFiles(store, 'ipo-x', rows, storeDir, new Map([['doc-1', file.sha256]]), new Map([['doc-1', stored]]));
  };

  it('keeps a row answered by a file of another kind (price band advert inside a ratios zip)', async () => {
    expect(await run('RATIOS_BASIS_ISSUE_PRICE', 'PRICE_BAND_AD')).toBe(0);
  });

  it('keeps a row whose file sits under the asked type while the document row kept an older type', async () => {
    expect(await run('RHP', 'DRHP', 'RHP')).toBe(0);
    expect(await run('CORRIGENDUM', 'PRICE_BAND_AD', 'CORRIGENDUM')).toBe(0);
  });

  it('re-opens a Prospectus row already marked FOUND on an RHP', async () => {
    expect(await run('PROSPECTUS', 'RHP')).toBe(1);
  });
});
