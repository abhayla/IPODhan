import { describe, expect, it, vi } from 'vitest';
import { afterListingLockHits } from './listing-lock';
import { gateWrite, shadowGate } from './write-gate';
import { logger } from '../logger';

const listed = { status: 'LISTED', listingDate: '2026-12-01', registrar: 'KFin', issueSize: '100.00', openDate: '2026-11-20', leadManagers: ['A', 'B'] };
const hits = (source: string, fields: Record<string, unknown>, stored: Record<string, unknown> | null = listed, today = '2026-12-23') =>
  afterListingLockHits({ source, fields, stored, today });

describe('D20: fields lock 7 days after listing', () => {
  it('locks from the seventh day after listing, not before', () => {
    expect(hits('CHITTORGARH', { registrar: 'MUFG' }, listed, '2026-12-07')).toEqual([]);
    expect(hits('CHITTORGARH', { registrar: 'MUFG' }, listed, '2026-12-08')).toEqual([{ field: 'registrar', kind: 'CHANGE' }]);
  });
  it('does not lock an unlisted row or one with no listing date', () => {
    expect(hits('DRHP', { registrar: 'x' }, { ...listed, status: 'CLOSED' })).toEqual([]);
    expect(hits('DRHP', { registrar: 'x' }, { ...listed, listingDate: null })).toEqual([]);
    expect(hits('DRHP', { registrar: 'x' }, null)).toEqual([]);
  });
  it('tells a blank fill from a change, and ignores an unchanged or empty value', () => {
    expect(hits('DRHP', { companyDescription: 'text' })).toEqual([{ field: 'companyDescription', kind: 'FILL' }]);
    expect(hits('DRHP', { registrar: 'KFin', issueSize: 100, leadManagers: ['A', 'B'] })).toEqual([]);
    expect(hits('DRHP', { registrar: null })).toEqual([]);
  });
  it('lets NSE and BSE change dates and status only; ADMIN anything', () => {
    expect(hits('NSE', { openDate: '2026-11-21' })).toEqual([]);
    expect(hits('BSE', { registrar: 'x' })).toEqual([{ field: 'registrar', kind: 'CHANGE' }]);
    expect(hits('ADMIN', { registrar: 'x', issueSize: 1 })).toEqual([]);
  });
  it('ignores jsonb key order', () => {
    const stored = { ...listed, objectives: [{ sno: 1, description: 'x' }] };
    expect(hits('DRHP', { objectives: [{ description: 'x', sno: 1 }] }, stored)).toEqual([]);
  });
  it('judges listingExchange by whether it adds an exchange', () => {
    const stored = { ...listed, listingExchanges: ['NSE', 'BSE'] };
    expect(hits('DRHP', { listingExchange: 'BOTH' }, stored)).toEqual([]);
    expect(hits('DRHP', { listingExchange: 'BSE' }, stored)).toEqual([]);
    expect(hits('DRHP', { listingExchanges: ['BSE', 'NSE'] }, stored)).toEqual([]);
    expect(hits('DRHP', { listingExchange: 'BSE' }, { ...listed, listingExchanges: ['NSE'] })).toEqual([{ field: 'listingExchange', kind: 'CHANGE' }]);
  });
  it('never locks market price or bookkeeping columns', () => {
    expect(hits('CHITTORGARH', { currentPrice: '12.00', lastScrapedAt: new Date(), updatedAt: new Date() })).toEqual([]);
  });
});

describe('D20 in the write gate is log only', () => {
  const candidate = { door: 'ipo-repository.update:merge', source: 'CHITTORGARH', fields: { registrar: 'MUFG' }, winnerCompare: { stored: { ...listed, listingDate: '2020-01-01' } }, skipWinnerCompare: true, provenance: { sourceUrl: 'https://x.example/a', fetchedAt: new Date() } };
  it('logs the field and never refuses, even on an enforced door', () => {
    const info = vi.spyOn(logger, 'info');
    const out = gateWrite(candidate, { WRITE_GATE_ENFORCE_MAIN_MERGE: 'enforce' });
    expect(out.refused).toBe(false);
    expect(info.mock.calls.some(([o, m]) => String(m).includes('after-listing lock') && (o as unknown as { locked: unknown }).locked)).toBe(true);
    info.mockRestore();
  });
  it('lists a hit once, with the stored row id when the door names none', () => {
    const info = vi.spyOn(logger, 'info');
    const c = { ...candidate, source: 'DRHP', fields: { sector: 'IT' }, winnerCompare: { stored: { ...listed, id: 'row-1', listingDate: '2020-01-01' } } };
    shadowGate(c);
    shadowGate(c);
    const lines = info.mock.calls.filter(([, m]) => String(m).includes('after-listing lock'));
    expect(lines).toHaveLength(1);
    expect((lines[0][0] as unknown as { ipoId: string }).ipoId).toBe('row-1');
    info.mockRestore();
  });
  it('cannot weaken an enforced door when the lock code throws', () => {
    // An invalid Date makes the value comparison throw.
    const c = { ...candidate, source: null, fields: { openDate: new Date('nonsense') }, winnerCompare: { stored: { ...listed, listingDate: '2020-01-01' } } };
    const out = gateWrite(c, { WRITE_GATE_ENFORCE_MAIN_MERGE: 'enforce' });
    expect(out.refused).toBe(true);
  });
  it('carries the hits on the verdict without setting wouldRefuse', () => {
    const v = shadowGate(candidate);
    expect(v?.lockHits).toEqual([{ field: 'registrar', kind: 'CHANGE' }]);
    expect(v?.wouldRefuse).toBe(false);
  });
});
