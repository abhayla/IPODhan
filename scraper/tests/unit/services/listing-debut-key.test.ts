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
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: `id${i}`, slug: `s${i}`, name: `Company ${i} Ltd`, companyName: `Company ${i} Ltd`, listingDate: '2026-12-16' }));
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
    const rows = ['a', 'b', 'c'].map((id) => ({ id, slug: id, name: `Company ${id} Ltd`, companyName: `Company ${id} Ltd`, listingDate: '2026-12-16' }));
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
    const rows = [{ id: 'a', slug: 'a', name: 'Company a Ltd', companyName: 'Company a Ltd', listingDate: '2026-12-16' }];
    const db = { execute: async () => ({ rows }) } as never;
    const out = await runListingDebutKeyFill(db, null, { master: null, nseRows: [] }, '2026-12-24', async () => {
      throw new Error('no BSE file may be read');
    });
    expect(out).toMatchObject({ candidates: 1, unproven: [], failed: [], unread: [] });
  });
});

/** Requirement 1.10: a name BSE shortened needs the proof of the price step before a permanent code is stored. */
describe('a BSE name shortened at 30 characters', () => {
  const day = '2026-12-16';
  const printed = 'Juliet Speciality Chemical Wor';
  const bse = file(LINE.replace('SOBO Films Holding Limited', printed));
  const nse = (prevClose: number, nseName = 'Juliet Speciality Chemical Work') => ({
    state: 'ok' as const, url: 'https://nsearchives.nseindia.com/x.zip',
    rows: [{ ...bse.rows[0], exchange: 'NSE' as const, scripCode: '1', prevClose, name: nseName }],
  });
  const otherNse = { ...nse(102), rows: nse(102).rows.map((r) => ({ ...r, isin: 'INE000A01012' })) };
  const absent = { state: 'absent' as const };
  const failed = { state: 'failed' as const, reason: 'HTTP 503' };
  const ours = {
    listingDate: day, symbol: null, priceBandMin: 100, priceBandMax: 105, listingExchanges: ['NSE', 'BSE'], cutNameShared: false,
  };
  // 29, 30, 31 (similarity still passes) and 33 letters before "Limited", with and without it.
  const names = ['Juliet Speciality Chemical Wor', 'Juliet Speciality Chemical Work', 'Juliet Speciality Chemical Works Company']
    .flatMap((n) => [n, `${n} Limited`]);

  it.each(names)('mainboard %s: an NSE name of 24 letters or more may be cut, so nothing is stored', (name) => {
    const row = { ...ours, name };
    // NSE's daily file cuts or abbreviates long names, so such a row proves nothing about whose security it is.
    for (const file of [nse(102, name), nse(102, name.slice(0, 25)), nse(102, 'JULIET SPEC CHEM LTD'), nse(300, name), otherNse, absent, failed]) {
      expect(bseDebutScrip(row, bse, none, file)).toBeNull();
    }
    expect(bseDebutScrip({ ...row, priceBandMin: null, priceBandMax: null }, bse, none, nse(102, name))).toBeNull();
    const master = indexBseScrips([{ scripCode: '545064', name: `${name.replace(/ Limited$/, '')} Ltd`, isin: 'INE1NXX01015', group: 'MT', status: 'Active' }]);
    expect(bseDebutScrip(row, bse, master, absent)).toMatchObject({ scripCode: '545064', isin: 'INE1NXX01015' });
    expect(bseDebutScrip({ ...row, listingExchanges: null }, bse, none, otherNse)).toBeNull();
  });

  // Tester of PR 2588 (31 Dec): only ANOTHER company, sharing our first 30 letters, is in BSE's file and the scrip
  // master has no name for it. 28 to 55 letters, every segment and NSE state.
  const stem = 'Shree Balaji Agro Food Parks And Cold Chain Logistic';
  const others = [28, 29, 30, 31, 32, 40, 52].flatMap((n) => {
    const own = stem.slice(0, n).trim();
    const printed = `${own} Logistics`.slice(0, 30).trim();
    return [own, `${own} Limited`, `${own} Ltd.`].map((name) => [name, printed] as const);
  });

  it.each(others)('%s: never takes the code of the company BSE prints as %s', (name, printed) => {
    const theirs = file(LINE.replace('SOBO Films Holding Limited', printed));
    const nseRow = (prevClose: number) => ({
      ...nse(prevClose), rows: [{ ...theirs.rows[0], exchange: 'NSE' as const, name: 'SHREE BALAJI AGRO LOG LTD', prevClose }],
    });
    for (const listingExchanges of [['BSE'], ['NSE', 'BSE'], null]) {
      for (const nseFile of [nseRow(102), nseRow(300), otherNse, absent, failed]) {
        expect(bseDebutScrip({ ...ours, name, listingExchanges }, theirs, none, nseFile)).toBeNull();
      }
    }
  });

  // Review W4: NSE prints at most 25 characters (trailing space trimmed), so its name of another company can read as
  // ours. Only that company is in BSE's file; our own security may or may not have a row in NSE's.
  const sizes = [23, 24, 25, 26, 27].flatMap((n) => ['Limestone', 'Limitless', 'Lime'].map((word) => [n, word] as const));
  const long = 'Juliet Speciality Chemical Works';

  it.each(sizes)('our name %i characters, the other adds "%s": no code through a cut NSE name', (n, word) => {
    const own = long.slice(0, n).trim();
    const other = `${own} ${word} Mines Limited`;
    const theirs = file(LINE.replace('SOBO Films Holding Limited', other.slice(0, 30).trim()));
    const theirNse = { ...theirs.rows[0], exchange: 'NSE' as const, scripCode: '1', prevClose: 102, name: other.slice(0, 25).trim() };
    const ourNse = { ...theirNse, isin: 'INE000A01012', name: own.slice(0, 25).trim() };
    for (const rows of [[theirNse], [theirNse, ourNse]]) {
      for (const name of [own, `${own} Limited`]) {
        const read = { ...nse(102), rows };
        expect(bseDebutScrip({ ...ours, name }, theirs, none, read)).toBeNull();
      }
    }
  });

  // Our own row is printed cut and held; the look-alike's whole name must not become the only candidate.
  it.each([[['BSE']], [['NSE', 'BSE']], [null]])('two companies that read alike on one day store nothing (%j)', (listingExchanges) => {
    const other = LINE.replace('545064', '545065').replace('INE1NXX01015', 'INE000A01012')
      .replace('SOBO Films Holding Limited', 'Juliet Speciality Chemicals Work Limited');
    const two = file(LINE.replace('SOBO Films Holding Limited', printed), other);
    const row = { ...ours, name: 'Juliet Speciality Chemical Work Limited', listingExchanges };
    expect(bseDebutScrip(row, two, none, absent)).toBeNull();
  });

  const name = 'Juliet Speciality Chemical Work';

  it('NSE SME never takes a BSE code by a shortened name', () => {
    for (const file of [nse(102), otherNse, absent, failed]) {
      expect(bseDebutScrip({ ...ours, name, listingExchanges: ['NSE'] }, bse, none, file)).toBeNull();
    }
  });

  it('BSE SME takes a shortened name only with a whole scrip-master name that reads as ours', () => {
    const row = { ...ours, name, listingExchanges: ['BSE'] };
    const held: string[] = [];
    for (const file of [nse(102), otherNse, absent, failed]) expect(bseDebutScrip(row, bse, none, file, held)).toBeNull();
    expect(held).toContainEqual(expect.stringContaining('no whole BSE name'));
    const master = indexBseScrips([{ scripCode: '545064', name: `${name} Ltd`, isin: 'INE1NXX01015', group: 'MT', status: 'Active' }]);
    expect(bseDebutScrip(row, bse, master, absent)).toMatchObject({ scripCode: '545064' });
  });

  it('refuses a name two of our companies share, or another stored symbol', () => {
    expect(bseDebutScrip({ ...ours, name, cutNameShared: true }, bse, none, nse(102))).toBeNull();
    expect(bseDebutScrip({ ...ours, name, symbol: 'JULIET' }, bse, none, nse(102))).toBeNull();
  });

  // The scrip master's full name of that ISIN outranks the shortened line: here it is another company.
  it.each([['BSE'], ['NSE', 'BSE']])('a contradicting full name in the scrip master refuses (%s)', (...listingExchanges) => {
    const master = (printedName: string) => indexBseScrips([{ scripCode: '545064', name: printedName, isin: 'INE1NXX01015', group: 'MT', status: 'Active' }]);
    for (const ourName of ['Juliet Speciality Chemical Works Limited', 'Juliet Speciality Chemical Work Limited']) {
      const row = { ...ours, name: ourName, listingExchanges };
      expect(bseDebutScrip(row, bse, master('Juliet Speciality Chemical Worldwide Ltd'), nse(102))).toBeNull();
      expect(bseDebutScrip(row, bse, master(ourName.replace('Limited', 'Ltd')), nse(102))).toMatchObject({ scripCode: '545064' });
    }
  });

  // The line is cut at 30, so a longer name is a whole one even when it does not end in Ltd (review W3).
  it.each([['BSE'], ['NSE', 'BSE']])('a contradicting scrip-master name over 30 letters without Ltd refuses (%s)', (...listingExchanges) => {
    const other = indexBseScrips([{ scripCode: '545064', name: 'Juliet Speciality Chemical Worldwide', isin: 'INE1NXX01015', group: 'MT', status: 'Active' }]);
    const row = { ...ours, name: 'Juliet Speciality Chemical Works Limited', listingExchanges };
    expect(bseDebutScrip(row, bse, other, nse(102))).toBeNull();
  });

  it('an NSE-only IPO held on a failed NSE read is not retried for it', async () => {
    const rows = [{ id: 'a', slug: 'juliet', name, companyName: name, listingDate: day, listingExchanges: ['NSE'] }];
    const db = { execute: async () => ({ rows }) } as never;
    const out = await runListingDebutKeyFill(db, null, { master: none, nseRows: [] }, day, async (e) => (e === 'BSE' ? bse : failed));
    expect(out).toMatchObject({ unread: [], failed: [], unproven: ['juliet'] });
    expect(out.held).toEqual([expect.stringContaining('does not list on BSE')]);
  });

  const run = async (nseRead: 'ok' | 'failed' | 'absent', companies: string[] = [name]) => {
    let writes = 0;
    let call = 0;
    const rows = [{ id: 'a', slug: 'juliet', name, listingDate: day, listingExchanges: ['NSE', 'BSE'], priceBandMin: 100, priceBandMax: 105, symbol: null }];
    const db = {
      execute: async () => ({ rows: call++ === 0 ? rows : companies.map((companyName, i) => ({ id: i ? `x${i}` : 'a', companyName })) }),
      transaction: async () => { writes++; return []; },
    } as never;
    const out = await runListingDebutKeyFill(db, null, { master: none, nseRows: [] }, day, async (exchange) => {
      if (exchange === 'BSE') return bse;
      return nseRead === 'ok' ? nse(102) : nseRead === 'failed' ? failed : absent;
    });
    return { out, writes };
  };

  it('the run stores nothing, says why and retries only a failed read', async () => {
    const read = await run('ok');
    expect(read.writes).toBe(0);
    expect(read.out.held).toEqual([expect.stringContaining('whole name')]);
    const down = await run('failed');
    expect(down.writes).toBe(0);
    expect(down.out.unread).toEqual(['a']);
    expect(down.out.held).toEqual([expect.stringContaining('juliet: shortened name, NSE file not read')]);
    const late = await run('absent');
    expect(late.writes).toBe(0);
    expect(late.out.unread).toEqual([]);
    expect(late.out.held).toHaveLength(1);
  });

  it('the run refuses a name shortened alike for two of our companies', async () => {
    const two = await run('ok', [name, 'Juliet Speciality Chemical Worth']);
    expect(two.writes).toBe(0);
  });
});
