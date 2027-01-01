import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import { join } from 'node:path';
import {
  DocumentDiscoveryRunner,
  type DiscoveryIpo,
  type HttpFetcher,
} from '../../../src/services/document-discovery-runner.js';
import { InMemoryDocumentFetchStateStore } from '../../../src/services/in-memory-document-fetch-state-store.js';
import { NetworkCounter } from '../../../src/utils/network-counter.js';
import { extractVerifierLinks, pageDataDraftCoverIs } from '../../../src/services/company-host-source.js';

/**
 * Row E-page-data-drhp-links: some drafts are linked only in the Chittorgarh page's embedded data (Nexa
 * Defence's NSE DRHP), so the anchor reader never saw them. Class: every IPO whose page names its draft only
 * in the `prospectus_drhp` field. The field name is no proof, so page 1 of the file must say it is a draft.
 * Cover excerpts below keep the line order the PDF text layer really gives (1 Jan 2027).
 */
const PAGE = 'https://www.chittorgarh.com/ipo/nexa-defence-ipo/3285/';
const DRAFT = 'https://nsearchives.nseindia.com/emerge/corporates/content/Registration_1_DRHP_Nexa_Defence.pdf';
const OTHER = 'https://nsearchives.nseindia.com/emerge/corporates/content/Registration_2_Nexa.pdf';

const data = (fields: Record<string, string>) =>
  `<html><script>self.__next_f.push([1,${JSON.stringify(JSON.stringify(fields))}])</script></html>`;

const NEXA = 'NEXA DEFENCE (I) LIMITED\nCorporate Identity Number: U41002MH2025PLC442318';
const SELF = (name: string) => `Our Company accepts responsibility for and confirms that this ${name} contains all information.`;

const DRAFT_COVERS: Record<string, string> = {
  'title on the first line': `DRAFT RED HERRING PROSPECTUS\nDated: September 23, 2026\n${NEXA}\n${SELF('Draft Red Herring Prospectus')}`,
  'title split over two lines after a QR note (Annu Projects)': `(Please scan this QR Code\nto view the Draft Red\nHerring Prospectus)\n${NEXA}\nDRAFT RED HERRING\nPROSPECTUS\nDated: June 27, 2025\n${SELF('Draft Red Herring Prospectus')}`,
  'title after a hundred lines (Sri Priyanka)': `${NEXA}\n${'Risk factors are on a later page.\n'.repeat(100)}${SELF('Draft Red Herring Prospectus')}\nDRAFT RED HERRING PROSPECTUS\nDated: August 14, 2025`,
  'letter-spaced title': `DRAFT RED HERRING PROSP ECTUS\n${NEXA}`,
  'updated draft (Carlsberg)': `UPDATED DRAFT RED HERRING PROSPECTUS – I\n${NEXA}`,
  'fixed-price draft prospectus': `DRAFT PROSPECTUS\n100% Fixed Price Issue\n${NEXA}\n${SELF('Draft Prospectus')}`,
  'wrapped "Prospectus" fragment near the foot (Himalayan)': `Draft Red Herring Prospectus\n${NEXA}\nPlease Scan this QR Code to\nview the Draft Red Herring\nProspectus`,
};

const NOT_DRAFT_COVERS: Record<string, string> = {
  'an RHP that mentions its earlier draft': `RED HERRING PROSPECTUS\n${NEXA}\nThis Issue was filed as a\nDraft Red Herring Prospectus\nwith the exchange.\n${SELF('Red Herring Prospectus')}`,
  'an RHP with no title line, where a wrapped line reads like a draft title': `${NEXA}\nWe refer to the filing named\nDraft Red Herring Prospectus\n${SELF('Red Herring Prospectus')}`,
  'an RHP whose title is the last line': `${NEXA}\n${SELF('Red Herring Prospectus')}\nRED HERRING PROSPECTUS`,
  'a final prospectus': `Prospectus\nDated: October 3, 2026\n${NEXA}\n${SELF('Prospectus')}`,
  'an addendum to the draft': `ADDENDUM TO THE\nDRAFT RED HERRING PROSPECTUS\n${NEXA}`,
  'a cover whose text has no title (Apsis)': `(Please scan this QR Code to view the DRHP)\nDated: September 30, 2025\n(This Draft Red Herring Prospectus will be updated upon filing with the RoC)\n${NEXA}`,
  'an offer document of another kind': `Draft Offer Document\n${NEXA}`,
};

describe('page 1 of a page-data DRHP link', () => {
  it.each(Object.entries(DRAFT_COVERS))('is a draft: %s', (_case, cover) => {
    expect(pageDataDraftCoverIs(cover)).toBe(true);
  });

  it.each(Object.entries(NOT_DRAFT_COVERS))('is refused: %s', (_case, cover) => {
    expect(pageDataDraftCoverIs(cover)).toBe(false);
  });
});

