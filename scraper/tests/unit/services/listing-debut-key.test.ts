import { describe, expect, it } from 'vitest';
import { bseDebutScrip, nseListedScrip, runListingDebutKeyFill } from '../../../src/services/listing-debut-key.js';
import { parseDailyFile } from '../../../src/services/listing-day-price.js';
import { indexBseScrips } from '../../../src/scrapers/bse-scrip-master.js';

// The real Sobo Films line of BSE's daily equity file of 16 Dec 2026 (read 24 Dec 2026).
const HEADER = 'TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd,SsnId,NewBrdLotQty,Rmks,Rsvd1,Rsvd2,Rsvd3,Rsvd4';
const LINE = '2026-12-16,2026-12-16,CM,BSE,STK,545064,INE1NXX01015,SOBO,MT,,,,,SOBO Films Holding Limited,79.00,79.00,79.00,79.00,79.00,0.00,,79.00,,,348800,27555200.00,79,F1,1600,,,,,';
const file = (...lines: string[]) => ({ state: 'ok' as const, url: 'https://www.bseindia.com/x.csv', rows: parseDailyFile([HEADER, ...lines].join('\n'), 'BSE')! });
const SOBO = file(LINE);
const none = indexBseScrips([]);
const sobo = { name: 'Sobo Films Holdings', listingDate: '2026-12-16' };

describe('OD-393: a just-listed IPO with no code is proven by name and listing date together', () => {
  it('takes the BSE debut of that day by name', () => {
    expect(bseDebutScrip(sobo, SOBO, none)).toMatchObject({ scripCode: '545064', isin: 'INE1NXX01015' });
    // The scrip master's short spelling does not hide the file's full one.
    const master = indexBseScrips([{ scripCode: '545064', name: 'SOBO', isin: 'INE1NXX01015', group: 'MT', status: 'Active' }]);
    expect(bseDebutScrip(sobo, SOBO, master)).toMatchObject({ scripCode: '545064' });
  });

  it('refuses a near match, another date, a day that is not the first, and two candidates', () => {
    expect(bseDebutScrip({ ...sobo, name: 'Soho Films Holdings' }, SOBO, none)).toBeNull();
    expect(bseDebutScrip({ ...sobo, listingDate: '2026-12-17' }, SOBO, none)).toBeNull();
    const traded = { ...SOBO, rows: SOBO.rows.map((r) => ({ ...r, prevClose: 81 })) };
    expect(bseDebutScrip(sobo, traded, none)).toBeNull();
    const twin = file(LINE, LINE.replace('545064', '545065').replace('INE1NXX01015', 'INE000A01012'));
    expect(bseDebutScrip(sobo, twin, none)).toBeNull();
  });

  // Real Camlin Fine rights entitlement ISIN and code, printed by BSE with the company's own name (first day, previous close 0).
  const camlin = { name: 'Camlin Fine Sciences Limited', listingDate: '2026-12-16' };
  const camlinLine = (code: string, isin: string) =>
    LINE.replace('545064', code).replace('INE1NXX01015', isin).replace('SOBO Films Holding Limited', 'Camlin Fine Sciences Limited');

  it('never takes a rights entitlement, a preference share or a debenture, even alone under the company name', () => {
    for (const isin of ['INE052I20024', 'INE052I04028', 'INE052I07021']) {
      expect(bseDebutScrip(camlin, file(camlinLine('751171', isin)), none), isin).toBeNull();
      const nse = [{ symbol: 'CAMLIN', name: camlin.name, listingIso: camlin.listingDate, isin, board: 'MAIN' as const }];
      expect(nseListedScrip(camlin, nse), isin).toBeNull();
    }
    const both = file(camlinLine('751171', 'INE052I20024'), camlinLine('532834', 'INE052I01016'));
    expect(bseDebutScrip(camlin, both, none)).toMatchObject({ isin: 'INE052I01016', scripCode: '532834' });
  });

  it('takes an NSE listing only when its listing date agrees', () => {
    const nse = [{ symbol: 'CMSINFO', name: 'CMS Info Systems Limited', listingIso: '2021-12-31', isin: 'INE925R01014', board: 'MAIN' as const }];
    const row = { name: 'CMS Info Systems Limited', listingDate: '2021-12-31' };
    expect(nseListedScrip(row, nse)).toMatchObject({ isin: 'INE925R01014', exchange: 'NSE' });
    expect(nseListedScrip({ ...row, listingDate: '2021-12-30' }, nse)).toBeNull();
  });

  it('never takes a bank for another that shares most of its name, in either direction', () => {
    const line = (name: string, isin: string) => ({ symbol: 'X', name, listingIso: '2024-02-14', isin, board: 'MAIN' as const });
    const capital = line('Capital Small Finance Bank Limited', 'INE646H01017');
    const jana = line('Jana Small Finance Bank Limited', 'INE953L01027');
    const row = (name: string) => ({ name, listingDate: '2024-02-14' });
    expect(nseListedScrip(row(capital.name), [jana])).toBeNull();
    expect(nseListedScrip(row(jana.name), [capital])).toBeNull();
    expect(nseListedScrip(row(capital.name), [capital, jana])).toMatchObject({ isin: 'INE646H01017' });
    expect(nseListedScrip(row(jana.name), [capital, jana])).toMatchObject({ isin: 'INE953L01027' });
  });

  it('walks the unmatched rows in turn and reports a file it could not read', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: `id${i}`, slug: `s${i}`, name: `Company ${i} Ltd`, listingDate: '2026-12-16' }));
    const db = { execute: async () => ({ rows }) } as never;
    const read = async (day: string) => {
      const asked: string[] = [];
      const out = await runListingDebutKeyFill(db, null, { master: none, nseRows: [] }, day, async (_e, d) => {
        asked.push(d);
        return { state: 'failed', reason: 'HTTP 503' };
      });
      return { asked: asked.length, out };
    };
    const first = await read('2026-12-24');
    expect(first.asked).toBe(10);
    expect(first.out).toMatchObject({ candidates: 25, sourceError: 'HTTP 503' });
    expect(first.out.unread).toHaveLength(10);
    const seen = new Set<string>();
    for (const day of ['2026-12-24', '2026-12-25', '2026-12-26']) {
      const out = await runListingDebutKeyFill(db, null, { master: none, nseRows: [] }, day, async () => ({ state: 'absent' }));
      out.unproven.forEach((s) => seen.add(s));
    }
    expect(seen.size).toBe(25);
  });

  it('on a retry reads only the files of the IPOs it is given', async () => {
    const rows = ['a', 'b', 'c'].map((id) => ({ id, slug: id, name: `Company ${id} Ltd`, listingDate: '2026-12-16' }));
    const db = { execute: async () => ({ rows }) } as never;
    const asked: string[] = [];
    const out = await runListingDebutKeyFill(db, null, { master: none, nseRows: [] }, '2026-12-24', async () => {
      asked.push('file');
      return { state: 'absent' };
    }, ['b']);
    expect(asked).toHaveLength(1);
    expect(out).toMatchObject({ unproven: ['b'], unread: [] });
  });

  it('without the scrip master still looks at NSE, and reads no BSE file', async () => {
    const rows = [{ id: 'a', slug: 'a', name: 'Company a Ltd', listingDate: '2026-12-16' }];
    const db = { execute: async () => ({ rows }) } as never;
    const out = await runListingDebutKeyFill(db, null, { master: null, nseRows: [] }, '2026-12-24', async () => {
      throw new Error('no BSE file may be read');
    });
    expect(out).toMatchObject({ candidates: 1, unproven: [], failed: [], unread: [] });
  });
});

