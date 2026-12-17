import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readChittorgarhCells } from '../../src/scrapers/chittorgarh-source-row.js';
import { planLegacyRows } from '@ipodhan/shared/write-path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(dir, '../fixtures/chittorgarh/modern-diagnostic-detail-fragments.html'), 'utf8');
const PAGE = 'https://www.chittorgarh.com/ipo/modern-diagnostic-ipo/2276/';

describe('readChittorgarhCells (real captured rows)', () => {
  const cells = readChittorgarhCells(html, PAGE);
  it('states lot size, face value and ISIN with the printed quote and the page link', () => {
    expect(cells.lot_size).toMatchObject({ status: 'STATED', value: 1600, pageLink: PAGE });
    expect(cells.lot_size?.quote).toContain('1,600 Shares');
    expect(cells.face_value).toMatchObject({ status: 'STATED', value: 10 });
    expect(cells.isin).toMatchObject({ status: 'STATED', value: 'INE1HK501016' });
  });
  it('marks a field the page does not print as NOT_FOUND', () => {
    expect(cells.allotment_date).toEqual({ status: 'NOT_FOUND', value: null });
  });
  it('feeds the D23 plan: stored 1600 confirmed, blank ISIN filled, face value 5 to review', () => {
    const plan = planLegacyRows({ ipoId: '11111111-1111-4111-8111-111111111111', stored: { lot_size: 1600, face_value: 5 }, pageLink: PAGE, cells, now: new Date('2026-12-17T20:00:00Z') });
    expect(plan.outcomes).toMatchObject({ lot_size: 'CONFIRMED', isin: 'FILLED', face_value: 'REVIEW' });
    expect(plan.issues).toEqual([]);
  });
});

import { istDateMinusDays } from '../../scripts/backfill-legacy-rows-chittorgarh.js';
describe('old locked IPO cut-off (D20)', () => {
  it('counts 7 days back on the Indian date, not the UTC date', () => {
    expect(istDateMinusDays(new Date('2026-12-17T20:00:00Z'), 7)).toBe('2026-12-11'); // 18 Dec 01:30 IST
  });
});
