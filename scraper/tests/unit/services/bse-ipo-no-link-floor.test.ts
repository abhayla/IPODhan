/**
 * E-bse-ipo-no-gap, 24 Dec 2026 prod dry run: 0 links, and black-opal-consultants-ltd came out NO_MATCH. The number
 * window's floor was the lowest number already bound to a recent row (8089 - 10), so every keyless row, all of which
 * sit below it, was never read. The records are BSE's own (GetMkt_ISSUE_BBS_IPO, read 24 Dec 2026), 7750..8100.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { repairNumberRange } from '../../../src/services/bse-ipo-no-link-plan.js';
import { runBseKeyPass } from '../../../src/services/bse-ipo-no-link.js';
import type { BSEDetailRow } from '../../../src/scrapers/bse-api-scraper.js';

const RECORDS = JSON.parse(readFileSync(new URL('../../fixtures/bse/issue-records-7750-8100.json', import.meta.url), 'utf8')) as Record<string, BSEDetailRow>;
const fetchDetail = async (n: number) => RECORDS[String(n)] ?? null;

const stored = (slug: string, companyName: string, openDate: string, closeDate: string, priceMax: string, lotSize: number, o: Record<string, unknown> = {}) => ({
  id: slug, slug, companyName, status: 'LISTED', openDate, closeDate, priceMax, lotSize, inScope: true,
  scraper_locked: false, hidden_at: null, hasBseKey: false, needsPerson: false, bseIpoNo: null, activeKeyNo: null, keys: null, ...o,
});
const BLACK_OPAL = stored('black-opal-consultants-ltd', 'BLACK OPAL CONSULTANTS LIMITED', '2026-09-29', '2026-10-01', '197', 600, { bseIpoNo: 8017 });
const SOLLFEGE = stored('sollfege-smart-electronics-ltd', 'SOLLFEGE SMART ELECTRONICS LIMITED', '2026-09-30', '2026-10-05', '55', 2000);
const DEEPA = stored('deepa-jewellers-ltd', 'Deepa Jewellers Limited', '2026-09-01', '2026-09-03', '177', 84);

/** Production's shape on 24 Dec: the only bound numbers of recent rows are at 8089 and above. */
const BOUND = [{ value: '8089', openDate: '2026-11-02' }, { value: '8174', openDate: '2026-12-28' }];
const fakeDb = (rows: Record<string, unknown>[]) => {
  let call = 0;
  return { execute: async () => ({ rows: call++ === 0 ? rows : BOUND }) } as never;
};
const derived = () => {
  const w = repairNumberRange(BOUND.map((b) => Number(b.value)), BOUND.map((b) => Number(b.value)), null, null)!;
  return Array.from({ length: w.hi - w.lo + 1 }, (_, i) => w.hi - i);
};
const pass = (rows: Record<string, unknown>[], o: Partial<Parameters<typeof runBseKeyPass>[0]> = {}) =>
  runBseKeyPass({ db: fakeDb(rows), today: '2026-12-24', apply: false, mode: 'repair', numbers: derived(), readCap: 1000, fetchDetail, paceMs: 0, ...o });
const verdicts = (res: Awaited<ReturnType<typeof pass>>) => Object.fromEntries(res.decisions.map((d) => [d.row.slug, d.verdict]));

describe('the read goes down to the rows it judges, not to the lowest number already bound', () => {
  it('the real records below the bound numbers are read and judged', async () => {
    const res = await pass([BLACK_OPAL, SOLLFEGE, DEEPA]);
    expect(verdicts(res)).toEqual({
      'black-opal-consultants-ltd': 'AMBIGUOUS',
      'sollfege-smart-electronics-ltd': 'AMBIGUOUS',
      'deepa-jewellers-ltd': 'LINK',
    });
    expect(res.decisions.find((d) => d.row.slug === 'deepa-jewellers-ltd')?.detail?.ipoNo).toBe(7922);
    expect(res.incomplete).toBeNull();
  });

  it('a cap that stops the read above the oldest row links nothing and never says NO_MATCH by silence', async () => {
    const res = await pass([DEEPA], { readCap: 180 });
    expect(res.incomplete).toMatch(/2026-09-01/);
    expect(res.linked).toBe(0);
    expect(res.counts.LINK).toBeUndefined();
  });

  it('a row older than the read covers is SKIPPED with a reason, not NO_MATCH', async () => {
    const skipped: string[] = [];
    const old = stored('old-co-ltd', 'Old Co Limited', '2024-01-10', '2024-01-12', '100', 100);
    const res = await pass([DEEPA, old], { onSkip: (r, why) => skipped.push(`${r.slug}: ${why}`) });
    expect(verdicts(res)).toEqual({ 'deepa-jewellers-ltd': 'LINK' });
    expect(skipped).toEqual([expect.stringMatching(/^old-co-ltd: opened before/)]);
  });

  it('the daily pass reads down to a row it judges that lies below the bound numbers', async () => {
    const res = await pass([DEEPA], { mode: 'live', numbers: undefined, readCap: 400, today: '2026-10-01' });
    expect(verdicts(res)).toEqual({ 'deepa-jewellers-ltd': 'LINK' });
  });

  it('a second record above the top of the window is still read', async () => {
    const top = { ...RECORDS['7922'] };
    const res = await pass([DEEPA], { fetchDetail: async (n) => (n === 8200 || n === 8225 ? top : fetchDetail(n)) });
    expect(verdicts(res)).toEqual({ 'deepa-jewellers-ltd': 'AMBIGUOUS' });
  });
});

describe('--from and --to', () => {
  it('widen the window whichever way round they are typed (24 Dec: from 7850 to 8175 did nothing)', () => {
    expect(repairNumberRange([8089, 8174], [8089, 8174], 7850, 8175)).toEqual({ hi: 8204, lo: 7850 });
    expect(repairNumberRange([8089, 8174], [8089, 8174], 8175, 7850)).toEqual({ hi: 8204, lo: 7850 });
  });
});
