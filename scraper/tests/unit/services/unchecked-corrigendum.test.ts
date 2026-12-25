import fs from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import {countingNotices,hasUncheckedCorrigendum,isCorrigendum,noticeDate} from '../../../src/services/unchecked-corrigendum';

// The document rows ipodhan.com serves for Apar Advertisers and for an IPO with no corrigendum (24 Dec 2026).
const APAR = [
  { type: 'RHP', url: 'https://www.bseindia.com/downloads/ipo/RHPANDGID_171220262003.zip' },
  { type: 'RHP', url: 'https://www.bseindia.com/downloads/ipo/Corrigendum to RHP-AAL_171220262003.zip' },
];
const LALBABA = [{ type: 'RHP', url: 'https://nsearchives.nseindia.com/content/ipo/RHP_LALBABA.zip' }];
const db = (rows: unknown[]) => ({ execute: vi.fn(async () => ({ rows })) });

describe('hasUncheckedCorrigendum', () => {
  it('finds a corrigendum filed under the RHP type by its file name', async () => {
    expect(await hasUncheckedCorrigendum(db(APAR), 'ipo')).toBe(true);
  });

  it('finds one by its document type', () => {
    expect(isCorrigendum({ type: 'CORRIGENDUM', url: 'https://example.invalid/notice.pdf' })).toBe(true);
  });

  it('is false for an IPO with the offer document alone', async () => {
    expect(await hasUncheckedCorrigendum(db(LALBABA), 'ipo')).toBe(false);
  });
});

describe('an addendum', () => {
  it('counts as unchecked, like a corrigendum', () => {
    expect(isCorrigendum({ type: 'ADDENDUM', url: 'https://example.invalid/Addendum_APPL_23012026.pdf' })).toBe(true);
  });

  it('does not count when it is really a price band advertisement stored as one', () => {
    expect(isCorrigendum({ type: 'ADDENDUM', url: 'https://example.invalid/PriceBandAdvertisement.pdf' })).toBe(false);
    expect(isCorrigendum({ type: 'ADDENDUM', url: 'https://example.invalid/a.pdf', title: 'Price Band Advertisement' })).toBe(false);
  });
});

const fixture = (name: string): string[] =>
  JSON.parse(fs.readFileSync(new URL(`../../fixtures/corrigendum/${name}.json`, import.meta.url), 'utf8')).pages;

describe('after the notices are read', () => {
  const rhp = { type: 'RHP', url: 'https://x/RHP.zip', filing_date: '2026-12-11' };
  const notice = (name: string, filing_date = '2026-12-16') => ({
    type: 'CORRIGENDUM',
    url: `https://x/${name}.pdf`,
    filing_date,
    pages: fixture(name),
  });

  it.each(['ecofuel', 'fibe'])('%s: no share figure is touched, so the hold lifts', async (name) => {
    expect(await hasUncheckedCorrigendum(db([rhp, notice(name)]), 'ipo')).toBe(false);
  });

  it('Apar: the offer figures are touched, so the old filing stays held', async () => {
    expect(await hasUncheckedCorrigendum(db([rhp, notice('apar')]), 'ipo')).toBe(true);
  });

  it('a correction older than the prospectus does not hold its figures (APPL, January 2026 addendum)', async () => {
    const addendum = { type: 'ADDENDUM', url: 'https://x/Addendum_APPL_23012026_20261214203813.pdf' };
    const final = { type: 'PROSPECTUS', url: 'https://x/Prospectus.pdf', filing_date: '2026-12-20' };
    expect(await hasUncheckedCorrigendum(db([final, addendum]), 'ipo')).toBe(false);
    expect(await hasUncheckedCorrigendum(db([rhp, { ...addendum, url: 'https://x/a.pdf', filing_date: '2026-12-15' }]), 'ipo')).toBe(true);
  });

  it('the zip row stops counting once the notice inside it has its own row', () => {
    const zip = { type: 'RHP', url: 'https://x/Corrigendum to RHP.zip' };
    const member = { type: 'CORRIGENDUM', url: 'https://x/Corrigendum to RHP.zip#member=Financial%20Express.pdf' };
    expect(countingNotices([zip, member])).toEqual([member]);
  });
});

describe('the offer document inside a correction zip', () => {
  const zip = 'https://x/Corrigendum to RHP-AAL.zip';
  it('is not a notice', () => {
    expect(isCorrigendum({ type: 'RHP', url: `${zip}#member=RHP-AAL.pdf` })).toBe(false);
    expect(isCorrigendum({ type: 'CORRIGENDUM', url: `${zip}#member=Financial%20Express.pdf` })).toBe(true);
  });
});

describe('the date of a notice inside a zip', () => {
  it.each([
    ['https://x/Corrigendum to RHP-AAL_171220262003.zip#member=Financial%20Express.pdf', '2026-12-17'],
    ['https://x/RATIOS.zip#member=Ad_FE_Pg2_09.12.2026.pdf', '2026-12-09'],
  ])('%s', (url, date) => {
    expect(noticeDate({ type: 'CORRIGENDUM', url })).toBe(date);
  });

  it('an undated notice stored before a later prospectus no longer counts', () => {
    const notice = { type: 'CORRIGENDUM', url: 'https://x/RHP.zip#member=Corrigendum.pdf', seen_date: '2026-12-10' };
    const prospectus = { type: 'PROSPECTUS', url: 'https://x/p.pdf', filing_date: '2026-12-20' };
    expect(countingNotices([notice, prospectus])).toEqual([]);
    expect(countingNotices([notice])).toEqual([notice]);
  });
});
