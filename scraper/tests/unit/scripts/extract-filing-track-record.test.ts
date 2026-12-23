/**
 * E-lm-track-record-unread: the price band advertisement prints the lead managers' track record as a
 * sentence and (often) a table. Captured page text of real adverts; the expected figures are the ones
 * each advert prints. A value that cannot be verified stays blank.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCRIPT = path.join(ROOT, 'scripts/extract_filing.py');

type Fields = Record<string, { value: unknown; check: { passed: boolean; detail: string } } | undefined>;

function run(pagesFile: string): Fields {
  const res = spawnSync('python', [SCRIPT, '--texts', pagesFile, '--doc-type', 'PRICE_BAND_AD'], {
    cwd: ROOT,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (res.status !== 0) throw new Error(`extract_filing.py exited ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout).fields;
}

function tmpPages(pages: unknown): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'track-record-')), 'pages.json');
  writeFileSync(file, JSON.stringify(pages), 'utf-8');
  return file;
}

/** A fixture is either a bare `[[page, text]]` list or `{ pages: [...] }`. */
function fixture(rel: string): string {
  const raw = JSON.parse(readFileSync(path.join(ROOT, 'tests/fixtures', rel), 'utf-8'));
  return tmpPages(Array.isArray(raw) ? raw : raw.pages);
}

const CASES: Array<[string, string, number, number, boolean, unknown]> = [
  ['Glass Wall', 'price-band-ad/glass-wall-ocr-price-band-ad.json', 78, 23, false, null],
  ['ESDS', 'price-band-ad/esds-ocr-price-band-ad.json', 23, 8, false, null],
  ['Adroit', 'price-band-ad/adroit-price-band-ad.json', 10, 1, true, null],
  ['Travelstack', 'offer-terms/travelstack-price-band-ad-pages.json', 117, 34, false, null],
  [
    'Deepa',
    'extractor/deepa-price-band-ad-pages.json',
    4,
    2,
    false,
    [
      { brlm: 'Emkay Global Financial Services Limited', issues_3y: 4, closed_below: 2 },
      { brlm: 'Valmiki Leela Capital Private Limited', issues_3y: 0, closed_below: 0 },
    ],
  ],
  [
    'Supreet',
    'extractor/supreet-price-band-ad-track-record.json',
    73,
    21,
    true,
    // The OCR reads "IIFL" as "IFL"; the write path names the row from the IPO's own lead manager.
    [{ brlm: 'IFL Capital Services Limited', issues_3y: 73, closed_below: 21 }],
  ],
];

