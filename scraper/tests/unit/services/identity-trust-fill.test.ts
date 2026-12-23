import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fetchBseTrustUnits, parseBseTrustUnits } from '../../../src/scrapers/bse-trust-units';
import { planKeyFill, type KeyRowLite } from '../../../src/services/identity-daily';

// Real rows of BSE's daily equity file for 18 Dec 2026 (fixtures/PROVENANCE.md).
const CSV = fs.readFileSync(path.join(__dirname, '../../fixtures/bse/bhavcopy-cm-20261218-trust-units.sample.csv'), 'utf8');
const units = parseBseTrustUnits(CSV, 'u');
const unit = (code: string) => units.find((u) => u.scripCode === code)!;
const row = (name: string, extra: Partial<KeyRowLite> = {}) =>
  ({ id: '1', slug: 's', name, status: 'LISTED', isin: null, bseScripCode: null, cin: null, bseIpoNo: null, verifierUrl: null, ...extra }) as KeyRowLite;
const CELESTIA = 'Property Share Investment Trust-Propshare Celestia';

describe('BSE trust units from the daily equity file', () => {
  it('reads the IF units with code and ISIN, never an equity row', () => {
    expect(units.map((u) => u.scripCode).sort()).toEqual(['542602', '544752', '544753', '544758']);
    expect(unit('544752')).toMatchObject({ isin: 'INE19RO25039', name: 'PropShare Celestia', group: 'IF', sourceUrl: 'u' });
  });
  it('yields nothing from an error page, a blank body or a file without the expected columns', () => {
    for (const body of ['', '<!DOCTYPE html><html>404</html>', 'a,b,c\n1,2,3']) expect(parseBseTrustUnits(body, 'u')).toEqual([]);
  });
  it('drops a unit line whose code or ISIN is unreadable', () => {
    const [header, , , celestia] = CSV.split('\n');
    expect(parseBseTrustUnits(`${header}\n${celestia.replace('INE19RO25039', 'NA')}`, 'u')).toEqual([]);
    expect(parseBseTrustUnits(`${header}\n${celestia.replace('544752', '')}`, 'u')).toEqual([]);
  });

  // BSE's real answer for a day with no file: HTTP 200 and its home page (fixtures/PROVENANCE.md).
  const NO_FILE = fs.readFileSync(path.join(__dirname, '../../fixtures/bse/bhavcopy-cm-20261220-no-file.html'), 'utf8');
  const HOLIDAY = async () => new Response(NO_FILE, { headers: { 'content-type': 'text/html' } });
  it('walks back day by day, past days with no file, and stops once every wanted ISIN is found', async () => {
    const asked: string[] = [];
    const found = await fetchBseTrustUnits('2026-12-21', new Set(['INE19RO25039']), {
      fetch: async (url) => { asked.push(String(url).slice(-19, -11)); return String(url).includes('20261218') ? new Response(CSV) : HOLIDAY(); },
    });
    expect(asked).toEqual(['20261221', '20261220', '20261219', '20261218']);
    expect(found.units.map((u) => u.scripCode)).toContain('544752');
    expect(found.problem).toBeNull();
  });
  it('on a Monday before the file is out, walks past Monday and the weekend to Friday', async () => {
    const found = await fetchBseTrustUnits('2026-12-21', new Set(['INE19RO25039']), { fetch: async (url) => (String(url).includes('20261218') ? new Response(CSV) : HOLIDAY()) });
    expect(found.problem).toBeNull();
    expect(found.units.map((u) => u.scripCode)).toContain('544752');
  });
  it('a 404 is also a day with no file', async () => {
    let n = 0;
    const found = await fetchBseTrustUnits('2026-12-21', new Set(['INE19RO25039']), { fetch: async () => (n++ < 4 ? new Response('', { status: 404 }) : new Response(CSV)) });
    expect(found.problem).toBeNull();
  });
  it('a unit that did not trade in the window is simply not found', async () => {
    let n = 0;
    const found = await fetchBseTrustUnits('2026-12-18', new Set(['INE000000000']), { days: 3, fetch: async () => (n++ === 0 ? new Response(CSV) : HOLIDAY()) });
    expect(n).toBe(3);
    expect(found.units).toHaveLength(4);
    // Not a failure: the day is done and the row stays blank.
    expect(found.problem).toBeNull();
  });
  it('says so when a read failed and a wanted unit is still missing, keeping what was read', async () => {
    let n = 0;
    const found = await fetchBseTrustUnits('2026-12-18', new Set(['INE000000000']), { days: 3, fetch: async () => { if (n++ === 0) return new Response(CSV); throw new Error('timed out'); } });
    expect(found.units).toHaveLength(4);
    expect(found.problem).toMatch(/2 daily file read\(s\) failed.*timed out/);
  });
  it('a daily file with no trust line in it is a failure', async () => {
    const header = CSV.split('\n')[0];
    await expect(fetchBseTrustUnits('2026-12-18', new Set(['INE19RO25039']), { days: 1, fetch: async () => new Response(header) })).rejects.toThrow(/no trust unit line/);
  });
  it('ends the walk after three failures in a row', async () => {
    let n = 0;
    await expect(fetchBseTrustUnits('2026-12-18', new Set(['INE19RO25039']), { fetch: async () => { n++; return new Response('', { status: 503 }); } })).rejects.toThrow(/HTTP 503/);
    expect(n).toBe(3);
  });
  it('fails, with the cause, when no day of the window could be read', async () => {
    await expect(fetchBseTrustUnits('2026-12-18', new Set(['INE19RO25039']), { days: 2, fetch: async () => { throw new Error('socket closed'); } }))
      .rejects.toThrow(/socket closed/);
  });
});

describe('key fill of REIT, SM REIT and InvIT rows (same proof: an ISIN reading plus the name)', () => {
  it('fills the SM REIT BSE lists under its scheme name, when the list page prints the same ISIN', () => {
    expect(planKeyFill(row(CELESTIA), unit('544752'), 'INE19RO25039')).toEqual({ bseScripCode: '544752', isin: 'INE19RO25039' });
  });
  it('fills a REIT and an InvIT, the latter under the name BSE cuts at 30 characters', () => {
    expect(planKeyFill(row('Bagmane Prime Office REIT'), unit('544758'), 'INE2OVN25015')).toEqual({ bseScripCode: '544758', isin: 'INE2OVN25015' });
    expect(planKeyFill(row('Citius Transnet Investment Trust'), unit('544753'), 'INE2Q7823014')).toEqual({ bseScripCode: '544753', isin: 'INE2Q7823014' });
  });
  it('writes nothing without a second ISIN reading, on a different ISIN, or for another scheme of the same trust', () => {
    expect(planKeyFill(row(CELESTIA), unit('544752'), null)).toEqual({});
    expect(planKeyFill(row(CELESTIA), unit('544752'), 'INE2OVN25015')).toEqual({});
    expect(planKeyFill(row('Property Share Investment Trust-Propshare Platina'), unit('544752'), 'INE19RO25039')).toEqual({});
  });
  it('the scheme-name reading is for trust units only, never an ordinary listed share', () => {
    expect(planKeyFill(row(CELESTIA), { ...unit('544752'), group: 'B' }, 'INE19RO25039')).toEqual({});
  });
});
