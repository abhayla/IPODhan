import { describe, expect, it } from 'vitest';
import { bseDebutScrip, nseListedScrip, runListingDebutKeyFill } from '../../../src/services/listing-debut-key.js';
import { parseDailyFile } from '../../../src/services/listing-day-price.js';
import { indexBseScrips } from '../../../src/scrapers/bse-scrip-master.js';

// Real lines of BSE's EQ_ISINCODE files of 16 Feb 2022 and 2 Dec 2020 (read 24 Dec 2026).
const HEADER = 'SC_CODE,SC_NAME,SC_GROUP,SC_TYPE,OPEN,HIGH,LOW,CLOSE,LAST,PREVCLOSE,NO_TRADES,NO_OF_SHRS,NET_TURNOV,TDCLOINDI,ISIN_CODE,TRADING_DATE,FILLER2,FILLER3';
const file = (line: string) => ({ state: 'ok' as const, url: 'https://www.bseindia.com/x.zip', rows: parseDailyFile(`${HEADER}\n${line}`, 'BSE')! });
const MARUTI = file('543464,MARUTIIPL   ,MT,Q,68.50,71.90,68.50,71.90,71.90,0.00,275,706000,49173000.00,,INE0JSJ01014,16-Feb-22,,');
const NETPIX = file('543247,NETPIX      ,TS,Q,30.15,30.15,30.00,30.05,30.05,0.00,10,40000,1202800.00,,INE0D5F01013,02-Dec-20,,');
const master = indexBseScrips([{ scripCode: '543464', name: 'Maruti Interior Products Ltd', isin: 'INE0JSJ01014', group: 'M', status: 'Active' }]);
const none = indexBseScrips([]);
const maruti = { name: 'MARUTI INTERIOR PRODUCTS LTD', listingDate: '2022-02-16' };
const netpix = { name: 'NET PIX SHORTS DIGITAL MEDIA LTD', listingDate: '2020-12-02' };

describe('OD-327: a listed IPO with no code is proven by name and listing date together', () => {
  it('takes the BSE debut of that day by the full name the scrip master holds', () => {
    expect(bseDebutScrip(maruti, MARUTI, master)).toMatchObject({ scripCode: '543464', isin: 'INE0JSJ01014' });
  });

  it('takes a company the master no longer holds by the short code that starts its name', () => {
    expect(bseDebutScrip(netpix, NETPIX, none)).toMatchObject({ scripCode: '543247', isin: 'INE0D5F01013' });
    // "MARUTIIPL" is not the start of the name, so without the full name nothing is taken.
    expect(bseDebutScrip(maruti, MARUTI, none)).toBeNull();
  });

  it('takes nothing on another date, another name, or a day that is not the first', () => {
    expect(bseDebutScrip({ ...netpix, listingDate: '2020-12-03' }, NETPIX, none)).toBeNull();
    expect(bseDebutScrip({ ...netpix, name: 'Network People Services Ltd' }, NETPIX, none)).toBeNull();
    const traded = { ...NETPIX, rows: NETPIX.rows.map((r) => ({ ...r, prevClose: 30 })) };
    expect(bseDebutScrip(netpix, traded, none)).toBeNull();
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
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: `id${i}`, slug: `s${i}`, name: `Company ${i} Ltd`, listingDate: '2022-02-16' }));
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
    const seen = new Set<string>();
    for (const day of ['2026-12-24', '2026-12-25', '2026-12-26']) {
      const out = await runListingDebutKeyFill(db, null, { master: none, nseRows: [] }, day, async () => ({ state: 'absent' }));
      out.unproven.forEach((s) => seen.add(s));
    }
    expect(seen.size).toBe(25);
  });
});
