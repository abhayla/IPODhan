import { describe, it, expect } from 'vitest';
import { decideToolStamp, normalizeFieldName, type ToolStampCandidate } from '../../../src/services/tool-admin-stamp-selection.js';

const T = Date.parse('2026-12-13T16:13:11Z');
const base: ToolStampCandidate = {
  ipoId: 'i1', slug: 's', fieldName: 'issueSize', source: 'ADMIN', updatedBy: 'SYSTEM', hasLineage: false,
  previousSource: null, previousValue: null, updatedAtMs: T - 500, toolAuditMs: [T], humanEditedFields: [],
};

describe('A52b decideToolStamp', () => {
  it('selects the tool stamp on an unclaimed field', () => expect(decideToolStamp(base)).toEqual({ select: true }));
  it('keeps the claimed fields in either spelling', () => {
    for (const f of ['status', 'listingDate', 'listing_date']) expect(decideToolStamp({ ...base, fieldName: f }).select).toBe(false);
  });
  it('keeps an earlier ADMIN stamp by another tool (outside the window)', () => {
    expect(decideToolStamp({ ...base, updatedAtMs: T - 3 * 24 * 3600 * 1000 })).toMatchObject({ select: false });
  });
  it('keeps a stamp that overwrote a CHITTORGARH row', () => {
    expect(decideToolStamp({ ...base, previousSource: 'CHITTORGARH' })).toMatchObject({ select: false, reason: expect.stringContaining('CHITTORGARH') });
  });
  it('keeps an admin-written or lineage-carrying stamp', () => {
    expect(decideToolStamp({ ...base, updatedBy: 'abhay' }).select).toBe(false);
    expect(decideToolStamp({ ...base, hasLineage: true }).select).toBe(false);
  });
  it('keeps a field with a human edit or protection, any spelling', () => {
    expect(decideToolStamp({ ...base, fieldName: 'issue_size', humanEditedFields: ['issueSize'] }).select).toBe(false);
  });
  it('keeps everything on an IPO the tool never reconciled, and non-ADMIN rows', () => {
    expect(decideToolStamp({ ...base, toolAuditMs: [] }).select).toBe(false);
    expect(decideToolStamp({ ...base, source: 'BSE' }).select).toBe(false);
  });
  it('normalises camel and snake', () => expect(normalizeFieldName('priceRangeMax')).toBe('price_range_max'));
});

describe('A52b parity with the floor check d_tool_admin_stamps', () => {
  it('selects exactly what checkToolAdminStamp reports', async () => {
    const { checkToolAdminStamp } = await import('../../../../scripts/lib/detection-floor-checks.mjs');
    const cases: ToolStampCandidate[] = [
      base, { ...base, fieldName: 'listingDate' }, { ...base, previousSource: 'BSE' }, { ...base, updatedAtMs: T - 86400000 },
      { ...base, updatedBy: 'abhay' }, { ...base, hasLineage: true }, { ...base, toolAuditMs: [] }, { ...base, source: 'NSE' },
      { ...base, fieldName: 'issue_size', humanEditedFields: ['issueSize'] },
    ];
    for (const c of cases) expect(Boolean(checkToolAdminStamp(c))).toBe(decideToolStamp(c).select);
  });
});
