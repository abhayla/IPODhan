import { describe, it, expect } from 'vitest';
import { buildAdminClaimRow } from '@ipodhan/shared/write-path';
import { buildManualEntryClaims } from '@/lib/scripts-support/manual-entry-claims';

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
