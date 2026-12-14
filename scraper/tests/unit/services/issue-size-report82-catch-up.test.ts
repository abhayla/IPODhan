import { describe, it, expect } from 'vitest';
import {
  CATCH_UP_TOOL,
  REPORT82_TOTAL_COL,
  chittorgarhPageIdOf,
  collectIssueTotalsByPageId,
  croreTextToRupees,
  decideIssueSizeCatchUp,
  UNTRACKED_REASON_PREFIX,
  type CatchUpInput,
} from '../../../src/services/issue-size-report82-catch-up';

const row = (id: string, total: string) => ({
  Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${id}/" title="X IPO">X Ltd.</a>`,
  [REPORT82_TOTAL_COL]: total,
});
const base: CatchUpInput = { stored: 4_250_000_000, source: 'CHITTORGARH', lineage: null, hasPageId: true, reference: 4_140_000_000 };
const verdict = (over: Partial<CatchUpInput>) => decideIssueSizeCatchUp({ ...base, ...over }).verdict;

describe('report 82 total (OD-181)', () => {
  it('reads crore text as rupees and refuses blank, zero and junk', () => {
    expect(croreTextToRupees('47.24')).toBe(472_400_000);
    expect(croreTextToRupees('22,562.71')).toBe(225_627_100_000);
    for (const bad of ['', ' ', '0.00', '-5', 'n/a', null, undefined]) expect(croreTextToRupees(bad)).toBeNull();
  });

  it('keys totals by page id, skips rows with no id or no total, and marks a disagreeing pair ambiguous', () => {
    const totals = collectIssueTotalsByPageId([
      row('2736', '47.24'),
      row('2800', '10.00'),
      row('2800', '12.00'),
      row('2801', '10.00'),
      row('2801', '10.00'),
      row('2900', ''),
      { Company: 'No Link Ltd.', [REPORT82_TOTAL_COL]: '5.00' },
    ]);
    expect(totals.get('2736')).toBe(472_400_000);
    expect(totals.get('2800')).toBe('AMBIGUOUS');
    expect(totals.get('2801')).toBe(100_000_000);
    expect(totals.has('2900')).toBe(false);
    expect(totals.size).toBe(3);
  });
});

