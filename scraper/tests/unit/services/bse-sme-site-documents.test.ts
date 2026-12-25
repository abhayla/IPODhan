import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { extractVerifierLinks } from '../../../src/services/company-host-source.js';
import { sourceOfDocumentUrl } from '../../../src/services/document-discovery-runner.js';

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
