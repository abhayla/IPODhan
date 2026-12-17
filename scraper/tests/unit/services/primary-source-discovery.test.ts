import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractBseCoreRow } from '../../../src/services/bse-ipo-board.js';
import * as zlib from 'node:zlib';
import {
  parseNSEDocuments,
  parseBSEDocuments,
  parseSEBIDrhpListing,
  looksLikePdf,
  extractPdfFromZipBuffer,
  encodeDocumentUrl,
  type DiscoveredDocument,
} from '../../../src/services/primary-source-discovery.js';

/**
 * Stage B (2026-06-19 pipeline contract) — pure, no-network document discovery.
 * These parsers take an ALREADY-FETCHED payload/HTML and return DiscoveredDocuments.
 * Fetching is deferred to a later (network) session; nothing here touches the wire.
 *
 * Fixtures are derived from the REAL shapes:
 *  - NSE issueInfo.dataList rows: {title, value} — see nse-api-client.ts:653-767
 *  - BSE detail row fields (Prospectus_GID etc.) — see C-1 research + bse-api-scraper.ts BSEDetailRow
 *  - SEBI server-rendered table#sample_1 — see C-1 (selector is table#sample_1, NOT table.table-data)
 */

describe('parseNSEDocuments', () => {
  const symbol = 'ACMECORP';

  it('maps Red Herring Prospectus + Anchor + Ratios rows to the right doc types and uses the row value as the url', () => {
    const issueInfo = {
      dataList: [
        { title: 'Red Herring Prospectus', value: 'https://nsearchives.nseindia.com/content/ipo/RHP_ACMECORP.zip' },
        { title: 'Anchor Allocation Report', value: 'https://nsearchives.nseindia.com/content/ipo/ANCHOR_ACMECORP.zip' },
        { title: 'Ratios and Basis of Issue Price', value: 'https://nsearchives.nseindia.com/content/ipo/RATIOS_ACMECORP.zip' },
        { title: 'Bidding Centers', value: 'https://nsearchives.nseindia.com/content/ipo/BIDDING_ACMECORP.zip' },
      ],
    };

    const docs = parseNSEDocuments(issueInfo, symbol);

    const rhp = docs.find((d) => d.type === 'RHP');
    const anchor = docs.find((d) => d.type === 'ANCHOR_ALLOCATION_REPORT');
    const ratios = docs.find((d) => d.type === 'RATIOS_BASIS_ISSUE_PRICE');
    const bidding = docs.find((d) => d.type === 'BIDDING_CENTERS');

    expect(rhp).toBeDefined();
    expect(rhp!.url).toBe('https://nsearchives.nseindia.com/content/ipo/RHP_ACMECORP.zip');
    expect(rhp!.source).toBe('NSE');

    expect(anchor).toBeDefined();
    expect(anchor!.url).toBe('https://nsearchives.nseindia.com/content/ipo/ANCHOR_ACMECORP.zip');

    expect(ratios).toBeDefined();
    expect(bidding).toBeDefined();
    // never invents an ANCHOR enum value
    expect(docs.every((d) => d.type !== ('ANCHOR' as unknown as DiscoveredDocument['type']))).toBe(true);
  });

  it('returns [] for missing/empty dataList', () => {
    expect(parseNSEDocuments(null, symbol)).toEqual([]);
    expect(parseNSEDocuments(undefined, symbol)).toEqual([]);
    expect(parseNSEDocuments({}, symbol)).toEqual([]);
    expect(parseNSEDocuments({ dataList: [] }, symbol)).toEqual([]);
    expect(parseNSEDocuments({ dataList: null }, symbol)).toEqual([]);
  });

  it('ignores rows whose value is not a document URL (non-http, or no doc/zip/pdf extension)', () => {
    const issueInfo = {
      dataList: [
        // a doc-typed title but a non-URL value (e.g. "Available" text) → ignored
        { title: 'Red Herring Prospectus', value: 'Available on exchange website' },
        // a doc-typed title pointing at an html page (not a document) → ignored
        { title: 'Anchor Allocation Report', value: 'https://www.nseindia.com/ipo-detail?symbol=ACMECORP' },
        // a non-doc title with a pdf value → ignored (not a tracked doc type)
        { title: 'Tick Size', value: 'https://nsearchives.nseindia.com/x/tick.pdf' },
      ],
    };
    expect(parseNSEDocuments(issueInfo, symbol)).toEqual([]);
  });

  it('accepts a .pdf value as well as .zip', () => {
    const issueInfo = {
      dataList: [
        { title: 'Red Herring Prospectus', value: 'https://nsearchives.nseindia.com/content/ipo/RHP_ACMECORP.pdf' },
      ],
    };
    const docs = parseNSEDocuments(issueInfo, symbol);
    expect(docs).toHaveLength(1);
    expect(docs[0].type).toBe('RHP');
    expect(docs[0].url.endsWith('.pdf')).toBe(true);
  });

  it('classifies the REAL "Security Parameters (Pre/Post Anchor)" titles correctly (live-caught: "Anchor" substring must NOT make them anchor-allocation docs)', () => {
    // Verbatim live NSE titles (parens + space, NOT hyphen) — the format that exposed the bug.
    const issueInfo = {
      dataList: [
        { title: 'Security Parameters (Pre Anchor)', value: 'https://nsearchives.nseindia.com/content/ipo/PREANCHOR_PARAMETERS_X.zip' },
        { title: 'Security Parameters (Post Anchor)', value: 'https://nsearchives.nseindia.com/content/ipo/POSTANCHOR_PARAMETERS_X.zip' },
        { title: 'Security Parameters ', value: 'https://nsearchives.nseindia.com/content/ipo/PREANCHOR_PARAMETERS_Y.zip' }, // bare → pre-anchor
        { title: 'Anchor Allocation Report', value: 'https://nsearchives.nseindia.com/content/ipo/ANCHOR_X.zip' },
      ],
    };
    const docs = parseNSEDocuments(issueInfo, 'X');
    expect(docs.find((d) => d.url.includes('POSTANCHOR'))!.type).toBe('SECURITY_PARAMS_POST_ANCHOR');
    expect(docs.filter((d) => d.url.includes('PREANCHOR')).every((d) => d.type === 'SECURITY_PARAMS_PRE_ANCHOR')).toBe(true);
    expect(docs.find((d) => d.url.includes('/ANCHOR_X'))!.type).toBe('ANCHOR_ALLOCATION_REPORT');
    // exactly ONE anchor-allocation doc — the security-params rows must not inflate it
    expect(docs.filter((d) => d.type === 'ANCHOR_ALLOCATION_REPORT')).toHaveLength(1);
  });

  it('is tolerant of rows missing title or value', () => {
    const issueInfo = {
      dataList: [
        { value: 'https://nsearchives.nseindia.com/content/ipo/RHP_X.zip' }, // no title
        { title: 'Red Herring Prospectus' }, // no value
        null,
        'garbage',
      ],
    };
    expect(parseNSEDocuments(issueInfo, symbol)).toEqual([]);
  });
});