describe('decideIssueSizeCatchUp answer states (OD-181)', () => {
  it("replaces Chittorgarh's own early figure (steamhouse-india-ltd: 425 cr stored, 414 cr stated)", () => {
    expect(verdict({})).toBe('WRITE');
  });

  it('replaces a T-452 repair value held at ADMIN rank (shanti-inorganics-ltd: 47.00 stored, 47.24 stated)', () => {
    const lineage = { note: 'repair: chittorgarh-detail source-backed, cross-checked, owner-authorized (T-452)' };
    expect(verdict({ stored: 470_000_000, reference: 472_400_000, source: 'ADMIN', lineage })).toBe('WRITE');
  });

  it('never replaces a real admin value', () => {
    expect(verdict({ source: 'ADMIN', lineage: null })).toBe('KEEP_ADMIN');
    expect(verdict({ source: 'ADMIN', lineage: { note: 'admin edit' } })).toBe('KEEP_ADMIN');
  });

  it("never replaces a document, exchange or any other source's value: only Chittorgarh's own", () => {
    expect(verdict({ source: 'DRHP' })).toBe('KEEP_DOCUMENT');
    for (const source of ['BSE', 'NSE', 'MONEYCONTROL', 'API_FALLBACK']) expect(verdict({ source })).toBe('KEEP_OTHER_SOURCE');
  });

  it('never replaces a T-452 value an admin has saved since (the note survives an admin save)', () => {
    const note = 'repair: chittorgarh-detail source-backed, cross-checked, owner-authorized (T-452)';
    expect(verdict({ source: 'ADMIN', lineage: { note, method: 'ADMIN_FIELD_WRITE' } })).toBe('KEEP_ADMIN');
    expect(verdict({ source: 'ADMIN', lineage: { note, adminKeys: ['sourceNote'] } })).toBe('KEEP_ADMIN');
  });

  it('keeps a held or locked row, a shared page id and an implausible total', () => {
    expect(verdict({ held: true })).toBe('KEEP_HELD');
    expect(verdict({ duplicatePageId: true })).toBe('DUPLICATE_PAGE_ID');
    expect(verdict({ stored: 4_140_000_000, reference: 41_400_000 })).toBe('REVIEW_IMPLAUSIBLE');
    expect(verdict({ stored: 100_000_000, reference: 1_000_000_001 })).toBe('REVIEW_IMPLAUSIBLE');
    expect(verdict({ stored: 750_000_000, reference: 122_800_000 })).toBe('WRITE');
  });

  it('the once-only mark outranks ownership', () => {
    expect(verdict({ source: 'DRHP', lineage: { tool: CATCH_UP_TOOL } })).toBe('ALREADY_CAUGHT_UP');
  });

  it('accepts a page id only from a chittorgarh.com URL', () => {
    expect(chittorgarhPageIdOf('https://www.chittorgarh.com/ipo/x-ipo/2736/')).toBe('2736');
    expect(chittorgarhPageIdOf('https://example.com/ipo/x-ipo/2736/')).toBeNull();
    expect(chittorgarhPageIdOf(null)).toBeNull();
  });

  it('OD-210: replaces a value with no provenance row and says so in the reason', () => {
    const d = decideIssueSizeCatchUp({ ...base, source: null });
    expect(d.verdict).toBe('WRITE');
    expect(d.reason.startsWith(UNTRACKED_REASON_PREFIX)).toBe(true);
  });

  it('OD-210: a value with no provenance row still obeys the plausibility gate', () => {
    expect(verdict({ source: null, reference: 50_000_000_000 })).toBe('REVIEW_IMPLAUSIBLE');
  });

  it('does nothing when the values agree within the printed rounding', () => {
    expect(verdict({ stored: 4_140_000_000 })).toBe('NOOP_SAME');
    expect(verdict({ stored: 4_140_050_000 })).toBe('NOOP_SAME');
    expect(verdict({ stored: 4_140_050_001 })).toBe('WRITE');
  });

  it('writes at most once per IPO: a row this tool wrote is frozen (OD-180)', () => {
    expect(verdict({ lineage: { tool: CATCH_UP_TOOL } })).toBe('ALREADY_CAUGHT_UP');
  });

  it('refuses without identity or a usable reference, and never fills a blank', () => {
    expect(verdict({ hasPageId: false })).toBe('NO_PAGE_ID');
    expect(verdict({ reference: undefined })).toBe('NO_REFERENCE');
    expect(verdict({ reference: 'AMBIGUOUS' })).toBe('REFERENCE_AMBIGUOUS');
    expect(verdict({ stored: null })).toBe('KEEP_EMPTY');
    expect(verdict({ stored: 0 })).toBe('KEEP_EMPTY');
  });
});

describe('OD-187 daily re-correction (recorrect)', () => {
  const base = { stored: 100e7, source: 'CHITTORGARH', lineage: { tool: CATCH_UP_TOOL }, hasPageId: true, reference: 110e7 };
  it('the one-time tool freezes a value it already wrote', () => {
    expect(decideIssueSizeCatchUp(base).verdict).toBe('ALREADY_CAUGHT_UP');
  });
  it('the daily job corrects it again, but still never replaces another source', () => {
    expect(decideIssueSizeCatchUp({ ...base, recorrect: true }).verdict).toBe('WRITE');
    expect(decideIssueSizeCatchUp({ ...base, recorrect: true, source: 'BSE', lineage: null }).verdict).toBe('KEEP_OTHER_SOURCE');
    expect(decideIssueSizeCatchUp({ ...base, recorrect: true, source: 'DRHP', lineage: null }).verdict).toBe('KEEP_DOCUMENT');
  });
});
