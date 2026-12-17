import { describe, it, expect, vi } from 'vitest';
import { AdminClaimTally, buildAdminClaimRow } from '@ipodhan/shared/write-path';
import { buildManualEntryClaims, fileManualEntryClaims } from '@/lib/scripts-support/manual-entry-claims';

const ID = '11111111-1111-4111-8111-111111111111';
const now = new Date('2026-12-17T20:00:00Z');

describe('buildManualEntryClaims', () => {
  it('gives each field its own claim name so two partial entries never overwrite each other', () => {
    const first = buildManualEntryClaims(ID, { lotSize: 50 }, now);
    const second = buildManualEntryClaims(ID, { priceRangeMin: 90, priceRangeMax: 95 }, now);
    const names = [...first, ...second].map((c) => c.toolName);
    expect(new Set(names).size).toBe(names.length);
    expect(first[0].toolName).not.toBe(second[0].toolName);
  });
  it('builds valid ADMIN rows and nothing for an empty entry', () => {
    for (const c of buildManualEntryClaims(ID, { lotSize: 50, priceRangeMin: 90, priceRangeMax: 95 }, now)) {
      expect(buildAdminClaimRow(c).ok).toBe(true);
    }
    expect(buildManualEntryClaims(ID, {}, now)).toEqual([]);
  });
});

describe('fileManualEntryClaims (tool wiring)', () => {
  it('files one row per entered field and counts them', async () => {
    const execute = vi.fn().mockResolvedValue({});
    const tally = new AdminClaimTally();
    const problems = await fileManualEntryClaims({ execute }, ID, 'Acme Ltd', { lotSize: 50, priceRangeMin: 90 }, now, tally);
    expect(problems).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(tally.filed).toBe(2);
  });
  it('names the company and field of a claim that failed to save, and keeps filing the others', async () => {
    const execute = vi.fn().mockRejectedValueOnce(new Error('relation ipo_source_rows missing')).mockResolvedValue({});
    const tally = new AdminClaimTally();
    const problems = await fileManualEntryClaims({ execute }, ID, 'Acme Ltd', { lotSize: 50, priceRangeMin: 90 }, now, tally);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('manual-data-entry-helper.lot_size');
    expect(tally.filed).toBe(1);
    expect(tally.summaryLine()).toContain('Acme Ltd manual-data-entry-helper.lot_size: save failed: relation ipo_source_rows missing');
  });
  it('an entry with no fields files nothing', async () => {
    const execute = vi.fn();
    expect(await fileManualEntryClaims({ execute }, ID, 'Acme Ltd', {}, now, new AdminClaimTally())).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });
});