describe('parseBSEDocuments', () => {
  it('maps pre-resolved Prospectus_GID (RHP) + Addendum + Corrigendum + Price_Band_Advertisement to docs', () => {
    const detailRow = {
      Prospectus_GID: 'https://www.bseindia.com/downloads/ipo/RHP_500001.pdf',
      Addendum: 'https://www.bseindia.com/downloads/ipo/ADD_500001.pdf',
      Corrigendum: 'https://www.bseindia.com/downloads/ipo/COR_500001.pdf',
      Price_Band_Advertisement: 'https://www.bseindia.com/downloads/ipo/PBA_500001.pdf',
    };

    const docs = parseBSEDocuments(detailRow);

    const rhp = docs.find((d) => d.url.includes('RHP_500001'));
    expect(rhp).toBeDefined();
    expect(rhp!.type).toBe('RHP');
    expect(rhp!.source).toBe('BSE');

    // T-403 RC2: these three used to ALL collapse into ADDENDUM. That assertion
    // was a shape lock on the bug — a corrigendum losing its date precedence and
    // the price-band ad disappearing entirely. Each now keeps its own type.
    expect(docs.find((d) => d.url.includes('ADD_500001'))!.type).toBe('ADDENDUM');
    expect(docs.find((d) => d.url.includes('COR_500001'))!.type).toBe('CORRIGENDUM');
    expect(docs.find((d) => d.url.includes('PBA_500001'))!.type).toBe('PRICE_BAND_AD');
    expect(docs.filter((d) => d.type === 'ADDENDUM')).toHaveLength(1);
    expect(docs.every((d) => d.source === 'BSE')).toBe(true);
  });

  it('returns [] when the detail row carries no document fields', () => {
    expect(parseBSEDocuments({})).toEqual([]);
    expect(parseBSEDocuments(null)).toEqual([]);
    expect(parseBSEDocuments({ Price_Band: '120.00-127.00', Market_Lot: '1000' })).toEqual([]);
  });

  it('ignores document fields that are empty or not a resolvable URL (no GID→URL invention)', () => {
    const detailRow = {
      Prospectus_GID: '', // empty
      Addendum: '-', // placeholder
      Corrigendum: '12345', // a bare GID, NOT a URL → DEFERRED (not invented into a URL)
    };
    expect(parseBSEDocuments(detailRow)).toEqual([]);
  });
});

