/** M-ID rules on saved real data: price-band adverts as the extractor read them, and report 82 as served. */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cutAdvertBlocks, identityRulesFrom, ownAdvertBlock, pickLink, readPriceBand } from '@ipodhan/shared/write-path';
import { reportPagesOf } from '../../../src/services/chittorgarh-page-link';
import { scorePageOf } from '../../../src/services/page-link-judge';

const fixtures = path.join(__dirname, '../../fixtures');
const advert = (name: string): string =>
  (JSON.parse(fs.readFileSync(path.join(fixtures, 'price-band-ad', `${name}-price-band-ad.json`), 'utf8')) as { pages: Array<[number, string]> })
    .pages.map((p) => p[1]).join('\n');

describe('price band as real adverts print it (OD-251 replay)', () => {
  // The rupee sign comes out of text layers and OCR as different characters.
  it.each([
    ['esds-ocr', 408, 429],
    ['glass-wall-ocr', 172, 182],
    ['adroit', 126, 134],
    ['veegaland', 130, 140],
  ])('%s', (name, priceMin, priceMax) => {
    expect(readPriceBand(advert(name))).toEqual({ priceMin, priceMax });
  });

  const esds = { cin: 'U72200MH2005PLC155433', name: 'ESDS Software Solution Limited', priceMin: 408, priceMax: 429 };
  it('takes the ESDS block with its band, and refuses it when the band contradicts', () => {
    expect(ownAdvertBlock(cutAdvertBlocks(advert('esds-ocr')), esds)).toMatchObject({ verdict: 'OWN_BLOCK', block: { priceMin: 408, priceMax: 429 } });
    expect(ownAdvertBlock(cutAdvertBlocks(advert('esds-ocr')), { ...esds, priceMin: 100, priceMax: 110 })).toMatchObject({ reason: 'NO_QUALIFYING_BLOCK' });
  });
  it('an advert that prints no CIN stays awaited', () => {
    expect(ownAdvertBlock(cutAdvertBlocks(advert('adroit')), { ...esds, name: 'Adroit Industries' })).toMatchObject({ reason: 'NO_CIN_PRINTED' });
  });
});

describe('link score on the real report 82 rows (OD-250)', () => {
  const rows = (JSON.parse(fs.readFileSync(path.join(fixtures, 'chittorgarh/report82-live-2026-12-18.json'), 'utf8')) as { rows: Array<Record<string, unknown>> }).rows;
  const pages = reportPagesOf(rows).map(scorePageOf);
  const rules = identityRulesFrom([]);
  it.each([
    ['Maharaja Polyfab Limited', '2026-12-22', '2026-12-24', 'Maharaja Polyfab'],
    ['Supreet Chemicals Limited', '2026-12-22', '2026-12-24', 'Supreet Chemicals'],
  ])('%s links to its own page', (name, openDate, closeDate, want) => {
    const pick = pickLink({ name, openDate, closeDate }, pages, rules);
    expect(pick.verdict).toBe('LINK');
    expect((pick as { page: { name: string } }).page.name).toContain(want);
  });
  it('Transline, listed with no dates yet, is held and not linked', () => {
    expect(pickLink({ name: 'Transline Technologies Limited', openDate: '2026-12-28' }, pages, rules).verdict).not.toBe('LINK');
  });
});
