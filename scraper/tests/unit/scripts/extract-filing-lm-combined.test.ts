/**
 * E-lm-combined-track-record (D88): a price band advertisement with several lead managers often prints
 * only ONE figure for all of them together. Page text of real adverts; the figures and periods are the
 * ones each advert prints.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCRIPT = path.join(ROOT, 'scripts/extract_filing.py');

type Combined = { issues: number; closedBelow: number; period: string; quote: string };
type Field = { value: Combined | null; page: number | null } | undefined;

function run(pagesFile: string): Field {
  const res = spawnSync('python', [SCRIPT, '--texts', pagesFile, '--doc-type', 'PRICE_BAND_AD'], {
    cwd: ROOT,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (res.status !== 0) throw new Error(`extract_filing.py exited ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout).fields.brlm_combined_record;
}

function tmpPages(pages: unknown): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'lm-combined-')), 'pages.json');
  writeFileSync(file, JSON.stringify(pages), 'utf-8');
  return file;
}

const fixture = (rel: string): string => {
  const raw = JSON.parse(readFileSync(path.join(ROOT, 'tests/fixtures', rel), 'utf-8'));
  return tmpPages(Array.isArray(raw) ? raw : raw.pages);
};

const sentence = (who: string, period: string) =>
  `The ${who} associated with the Offer have handled 10 public issues ${period},\n` +
  `out of which 4 issues closed below the issue price on listing date.`;

describe('extract_filing: combined lead manager record', () => {
  it.each([
    ['Glass Wall', 'price-band-ad/glass-wall-ocr-price-band-ad.json', 78, 23, 'during current financial year and preceding two financial years'],
    ['ESDS', 'price-band-ad/esds-ocr-price-band-ad.json', 23, 8, 'in the past three years'],
    ['Travelstack', 'offer-terms/travelstack-price-band-ad-pages.json', 117, 34, 'in the past three years'],
    ['Deepa', 'extractor/deepa-price-band-ad-pages.json', 4, 2, 'in past three years'],
  ])('%s', (_name, rel, issues, closedBelow, period) => {
    const f = run(fixture(rel));
    expect(f?.value).toMatchObject({ issues, closedBelow, period });
    expect(f?.value?.quote).toContain(`handled ${issues}`);
    expect(f?.value?.quote).toContain(`which ${closedBelow} `);
    expect(f?.page).not.toBeNull();
  });

  it.each([
    ['Supreet', 'extractor/supreet-price-band-ad-track-record.json'],
    ['Adroit', 'price-band-ad/adroit-price-band-ad.json'],
  ])('%s names one lead manager, so there is no combined figure', (_name, rel) => {
    expect(run(fixture(rel))?.value ?? null).toBeNull();
  });

  it('stays blank when the period cannot be read whole', () => {
    expect(run(tmpPages([[1, sentence('BRLMs', 'in the past three Weighted Average years')]]))?.value ?? null).toBeNull();
    expect(run(tmpPages([[1, sentence('BRLMs', '')]]))?.value ?? null).toBeNull();
  });

  it('stays blank when the sentence does not say it covers several managers', () => {
    expect(run(tmpPages([[1, sentence('entity', 'in the past three years')]]))?.value ?? null).toBeNull();
  });
});