describe('parseSEBIDrhpListing', () => {
  it('extracts detail hrefs + titles from table#sample_1 rows', () => {
    const html = `
      <html><body>
        <table id="sample_1">
          <thead><tr><th>Sr</th><th>Company</th><th>Date</th></tr></thead>
          <tbody>
            <tr>
              <td>1</td>
              <td><a href="/filings/public-issues/drhp-acme-corp-12345.html">Acme Corp Limited</a></td>
              <td>10 Jun 2026</td>
            </tr>
            <tr>
              <td>2</td>
              <td><a href="https://www.sebi.gov.in/filings/widget-industries-67890.html">Widget Industries Ltd</a></td>
              <td>09 Jun 2026</td>
            </tr>
          </tbody>
        </table>
      </body></html>`;

    const rows = parseSEBIDrhpListing(html);
    expect(rows).toHaveLength(2);
    expect(rows[0].title).toBe('Acme Corp Limited');
    expect(rows[0].detailHref).toBe('/filings/public-issues/drhp-acme-corp-12345.html');
    expect(rows[1].title).toBe('Widget Industries Ltd');
    expect(rows[1].detailHref).toBe('https://www.sebi.gov.in/filings/widget-industries-67890.html');
  });

  it('returns [] when table#sample_1 is absent (e.g. the dead otherListingAction selector)', () => {
    const htmlNoTable = '<html><body><table class="table-data"><tr><td>x</td></tr></table></body></html>';
    expect(parseSEBIDrhpListing(htmlNoTable)).toEqual([]);
    expect(parseSEBIDrhpListing('')).toEqual([]);
    expect(parseSEBIDrhpListing('<html></html>')).toEqual([]);
  });

  it('skips sample_1 rows that have no anchor href', () => {
    const html = `
      <table id="sample_1"><tbody>
        <tr><td>1</td><td>No link company</td><td>x</td></tr>
        <tr><td>2</td><td><a href="/ok.html">Linked Co</a></td><td>x</td></tr>
      </tbody></table>`;
    const rows = parseSEBIDrhpListing(html);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('Linked Co');
  });
});

describe('looksLikePdf', () => {
  it('returns true for a buffer starting with the %PDF magic bytes', () => {
    expect(looksLikePdf(Buffer.from('%PDF-1.7\n...rest of pdf...'))).toBe(true);
  });

  it('returns false for a zip buffer (PK magic) or arbitrary bytes', () => {
    expect(looksLikePdf(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]))).toBe(false); // PK..
    expect(looksLikePdf(Buffer.from('<html>not a pdf</html>'))).toBe(false);
  });

  it('returns false for empty / too-short / non-buffer input', () => {
    expect(looksLikePdf(Buffer.alloc(0))).toBe(false);
    expect(looksLikePdf(Buffer.from('%PD'))).toBe(false);
    expect(looksLikePdf(null as unknown as Buffer)).toBe(false);
  });
});

describe('extractPdfFromZipBuffer (built-in zlib, no new dep)', () => {
  // Build a minimal single-member ZIP (local header + name + data) — enough for the
  // extractor, which reads local headers only (it does not need the central directory).
  const makeZip = (content: Buffer, method: 0 | 8): Buffer => {
    const data = method === 8 ? zlib.deflateRawSync(content) : content;
    const name = Buffer.from('doc.pdf');
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); // local file header signature
    h.writeUInt16LE(20, 4);         // version needed
    h.writeUInt16LE(0, 6);          // flags (no data descriptor)
    h.writeUInt16LE(method, 8);     // compression method
    h.writeUInt32LE(0, 10);         // mod time/date
    h.writeUInt32LE(0, 14);         // crc-32 (not validated by the extractor)
    h.writeUInt32LE(data.length, 18);     // compressed size
    h.writeUInt32LE(content.length, 22);  // uncompressed size
    h.writeUInt16LE(name.length, 26);     // filename length
    h.writeUInt16LE(0, 28);               // extra length
    return Buffer.concat([h, name, data]);
  };
  const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('x'.repeat(2048))]);

  it('extracts a DEFLATE-compressed PDF member', () => {
    const out = extractPdfFromZipBuffer(makeZip(pdf, 8));
    expect(out).not.toBeNull();
    expect(looksLikePdf(out as Buffer)).toBe(true);
    expect((out as Buffer).equals(pdf)).toBe(true);
  });
  it('extracts a STORED (uncompressed) PDF member', () => {
    const out = extractPdfFromZipBuffer(makeZip(pdf, 0));
    expect(out).not.toBeNull();
    expect(looksLikePdf(out as Buffer)).toBe(true);
  });
  it('returns null for a zip whose only member is not a PDF', () => {
    expect(extractPdfFromZipBuffer(makeZip(Buffer.from('not a pdf at all'), 8))).toBeNull();
  });
  it('returns null for garbage / empty input', () => {
    expect(extractPdfFromZipBuffer(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02]))).toBeNull();
    expect(extractPdfFromZipBuffer(Buffer.alloc(0))).toBeNull();
  });
});

