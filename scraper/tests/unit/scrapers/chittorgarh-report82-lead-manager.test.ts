/**
 * E-cg-report82-lead-manager: the live report 82 column is `Left Lead Manager` (360 of 360 rows on 2026-12-18),
 * never `Lead Manager`, so every lead manager was read blank. Fixture = four REAL rows captured from the live
 * endpoint (2 BSE SME, 2 mainboard).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  REQUIRED_REPORT82_COLUMNS, OPTIONAL_REPORT82_COLUMNS, findMissingReport82Columns, leftLeadManagerFromRecord,
} from '../../../src/scrapers/chittorgarh-report82-columns.js';
import logger from '../../../src/utils/logger.js';
import { scrapeChittorgarhIPOs } from '../../../src/scrapers/chittorgarh-scraper.js';

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../fixtures/chittorgarh/report82-live-2026-12-18.json', import.meta.url)), 'utf8')
) as { rows: Array<Record<string, string>> };
const sme = fixture.rows.filter(r => /SME/.test(r['Listing at']));
const mainboard = fixture.rows.filter(r => !/SME/.test(r['Listing at']));

describe('report 82 left lead manager', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('the live fixture carries the guarded columns, including Left Lead Manager and not Lead Manager', () => {
    expect(OPTIONAL_REPORT82_COLUMNS).toContain('Left Lead Manager');
    expect(REQUIRED_REPORT82_COLUMNS).not.toContain('Left Lead Manager');
    expect(findMissingReport82Columns(fixture.rows)).toEqual([]);
    expect(findMissingReport82Columns(fixture.rows, OPTIONAL_REPORT82_COLUMNS)).toEqual([]);
    expect(fixture.rows.every(r => !('Lead Manager' in r))).toBe(true);
  });

  it('reads the full registered name from the anchor title, not the shortened display text', () => {
    expect(leftLeadManagerFromRecord(sme[0])).toBe('Smart Horizon Capital Advisors Pvt.Ltd.');
    expect(sme[0]['Left Lead Manager']).toContain('>Smart Horizon Capital<');
  });

  it('is null, never the shortened text, when the cell has no title or is blank or the column is renamed', () => {
    expect(leftLeadManagerFromRecord({ 'Left Lead Manager': '<a href="/x/">Short Name</a>' })).toBeNull();
    expect(leftLeadManagerFromRecord({ 'Left Lead Manager': '' })).toBeNull();
    expect(leftLeadManagerFromRecord({ 'Lead Manager': '<a title="A Ltd. Lead Manager Review">A</a>' })).toBeNull();
    expect(leftLeadManagerFromRecord(undefined)).toBeNull();
  });

  it('the scraper sets the lead manager for an SME row and leaves a mainboard row blank', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, statusText: 'OK',
      json: async () => ({ msg: 1, sSearchWhere: '', reportTableData: [...sme, ...mainboard] }),
    })));
    const { ipos } = await scrapeChittorgarhIPOs();
    const byName = (n: string) => ipos.find(i => i.companyName.includes(n))!;
    expect(byName('Maharaja Polyfab').segment).toBe('SME');
    expect(byName('Maharaja Polyfab').leadManagers).toEqual([leftLeadManagerFromRecord(sme[0])]);
    expect(byName('Supreet Chemicals').segment).toBe('MAINBOARD');
    expect(byName('Supreet Chemicals').leadManagers).toBeUndefined();
  });

  it('a renamed lead manager column blanks only lead managers: the read still loads and the class is logged', async () => {
    const renamed = [...sme, ...mainboard].map(r => {
      const { 'Left Lead Manager': lm, ...rest } = r;
      return { ...rest, 'Lead Mgr': lm };
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, statusText: 'OK',
      json: async () => ({ msg: 1, sSearchWhere: '', reportTableData: renamed }),
    })));
    const warn = vi.spyOn(logger, 'warn');
    const { ipos } = await scrapeChittorgarhIPOs();
    expect(ipos.length).toBeGreaterThan(0);
    expect(ipos.every(i => i.leadManagers === undefined)).toBe(true);
    expect(ipos.some(i => i.openDate != null)).toBe(true);
    const line = warn.mock.calls.find(c => String(c[1]).startsWith('Chittorgarh report 82: expected columns missing or renamed'));
    expect(line).toBeDefined();
    expect((line![0] as { missingColumns: string[] }).missingColumns).toEqual(['Left Lead Manager']);
    warn.mockRestore();
  });

  it('a missing REQUIRED column still refuses the whole read', async () => {
    const broken = [...sme, ...mainboard].map(r => { const { 'Opening Date': _o, ...rest } = r; return rest; });
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, statusText: 'OK',
      json: async () => ({ msg: 1, sSearchWhere: '', reportTableData: broken }),
    })));
    const res = await scrapeChittorgarhIPOs().catch(e => e);
    expect(JSON.stringify(res)).not.toContain('"ipos":[{');
  });
});
