import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkMarketMakerShares } from '../../../../packages/shared/src/write-path/new-field-checks';
import { readNseDetailRowFields, type DataRow } from '../../../src/scrapers/nse-detail-fields';
import { runMarketMakerFillJob, type MarketMakerCandidate, type MarketMakerFillDeps } from '../../../src/services/market-maker-fill';

/** Real captured NSE ipo-detail replies (tests/fixtures/nse, captured 3 Oct 2026). */
const payload = (name: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../fixtures/nse/ipo-detail-${name}.live-2026-10-03.json`, import.meta.url)), 'utf8'));
const read = (name: string) => readNseDetailRowFields(payload(name).issueInfo.dataList as DataRow[]).marketMakerShares;

describe('NSE "Issue Size" row: market maker portion', () => {
  it('reads the share count an SME reply prints', () => {
    expect(read('EVENTIONS')).toEqual({ value: 162000 });
    expect(read('GREENASIA')).toEqual({ value: 355200 });
  });
  it('is absent on a mainboard reply, which prints only other portions', () => {
    expect(read('RUNWALENTR')).toEqual({ absent: true });
    expect(read('MONEYVIEW')).toEqual({ absent: true });
  });
  it('is an error, never a number, when the portion is named without a share count', () => {
    const rows = [{ title: 'Issue Size', value: 'Fresh Issue (Including Market Maker portion of Rs. 50 Lakhs)' }];
    expect(readNseDetailRowFields(rows).marketMakerShares).toHaveProperty('error');
  });
});

describe('market maker shares check', () => {
  // Conceptia Technologies: 1,31,200 of 26,01,600 shares (5.04%), Rs 21.07 cr at a cap of Rs 81.
  const ctx = { segment: 'SME' as const, issueSizeInr: 210700000, priceMax: 81 };
  const codes = (v: number, c: object = ctx) => checkMarketMakerShares(v, c as never).map((i) => i.message.split(' ')[0]);
  it('accepts the real portion', () => expect(checkMarketMakerShares(131200, ctx as never)).toEqual([]));
  it('refuses zero', () => expect(codes(0).length).toBe(1));
  it('refuses a number that is not a market maker share of the issue', () => {
    expect(codes(13120).length).toBe(1); // 0.5%
    expect(codes(1312000).length).toBe(1); // 50%
    expect(codes(99999999).length).toBe(1); // larger than the issue
  });
  it('refuses a mainboard issue', () => expect(codes(131200, { ...ctx, segment: 'MAINBOARD' }).length).toBe(1));
});

describe('market maker fill job', () => {
  const eventions: MarketMakerCandidate = {
    id: 'i1', slug: 'eventions', companyName: 'x', nseIssueKeys: ['EVENTIONS|SME'],
    openDate: null, closeDate: null, issueSize: 381187200, priceMax: 118, // 32,30,400 x 118
  };
  const deps = (c: MarketMakerCandidate, over: Partial<MarketMakerFillDeps> = {}) => {
    const write = vi.fn(async () => ({ written: true }));
    const d: MarketMakerFillDeps = {
      loadCandidates: async () => [c], wasTriedRecently: async () => false, markTried: async () => {},
      fetchDetail: async () => payload('EVENTIONS'),
      parse: () => ({ kind: 'ok', fields: { marketMakerShares: { value: 162000 } } }) as never,
      write, logger: { info: () => {}, warn: () => {} }, ...over,
    };
    return { d, write };
  };
  it('writes the NSE figure through the write door', async () => {
    const { d, write } = deps(eventions);
    const s = await runMarketMakerFillJob(d);
    expect(write).toHaveBeenCalledWith('i1', 162000, expect.stringContaining('nseindia.com'));
    expect(s.filledIds).toEqual(['i1']);
  });
  it('writes nothing when the figure fails the check, and says why', async () => {
    const { d, write } = deps({ ...eventions, issueSize: 3000000000 });
    const s = await runMarketMakerFillJob(d);
    expect(write).not.toHaveBeenCalled();
    expect(s.refused).toHaveLength(1);
  });
  it('writes nothing without an issue size and cap to judge it against', async () => {
    const { d, write } = deps({ ...eventions, issueSize: null });
    await runMarketMakerFillJob(d);
    expect(write).not.toHaveBeenCalled();
  });
  it('writes nothing when identity is not proven', async () => {
    const { d, write } = deps(eventions, { parse: () => ({ kind: 'identity_mismatch', cause: 'other company' }) });
    const s = await runMarketMakerFillJob(d);
    expect(write).not.toHaveBeenCalled();
    expect(s.refused).toEqual([{ slug: 'eventions', reason: 'other company' }]);
  });
});
