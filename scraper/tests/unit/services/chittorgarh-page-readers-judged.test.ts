import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChittorgarhPageNotOwn, makeJudgedPageFetch } from '../../../src/services/page-link-gate.js';
import { loadWitness } from '../../../src/services/second-site-financials.js';

/**
 * Requirement 2A.5 (D43): every reader of a Chittorgarh page goes through the one page judge. A new reader that
 * fetches a page and does not judge it fails here.
 */
const SRC = fileURLToPath(new URL('../../../src', import.meta.url));

const FETCHES = /fetchChittorgarhDetailHtml|cgPages|deps\.fetch(Detail)?Html\b|await fetchHtml\(|chittorgarh\.com\/ipo\/\$\{/;
/** A call of the judge, or of a wrapper that only hands back a page the judge passed. */
const JUDGES = /\b(makePageJudge|makeJudgedPageFetch|pageIsOwn|judgePage)\)?\(/;

const NOT_A_READER: Record<string, string> = {
  'index.ts': 'wiring only: hands the fetch to the steps listed here',
  'scrapers/chittorgarh-detail-sector.ts': 'the fetch itself',
  'services/chittorgarh-page-reader.ts': 'the fetch cache itself',
  'services/page-link-gate.ts': 'the judge',
  'services/page-link-judge.ts': 'the judge',
  'services/chittorgarh-page-link.ts': 'the link pass: hands the fetch to the judge',
  'services/second-site-financials.ts': 'takes its fetch from filing-persist-deps, which passes a judged one',
  'scripts/backfill-description-sector.ts': 'hand-run history tool, no scheduled caller',
  'scripts/ingest-historical-ipo.ts': 'hand-run history tool, no scheduled caller',
};

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
const code = (path: string) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

describe('2A.5: no Chittorgarh page is read without the page judge', () => {
  const readers = files(SRC)
    .filter((f) => FETCHES.test(code(f)))
    .map((f) => relative(SRC, f).split('\\').join('/'))
    .filter((f) => !(f in NOT_A_READER))
    .sort();

  it('finds the readers it is meant to guard', () => {
    expect(readers.length).toBeGreaterThanOrEqual(12);
  });

  it('every reader calls the judge', () => {
    expect(readers.filter((f) => !JUDGES.test(code(join(SRC, f))))).toEqual([]);
  });

  it('only the page fetch and the named report readers use the Chittorgarh transport', () => {
    const users = files(SRC)
      .filter((f) => /\bchittorgarhFetch\(/.test(code(f)))
      .map((f) => relative(SRC, f).split('\\').join('/'))
      .sort();
    expect(users).toEqual([
      'scrapers/chittorgarh-detail-sector.ts', // the one page fetch, guarded by the readers test above
      'scrapers/chittorgarh-document-scraper.ts', // report reads, no IPO page
      'scrapers/chittorgarh-listing-scraper.ts', // report reads
      'scrapers/chittorgarh-scraper.ts', // report reads
      'scrapers/nse-host-guard.ts', // the transport itself
      'services/promoter-holding-check.ts', // report 118 list; its pages go through deps.fetchHtml and the judge
    ]);
  });

  it('the filing path gives the second-site check a judged fetch, never the raw one', () => {
    expect(code(join(SRC, 'services/filing-persist-deps.ts'))).toMatch(/secondSiteFetch: makeJudgedPageFetch\(/);
  });
});

describe('the judged page fetch used by the second-site check', () => {
  const url = 'https://www.chittorgarh.com/ipo/x-ipo/1/';
  const dbHolding = (...ids: string[]) => ({ execute: async () => ({ rows: ids.map((id) => ({ id })) }) }) as never;

  it('gives no figure from a page the judge refuses', async () => {
    const fetch = makeJudgedPageFetch(dbHolding('a'), async () => '<html></html>', async () => false);
    await expect(fetch(url)).rejects.toThrow(ChittorgarhPageNotOwn);
    const witness = await loadWitness({ status: 'OPEN', verifierUrl: url }, fetch);
    expect(witness).toMatchObject({ refused: expect.stringContaining('not this IPO') });
  });

  it('hands on a page the judge passes, judged for the row that holds the link', async () => {
    const asked: unknown[] = [];
    const fetch = makeJudgedPageFetch(dbHolding('a'), async () => 'page', async (...a) => { asked.push(a); return true; });
    await expect(fetch(url)).resolves.toBe('page');
    expect(asked).toEqual([['a', url, 'page']]);
  });

  it('refuses a link no row or two rows hold, without reading it', async () => {
    let reads = 0;
    for (const db of [dbHolding(), dbHolding('a', 'b')]) {
      const fetch = makeJudgedPageFetch(db, async () => { reads++; return 'page'; }, async () => true);
      await expect(fetch(url)).rejects.toThrow(ChittorgarhPageNotOwn);
    }
    expect(reads).toBe(0);
  });
});