describe('links read from the page data', () => {
  const read = (html: string, tried: string[] = []) =>
    extractVerifierLinks(html, PAGE, tried, new Set(['registrar.example']));

  it('reads the DRHP field only, from the escaped and the plain form', () => {
    const fields = { prospectus_drhp: DRAFT, prospectus_rhp: OTHER, final_prospectus: `${OTHER}?f` };
    for (const html of [data(fields), `<script>${JSON.stringify(fields).replace(/\//g, '\\/')}</script>`]) {
      expect(read(html).map((l) => [l.docType, l.url])).toEqual([['DRHP', DRAFT]]);
    }
  });

  it.each([
    'https://www.chittorgarh.net/reports/ipo_notes/nexa-drhp.pdf',
    'https://registrar.example/nexa-drhp.pdf',
    'https://nsearchives.nseindia.com/corporate/Nexa_Abridged_DRHP.pdf',
  ])('takes no %s', (url) => {
    expect(read(data({ prospectus_drhp: url }))).toEqual([]);
  });

  it('keeps the anchor when both name one address, and skips an address already tried', () => {
    const html = `<a href="${DRAFT}">DRHP</a>${data({ prospectus_drhp: DRAFT })}`;
    expect(read(html)).toHaveLength(1);
    expect(read(html)[0].typedByPageField).toBeUndefined();
    expect(read(data({ prospectus_drhp: DRAFT }), [DRAFT])).toEqual([]);
  });
});

describe('storing a page-data DRHP link', () => {
  let storeDir: string;
  beforeEach(async () => {
    storeDir = await fsp.mkdtemp(join(os.tmpdir(), 'pagedrhp-'));
  });
  afterEach(async () => {
    await fsp.rm(storeDir, { recursive: true, force: true });
  });

  async function run(cover: string) {
    const requested: string[] = [];
    const fetcher: HttpFetcher = async (url) => {
      requested.push(url);
      const html = url === PAGE;
      const body = html
        ? Buffer.from(data({ prospectus_drhp: DRAFT, prospectus_rhp: OTHER, final_prospectus: OTHER }))
        : Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('A'.repeat(80_000))]);
      return { status: 200, contentType: html ? 'text/html' : 'application/pdf', body, url };
    };
    const rows: { type: string; url: string }[] = [];
    const runner = new DocumentDiscoveryRunner({
      fetcher,
      store: new InMemoryDocumentFetchStateStore(),
      documents: {
        async upsertDocument(d: { type: string; url: string }) {
          rows.push(d);
          return { id: 'doc-' + rows.length };
        },
      } as never,
      counter: new NetworkCounter(),
      storeDir,
      sleep: async () => undefined,
      extractCoverText: async () => ({ usable: true, text: cover }),
    });
    const ipo = {
      id: 'ipo-nexa',
      companyName: 'Nexa Defence (I) Ltd.',
      cin: 'U41002MH2025PLC442318',
      symbol: null,
      segment: 'SME',
      stage: 'OPEN',
      openDate: '2027-01-07',
      verifierUrl: PAGE,
    } as unknown as DiscoveryIpo;
    const rungs: string[] = [];
    const attempts: { outcome: string }[] = [];
    const result = await (runner as any).tryVerifier(ipo, 'DRHP', attempts, rungs, new Set(), new Map());
    return { rows, rungs, requested, result, attempts };
  }

  // Padding: the company check treats a short page as unreadable.
  const padded = (cover: string) => `${cover}\n${'The equity shares are proposed to be listed. '.repeat(8)}`;

  it('stores a draft as DRHP and asks for no RHP or final-field file', async () => {
    const { rows, requested, result } = await run(padded(DRAFT_COVERS['title on the first line']));
    expect(rows.map((r) => [r.type, r.url])).toEqual([['DRHP', DRAFT]]);
    expect(result.kind).toBe('found');
    expect(requested).not.toContain(OTHER);
  }, 60_000);

  it('does not store an RHP named by the DRHP field, and does not count it as an outage', async () => {
    const { rows, rungs, result } = await run(padded(NOT_DRAFT_COVERS['an RHP that mentions its earlier draft']));
    expect(rows).toEqual([]);
    expect(result.kind).toBe('absent');
    expect(rungs).toContain('VERIFIER:refused:page_data_title');
  }, 60_000);

  it('still refuses another company\'s draft', async () => {
    const other = padded('DRAFT RED HERRING PROSPECTUS\nCONCEPTIA TECHNOLOGIES LIMITED\nCorporate Identity Number: U72900KA2004PLC034151');
    expect((await run(other)).rows).toEqual([]);
  }, 60_000);
});
