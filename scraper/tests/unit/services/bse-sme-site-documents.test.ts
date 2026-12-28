import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { extractVerifierLinks } from '../../../src/services/company-host-source.js';
import { sourceOfDocumentUrl } from '../../../src/services/document-discovery-runner.js';
import { selectZipMemberForType } from '../../../src/services/document-download-verifier.js';

// Utazzo Services (BSE SME, 2026-12-26): its only published draft sits on BSE's SME platform
// site, bsesme.com. The host was not on the allow-list, so the link was dropped unseen.
const PAGE_URL = 'https://www.chittorgarh.com/ipo/utazzo-services-ipo/3147/';
const DRHP_URL =
  'https://www.bsesme.com/download/388326/SME_IPO%20InPrinciple/Utazzo_DP_and_Abridged_20260612215018.zip';
const html = readFileSync(
  join(__dirname, '../../fixtures/chittorgarh/chittorgarh-utazzo-services-docs-links-2026-12-26.html'),
  'utf8'
);

describe('BSE SME site (bsesme.com) offer documents', () => {
  it('follows the DRHP link on the BSE SME site', () => {
    const links = extractVerifierLinks(html, PAGE_URL, []);
    expect(links.map((l) => [l.docType, l.url])).toContainEqual(['DRHP', DRHP_URL]);
  });

  it('records BSE as the source of a bsesme.com file, not NSE', () => {
    expect(sourceOfDocumentUrl(DRHP_URL)).toBe('BSE');
  });

  it('does not trust a lookalike host', () => {
    const fake = html.replaceAll('www.bsesme.com', 'www.bsesme.com.example.net');
    expect(extractVerifierLinks(fake, PAGE_URL, [])).toEqual([]);
  });

  it('still drops a zip or PDF that is only the abridged summary', () => {
    for (const only of ['Utazzo_Abridged_Prospectus.zip', 'Utazzo_DP_and_Abridged.pdf']) {
      const page = `<a href="https://www.bsesme.com/download/1/${only}">Prospectus</a>`;
      expect(extractVerifierLinks(page, PAGE_URL, [])).toEqual([]);
    }
  });
});

describe('BSE SME bundle zip: the summary is never stored as the filing', () => {
  const member = (name: string, size: number) => ({ name, content: Buffer.alloc(size) });

  it.each([
    ['DRHP', 'Utazzo_DP.pdf', 'Utazzo_Draft_Abridged_Prospectus.pdf'],
    ['PROSPECTUS', 'Utazzo_FP.pdf', 'Abridged Prospectus.pdf'],
  ] as const)('picks the full %s even when the summary is larger or named by type', (type, full, summary) => {
    const chosen = selectZipMemberForType([member(full, 10), member(summary, 20)], type);
    expect(chosen?.name).toBe(full);
  });

  it('returns nothing for a zip that holds only the summary', () => {
    expect(selectZipMemberForType([member('Abridged Prospectus.pdf', 20)], 'DRHP')).toBeNull();
  });

  it('keeps one combined "DP and Abridged" PDF, which holds the filing', () => {
    const name = 'Utazzo_DP_and_Abridged_20260612215018.pdf';
    expect(selectZipMemberForType([member(name, 20)], 'DRHP')?.name).toBe(name);
  });
});
