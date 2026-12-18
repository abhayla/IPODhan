// E-child-quote-fetcher-mapping: the BSE and NSE fetchers serve listing_performance.current_price_bse / _nse
// from the exchange quote readers (post-listing-quote.ts). Before this, both answered CHECK_FAILED NO_MAPPING.
import { describe, it, expect, vi } from 'vitest';
import { buildBseFetcher, BseFieldFetcherState, BSE_SERVEABLE_FIELDS } from '../../../src/services/field-plan-walk-bse-fetcher.js';
import { buildNseFetcher, NseFieldFetcherState, NSE_SERVEABLE_FIELDS } from '../../../src/services/field-plan-walk-nse-fetcher.js';
import type { QuoteOutcome } from '../../../src/scrapers/post-listing-quote.js';

const IPO_ID = '00000000-0000-4000-8000-0000000660b1';
const asOf = new Date('2026-12-18T09:30:00Z');
const price = (exchange: 'NSE' | 'BSE', p: number): QuoteOutcome => ({ kind: 'price', exchange, price: p, asOf, asOfText: 'x', calls: 1 });
const repo = (ipo: Record<string, unknown>) => ({ findById: vi.fn().mockResolvedValue(ipo) }) as any;

describe('BSE quote field', () => {
  const build = (over: Record<string, unknown> = {}, ipo: Record<string, unknown> = { isin: 'INE000A01010' }) => {
    const readBseQuote = vi.fn().mockResolvedValue(price('BSE', 123.45));
    const loadBseScripCodes = vi.fn().mockResolvedValue(new Map([['INE000A01010', '543999']]));
    const f = buildBseFetcher(
      { ipoRepository: repo(ipo), isBseCapable: () => true, readBseQuote, loadBseScripCodes, ...over } as any,
      new BseFieldFetcherState()
    );
    return { f, readBseQuote, loadBseScripCodes };
  };

  it('is serveable', () => expect(BSE_SERVEABLE_FIELDS.has('listing_performance.currentPriceBse')).toBe(true));

  it('supplies the BSE last price, scrip code taken from the ISIN', async () => {
    const { f, readBseQuote } = build();
    expect(await f(IPO_ID, 'listing_performance', '', 'current_price_bse')).toEqual({ outcome: 'SUPPLIED', value: 123.45 });
    expect(readBseQuote).toHaveBeenCalledWith('543999');
  });

  it('abstains with no ISIN or no scrip for it, never guessing by name', async () => {
    expect(await build({}, { isin: null }).f(IPO_ID, 'listing_performance', '', 'current_price_bse')).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
    expect(await build({ loadBseScripCodes: vi.fn().mockResolvedValue(new Map()) }).f(IPO_ID, 'listing_performance', '', 'current_price_bse')).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });

  it('a refused read is CHECK_FAILED transient with its cause; no-symbol is NOT_AVAILABLE_YET', async () => {
    const refused = build({ readBseQuote: vi.fn().mockResolvedValue({ kind: 'refused', exchange: 'BSE', detail: 'HTTP 403', calls: 1 }) });
    const a: any = await refused.f(IPO_ID, 'listing_performance', '', 'current_price_bse');
    expect(a.outcome).toBe('CHECK_FAILED');
    expect(a.transient).toBe(true);
    expect(a.reason).toContain('HTTP 403');
    const none = build({ readBseQuote: vi.fn().mockResolvedValue({ kind: 'no-symbol', exchange: 'BSE', detail: 'x', calls: 1 }) });
    expect(await none.f(IPO_ID, 'listing_performance', '', 'current_price_bse')).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });

  it('reads the scrip list once per cycle, and retries it after a failure', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(new Map([['INE000A01010', '543999']]));
    const { f } = build({ loadBseScripCodes: load });
    const first: any = await f(IPO_ID, 'listing_performance', '', 'current_price_bse');
    expect(first.outcome).toBe('CHECK_FAILED');
    expect((await f(IPO_ID, 'listing_performance', '', 'current_price_bse')).outcome).toBe('SUPPLIED');
    await f(IPO_ID, 'listing_performance', '', 'current_price_bse');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('stays a NO_MAPPING gap when no quote reader is wired', async () => {
    const f = buildBseFetcher({ ipoRepository: repo({}), isBseCapable: () => true } as any, new BseFieldFetcherState());
    expect(await f(IPO_ID, 'listing_performance', '', 'current_price_bse')).toMatchObject({ outcome: 'CHECK_FAILED', gap: 'NO_MAPPING' });
  });
});

describe('NSE quote field', () => {
  const build = (over: Record<string, unknown> = {}, ipo: Record<string, unknown> = { symbol: 'ACME', segment: 'MAINBOARD' }) => {
    const readNseQuote = vi.fn().mockResolvedValue(price('NSE', 98.7));
    const f = buildNseFetcher({ ipoRepository: repo(ipo), isNseCapable: () => true, readNseQuote, ...over } as any, new NseFieldFetcherState());
    return { f, readNseQuote };
  };

  it('is serveable', () => expect(NSE_SERVEABLE_FIELDS.has('listing_performance.currentPriceNse')).toBe(true));

  it('supplies the NSE last price by symbol and segment, without reading a board', async () => {
    const { f, readNseQuote } = build();
    expect(await f(IPO_ID, 'listing_performance', '', 'current_price_nse')).toEqual({ outcome: 'SUPPLIED', value: 98.7 });
    expect(readNseQuote).toHaveBeenCalledWith('ACME', 'MAINBOARD', null);
  });

  it('uses the single ACTIVE NSE_ISSUE key series, and the key symbol when the row has none', async () => {
    const { f, readNseQuote } = build({ nseIssueKeys: async () => ['ZED|SME'] }, { symbol: null, segment: 'SME' });
    await f(IPO_ID, 'listing_performance', '', 'current_price_nse');
    expect(readNseQuote).toHaveBeenCalledWith('ZED', 'SME', 'SME');
  });

  it('abstains without a symbol; refused is CHECK_FAILED transient; delisted is NOT_AVAILABLE_YET', async () => {
    expect(await build({}, { symbol: null }).f(IPO_ID, 'listing_performance', '', 'current_price_nse')).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
    const r: any = await build({ readNseQuote: vi.fn().mockResolvedValue({ kind: 'refused', exchange: 'NSE', detail: 'timeout', calls: 1 }) }).f(IPO_ID, 'listing_performance', '', 'current_price_nse');
    expect(r).toMatchObject({ outcome: 'CHECK_FAILED', transient: true });
    expect(r.reason).toContain('timeout');
    const d = build({ readNseQuote: vi.fn().mockResolvedValue({ kind: 'delisted', exchange: 'NSE', detail: 'x', calls: 1 }) });
    expect(await d.f(IPO_ID, 'listing_performance', '', 'current_price_nse')).toEqual({ outcome: 'NOT_AVAILABLE_YET' });
  });

  it('stays a NO_MAPPING gap when no quote reader is wired', async () => {
    const f = buildNseFetcher({ ipoRepository: repo({}), isNseCapable: () => true } as any, new NseFieldFetcherState());
    expect(await f(IPO_ID, 'listing_performance', '', 'current_price_nse')).toMatchObject({ outcome: 'CHECK_FAILED', gap: 'NO_MAPPING' });
  });
});