describe('extract_filing: lead manager track record', () => {
  let python = true;
  beforeAll(() => {
    python = !spawnSync('python', ['--version']).error;
  });

  it.each(CASES)('%s', (_name, rel, total, closed, sole, rows) => {
    if (!python) return;
    const f = run(fixture(rel));
    expect(f.brlm_issues_3y_total?.value).toBe(total);
    expect(f.brlm_closed_below_total?.value).toBe(closed);
    expect(f.brlm_sole_manager_sentence?.value ?? false).toBe(sole);
    expect(f.brlm_track_record?.value).toEqual(rows);
  });

  const sentence = (n: number, c: number) =>
    `The BRLMs associated with the Offer have handled ${n} public issues in the past three years,\n` +
    `out of which ${c} issues closed below the issue price on listing date.`;

  it('keeps no manager row when the rows do not add up to the printed total in BOTH columns', () => {
    if (!python) return;
    const f = run(tmpPages([[1, `${sentence(10, 4)}\nAlpha Capital Limited 6 2\nBeta Advisors Limited 4 1\nTotal 10 4`]]));
    expect(f.brlm_track_record?.value).toBeNull();
    expect(f.brlm_issues_3y_total?.value).toBe(10);
  });

  it('counts the common issues line, and drops every row when that line lost a figure', () => {
    if (!python) return;
    const table = 'Alpha Capital Limited 5 1\nBeta Advisors Limited 3 1';
    const ok = run(tmpPages([[1, `${sentence(10, 3)}\n${table}\nCommon Issues 2 1\nTotal 10 3`]]));
    expect((ok.brlm_track_record?.value as unknown[]).length).toBe(2);
    const worded = run(tmpPages([[1, `${sentence(10, 3)}\n${table}\nCommon Issues handled by the BRLMs 2 1\nTotal 10 3`]]));
    expect((worded.brlm_track_record?.value as unknown[]).length).toBe(2);
    const lost = run(tmpPages([[1, `${sentence(10, 3)}\n${table}\nCommon Issues 2\nTotal 10 3`]]));
    expect(lost.brlm_track_record?.value).toBeNull();
  });

  it("drops the neighbouring column's sentence in front of a manager name", () => {
    if (!python) return;
    const f = run(tmpPages([[1, `${sentence(10, 3)}\nEquity Share. Alpha Capital Limited 6 2\nBeta Advisors Limited 4 1\nTotal 10 3`]]));
    expect((f.brlm_track_record?.value as { brlm: string }[])[0].brlm).toBe('Alpha Capital Limited');
  });

  it('reads nothing when two sentences print different totals', () => {
    if (!python) return;
    const f = run(tmpPages([[1, `${sentence(10, 4)}\nfiller\nfiller\nfiller\nfiller\nfiller\n${sentence(7, 1)}`]]));
    expect(f.brlm_issues_3y_total?.value).toBeNull();
    expect(f.brlm_closed_below_total?.value).toBeNull();
  });

  it('reads nothing when the closed-below count is larger than the total', () => {
    if (!python) return;
    const f = run(tmpPages([[1, sentence(3, 9)]]));
    expect(f.brlm_issues_3y_total?.value).toBeNull();
  });

  it('reads nothing when the sentence and a table that adds up disagree', () => {
    if (!python) return;
    const f = run(tmpPages([[1, `${sentence(7, 4)}\nAlpha Capital Limited 17 4\nTotal 17 4`]]));
    expect(f.brlm_issues_3y_total?.value).toBeNull();
    expect(f.brlm_track_record?.value).toBeNull();
  });
});

describe('extract_filing: lead manager track record, column layouts', () => {
  let python = true;
  beforeAll(() => {
    python = !spawnSync('python', ['--version']).error;
  });
  const read = (text: string) => {
    const f = run(tmpPages([[1, text]]));
    return [f.brlm_issues_3y_total?.value, f.brlm_closed_below_total?.value];
  };
  const head = 'The BRLM associated with the Offer has handled';

  it('does not believe a count cut off at the end of a line (a digit can be lost there)', () => {
    if (!python) return;
    expect(read(`${head} 49 public issues in the past three years out. of which 1\nwith our customers, issues closed below the issue price.`)).toEqual([null, null]);
  });

  it('believes it when the table prints the same figures, without joining digits across lines', () => {
    if (!python) return;
    expect(
      read(`${head} 109 public issues in the past three years, out of which 31\n13 Weighted average issues closed below the issue price.\nTotal 109 31`)
    ).toEqual([109, 31]);
  });

  it("reads a number that sits after the neighbouring column's line", () => {
    if (!python) return;
    expect(
      read(`${head}\nAuditors, pursuant to their certificate dated December 10,\n16 public issues in the three years preceding the RHP, of which 5 closed below their\nissue prices.`)
    ).toEqual([16, 5]);
  });

  it('reads nothing when the sentence splits its total into two counts', () => {
    if (!python) return;
    expect(
      read(`${head} 1 public issues in the current financial year and 1\npublic issues in the preceding two financial years, out of which 1 offer closed below the issue price.`)
    ).toEqual([null, null]);
  });

  it('reads nothing when the second count of a split total sits before the neighbouring column text', () => {
    if (!python) return;
    expect(
      read(`${head} 1 public issues in the current financial year and 1\ncentFY as mentioned in the table\npublic issues in the preceding two financial years, out of which 1 offer closed below the price.`)
    ).toEqual([null, null]);
  });

  it('reads nothing when the table prints another closed-below count for the same issues', () => {
    if (!python) return;
    expect(read(`${head} 49 public issues, out of which 1 issues closed below the issue price.\nTotal 49 11`)).toEqual([null, null]);
  });
});
