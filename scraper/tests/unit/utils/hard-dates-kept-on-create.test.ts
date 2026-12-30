import { describe, it, expect } from 'vitest';
import { hardDatesToKeepOnCreate } from '../../../src/utils/hard-date-source-trust.js';

const closed = { status: 'CLOSED', openDate: '2026-11-20', closeDate: '2026-11-24' };
const TODAY = '2026-12-14';

describe('hardDatesToKeepOnCreate (OD-202)', () => {
  it('keeps open and close date, not listing date, for a CHITTORGARH issue that already closed', () => {
    expect(hardDatesToKeepOnCreate('CHITTORGARH', closed, TODAY)).toEqual({ openDate: true, closeDate: true, listingDate: false });
  });
  it('reads Date objects by their UTC day', () => {
    const d = { status: 'LISTED', openDate: new Date('2026-11-20T00:00:00Z'), closeDate: new Date('2026-11-24T00:00:00Z') };
    expect(hardDatesToKeepOnCreate('CHITTORGARH', d, TODAY).closeDate).toBe(true);
  });
  it('strips when closing today (IST day passed in, so 00:30 IST is not mistaken for yesterday)', () => {
    expect(hardDatesToKeepOnCreate('CHITTORGARH', { ...closed, closeDate: TODAY }, TODAY).closeDate).toBe(false);
    expect(hardDatesToKeepOnCreate('CHITTORGARH', { ...closed, openDate: '2026-12-10', closeDate: '2026-12-13' }, TODAY).closeDate).toBe(true);
  });
  it.each([['UPCOMING'], ['OPEN']])('keeps the window of a %s CHITTORGARH issue from its first day, never the listing date', (status) => {
    const live = { status, openDate: '2026-12-14', closeDate: '2026-12-16' };
    expect(hardDatesToKeepOnCreate('CHITTORGARH', live, TODAY)).toEqual({ openDate: true, closeDate: true, listingDate: false });
    expect(hardDatesToKeepOnCreate('CHITTORGARH', { ...live, openDate: '2026-12-10', closeDate: TODAY }, TODAY).closeDate).toBe(true);
  });
  it.each([['UPCOMING'], ['OPEN']])('strips a %s window that already ended, is reversed, half given or over 21 days', (status) => {
    for (const w of [
      { openDate: '2026-11-20', closeDate: '2026-11-24' },
      { openDate: '2026-12-18', closeDate: '2026-12-16' },
      { openDate: '2026-12-16' },
      { closeDate: '2026-12-16' },
      { openDate: '2026-12-16', closeDate: '2027-01-30' },
    ]) {
      expect(hardDatesToKeepOnCreate('CHITTORGARH', { status, ...w }, TODAY)).toEqual({ openDate: false, closeDate: false, listingDate: false });
    }
  });
  it.each([[undefined], ['WITHDRAWN'], ['POSTPONED']])('strips for status %s', (status) => {
    expect(hardDatesToKeepOnCreate('CHITTORGARH', { ...closed, status }, TODAY)).toEqual({ openDate: false, closeDate: false, listingDate: false });
  });
  it('strips when close is missing, open is after close, or the window is over 21 days', () => {
    expect(hardDatesToKeepOnCreate('CHITTORGARH', { status: 'CLOSED', openDate: '2026-11-20' }, TODAY).openDate).toBe(false);
    expect(hardDatesToKeepOnCreate('CHITTORGARH', { ...closed, openDate: '2026-11-30' }, TODAY).openDate).toBe(false);
    expect(hardDatesToKeepOnCreate('CHITTORGARH', { ...closed, openDate: '2026-10-01' }, TODAY).openDate).toBe(false);
  });
  it('other non-exchange sources still lose all three; exchanges and admin keep all three', () => {
    expect(hardDatesToKeepOnCreate('MONEYCONTROL', closed, TODAY).openDate).toBe(false);
    for (const s of ['NSE', 'BSE', 'DRHP', 'ADMIN']) {
      expect(hardDatesToKeepOnCreate(s, { status: 'OPEN' }, TODAY)).toEqual({ openDate: true, closeDate: true, listingDate: true });
    }
  });
});

describe('wiring: both create doors use the shared rule (OD-202)', () => {
  it.each(['data-consolidation-orchestrator.ts', 'data-persister.ts'])('%s strips create dates through hardDatesToKeepOnCreate', async (file) => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL(`../../../src/services/${file}`, import.meta.url), 'utf-8');
    expect(src).toMatch(/hardDatesToKeepOnCreate\(source, /);
    expect(src).not.toMatch(/!isAuthoritativeForHardDatesOnCreate\(source\)\) \{\s*\n\s*delete/);
  });
});