/** Requirement 1.10: a name BSE shortened stores no permanent code by itself; a whole name does. */
describe('a BSE name shortened at 30 characters', () => {
  const day = '2026-12-16';
  const printedAs = (name: string) => file(LINE.replace('SOBO Films Holding Limited', name));
  const master = (name: string) => indexBseScrips([{ scripCode: '545064', name, isin: 'INE1NXX01015', group: 'MT', status: 'Active' }]);
  const stem = 'Shree Balaji Agro Food Parks And Cold Chain Logistic';
  // Our company, or another sharing our first 30 letters: the shortened line cannot tell them apart.
  const cut = [28, 29, 30, 31, 32, 40, 52].flatMap((n) => {
    const own = stem.slice(0, n).trim();
    const printed = `${own} Logistics`.slice(0, 30).trim();
    return [own, `${own} Limited`, `${own} Ltd.`].map((name) => [name, printed] as const);
  });
  // Tester of PR 2588: NSE's hand-shortened name read as ours, because the matcher drops these words.
  cut.push(['Sri Venkateswara Foods and Company Limited', 'Sri Venkateswara Foods and Com']);

  it.each(cut)('%s: stores nothing from the line BSE prints as %s', (name, printed) => {
    expect(bseDebutScrip({ name, listingDate: day }, printedAs(printed), none)).toBeNull();
  });

  const ourName = 'Juliet Speciality Chemical Works Limited';
  const printed = ourName.slice(0, 30);

  it.each([ourName, ourName.replace('Limited', 'Ltd'), ourName.replace(' Limited', '')])('takes the whole scrip-master name %s', (whole) => {
    const row = { name: ourName, listingDate: day };
    expect(bseDebutScrip(row, printedAs(printed), master(whole))).toMatchObject({ scripCode: '545064', isin: 'INE1NXX01015' });
  });

  it('refuses when the whole scrip-master name is another company', () => {
    const row = { name: ourName, listingDate: day };
    expect(bseDebutScrip(row, printedAs(printed), master('Juliet Speciality Chemical Worldwide Ltd'))).toBeNull();
  });

  // Our own line is shortened; the look-alike with a whole name must not become the only candidate.
  it('two companies that read alike on one day store nothing', () => {
    const other = LINE.replace('545064', '545065').replace('INE1NXX01015', 'INE000A01012')
      .replace('SOBO Films Holding Limited', 'Juliet Speciality Chemicals Work Limited');
    const two = file(LINE.replace('SOBO Films Holding Limited', 'Juliet Speciality Chemical Wor'), other);
    expect(bseDebutScrip({ name: 'Juliet Speciality Chemical Work Limited', listingDate: day }, two, none)).toBeNull();
  });
});
