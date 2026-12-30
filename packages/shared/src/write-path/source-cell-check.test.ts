import { describe, expect, it } from 'vitest';
import { checkSourceCell, checkSourceCells, type SourceRowInput } from './source-row';

const IPO = '11111111-1111-4111-8111-111111111111';
const READ = '2026-12-30T10:00:00.000Z';
const web = (fields: SourceRowInput['fields'], over: Partial<SourceRowInput> = {}): SourceRowInput => ({
  ipoId: IPO, sourceType: 'NSE', link: 'https://www.nseindia.com/x', dateUnknown: true, readAt: READ, fields, ...over,
});
const doc = (cell: SourceRowInput['fields'][string]) =>
  checkSourceCell('lot_size', cell, { sourceType: 'RHP', link: 'https://www.sebi.gov.in/a.pdf', readAt: READ });

describe.each([
  ['mainboard', { lot_size: 130, price_range_max: 115 }],
  ['NSE SME', { lot_size: 1200, price_range_max: 120 }],
  ['BSE SME', { lot_size: 2000, price_range_max: 60 }],
])('cell-by-cell source check (%s)', (_type, good) => {
  it('passes a web value that has only its link and read time (D48)', () => {
    const fields = Object.fromEntries(Object.entries(good).map(([k, value]) => [k, { status: 'STATED' as const, value }]));
    expect(checkSourceCells(web(fields))).toEqual({ fields, issues: [] });
  });

  it('fails one bad value with no value kept, and keeps every other', () => {
    const out = checkSourceCells(web({
      lot_size: { status: 'STATED', value: good.lot_size },
      price_range_max: { status: 'STATED', value: null, readAt: READ },
      open_date: { status: 'NOT_FOUND', value: '2026-12-30' },
    }));
    expect(out.fields.lot_size).toEqual({ status: 'STATED', value: good.lot_size });
    expect(out.fields.price_range_max).toEqual({ status: 'FAILED', errorCode: 'STATED_VALUE_MISSING', reason: expect.any(String), readAt: READ });
    expect(out.fields.open_date).toEqual({ status: 'FAILED', errorCode: 'NON_STATED_HAS_VALUE', reason: expect.any(String) });
    expect(out.issues.map((i) => i.field)).toEqual(['price_range_max', 'open_date']);
  });
});

describe('cell rules', () => {
  it('a web value without a link or a read time fails', () => {
    expect(checkSourceCells(web({ lot_size: { status: 'STATED', value: 1 } }, { link: null })).issues[0].code).toBe('WEB_URL_MISSING');
    expect(checkSourceCells(web({ lot_size: { status: 'STATED', value: 1 } }, { readAt: null })).issues[0].code).toBe('WEB_FETCH_TIME_MISSING');
  });

  it('a document value needs its line and its page number', () => {
    const quote = 'Bid Lot 130 Equity Shares';
    expect(doc({ status: 'STATED', value: 130, quote, page: 4 })).toBeNull();
    expect(doc({ status: 'STATED', value: 130, page: 4 })?.code).toBe('STATED_QUOTE_MISSING');
    expect(doc({ status: 'STATED', value: 130, quote })?.code).toBe('STATED_LOCATION_MISSING');
    expect(doc({ status: 'STATED', value: 130, quote, pageLink: 'https://www.sebi.gov.in/a.pdf' })?.code).toBe('STATED_LOCATION_MISSING');
  });

  it.each(['NOT_PRINTED', 'NOT_FOUND', 'FAILED'] as const)('%s carries no value', (status) => {
    expect(doc({ status, errorCode: 'FETCH_FAILED' })).toBeNull();
    expect(doc({ status, errorCode: 'FETCH_FAILED', value: 130 })?.code).toBe('NON_STATED_HAS_VALUE');
  });

  it("takes an exchange's share count as a number, against the price and size read with it", () => {
    const row = (shares: unknown, unit: string) => checkSourceCells(web({
      issue_size_shares: { status: 'STATED', value: shares },
      price_range_max: { status: 'STATED', value: 100 },
      lot_size: { status: 'STATED', value: 100 },
      issue_size: { status: 'STATED', value: unit === 'CRORE' ? 10 : 100_000_000, unit },
    }));
    expect(row(1_000_000, 'RUPEE').issues).toEqual([]);
    expect(row('10,00,000', 'CRORE').issues).toEqual([]);
    expect(row(5_000_000, 'RUPEE').issues.map((i) => i.field)).toEqual(['issue_size_shares']);
  });
});