describe('T-403 — real captured exchange payloads', () => {
  const FIXTURES = join(__dirname, '../../fixtures/documents');
  const readFixture = (n: string) => JSON.parse(readFileSync(join(FIXTURES, n), 'utf8'));

  it('T21 Skyways BSE core row yields >=4 docs typed RHP/CORRIGENDUM/ADDENDUM/PRICE_BAND_AD', () => {
    const row = extractBseCoreRow(readFixture('bse-skyways-core.json'))!;
    const docs = parseBSEDocuments(row);
    expect(docs.length).toBeGreaterThanOrEqual(4);
    expect(docs.map((d) => d.type).sort()).toEqual(
      ['ADDENDUM', 'CORRIGENDUM', 'PRICE_BAND_AD', 'RHP'].sort()
    );
    expect(docs.every((d) => d.source === 'BSE')).toBe(true);
  });

  it('T22 an EMPTY Anchor_Details produces no document (matrix F3, NOT_YET_FILED)', () => {
    const row = extractBseCoreRow(readFixture('bse-skyways-core.json'))!;
    expect(row.Anchor_Details).toBe('');
    expect(parseBSEDocuments(row).some((d) => d.type === 'ANCHOR_ALLOCATION_REPORT')).toBe(false);
  });

  it('T23 the BSE Addendum URL with LITERAL SPACES survives and encodes cleanly', () => {
    const row = extractBseCoreRow(readFixture('bse-skyways-core.json'))!;
    const addendum = parseBSEDocuments(row).find((d) => d.type === 'ADDENDUM')!;
    // Verified live: BSE serves this path with real spaces in it.
    expect(addendum.url).toContain('Addendum to RHP');
    expect(encodeDocumentUrl(addendum.url)).toContain('Addendum%20to%20RHP');
    // Encoding twice must not double-escape (%20 -> %2520 would 404).
    expect(encodeDocumentUrl(encodeDocumentUrl(addendum.url))).toBe(
      encodeDocumentUrl(addendum.url)
    );
  });

  it('T24 Skyways NSE issueInfo yields all seven archive documents, correctly typed', () => {
    const docs = parseNSEDocuments(readFixture('nse-skyways.json').issueInfo, 'SKYWAYS');
    expect(docs.map((d) => d.type).sort()).toEqual(
      [
        'ANCHOR_ALLOCATION_REPORT',
        'BIDDING_CENTERS',
        'RATIOS_BASIS_ISSUE_PRICE',
        'RHP',
        'SAMPLE_APPLICATION_FORMS',
        'SECURITY_PARAMS_POST_ANCHOR',
        'SECURITY_PARAMS_PRE_ANCHOR',
      ].sort()
    );
    expect(docs.every((d) => d.url.startsWith('https://nsearchives.nseindia.com/'))).toBe(true);
  });

  it('T25 Madhur (SME) bare "Security Parameters " row is typed PRE_ANCHOR (F11)', () => {
    const docs = parseNSEDocuments(readFixture('nse-madhurknit.json').issueInfo, 'MADHURKNIT');
    const pre = docs.find((d) => d.type === 'SECURITY_PARAMS_PRE_ANCHOR')!;
    expect(pre).toBeDefined();
    expect(pre.sourceField).toBe('Security Parameters ');
    expect(pre.url).toContain('PREANCHOR_PARAMETERS_MADHURKNIT.zip');
    // and it must NOT have been swallowed by the anchor rule
    expect(docs.filter((d) => d.type === 'ANCHOR_ALLOCATION_REPORT')).toHaveLength(1);
  });
});

describe('parseBSEDocuments — stage-aware Prospectus_GID (E-fl-namebound)', () => {
  const row = {
    Prospectus_GID: 'https://www.bseindia.com/downloads/ipo/Prospectus&GID_MetaTech_151220260930.zip',
    Price_Band_Advertisement: '',
  };
  it('offers the pre-close Prospectus file as the RHP candidate', () => {
    expect(parseBSEDocuments(row, 'OPEN').map((d) => d.type)).toEqual(['RHP']);
  });
  it('offers it as PROSPECTUS once closed, and with no stage', () => {
    expect(parseBSEDocuments(row, 'CLOSED').map((d) => d.type)).toEqual(['PROSPECTUS']);
    expect(parseBSEDocuments(row).map((d) => d.type)).toEqual(['PROSPECTUS']);
  });
});
