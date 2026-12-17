import { describe, it, expect } from 'vitest';
import { fileAdminClaim, directWriteAllowed } from '@ipodhan/shared/write-path';
import { buildFaceValueBandClaimFields } from '../../../scripts/repair-face-value-band-chittorgarh.js';

const NOTE = 'https://example.test/ipo FY2026 Mainboard';

describe('W8 face-value-band ADMIN claim fields', () => {
  it('claims band ends and face value that differ, each with a reason', () => {
    const f = buildFaceValueBandClaimFields({ priceRangeMin: 1000, priceRangeMax: 1000, faceValue: 1000 }, 120, 10, NOTE);
    expect(Object.keys(f).sort()).toEqual(['face_value', 'price_max', 'price_min']);
    expect(f.price_min.value).toBe(120);
    expect(f.face_value.value).toBe(10);
    expect(f.price_max.reason.length).toBeGreaterThanOrEqual(15);
  });

  it('claims nothing for a row that already matches', () => {
    expect(buildFaceValueBandClaimFields({ priceRangeMin: 120, priceRangeMax: 120, faceValue: 10 }, 120, 10, NOTE)).toEqual({});
  });

  it('leaves face value out when the page gave none', () => {
    const f = buildFaceValueBandClaimFields({ priceRangeMin: 1000, priceRangeMax: 1000, faceValue: 1000 }, 120, null, NOTE);
    expect(f.face_value).toBeUndefined();
  });

  it('a throwing claim save never throws, so the direct write that came first stands', async () => {
    const f = buildFaceValueBandClaimFields({ priceRangeMin: 1000, priceRangeMax: 1000, faceValue: 1000 }, 120, 10, NOTE);
    const db = { execute: async () => { throw new Error('relation "ipo_source_rows" does not exist'); } };
    const r = await fileAdminClaim(db, { ipoId: '11111111-1111-4111-8111-111111111111', toolName: 'repair-face-value-band-chittorgarh', now: new Date(), fields: f }, { dryRun: false });
    expect(r.filed).toBe(false);
    expect(r.error).toMatch(/ipo_source_rows/);
  });

  it('ADMIN_CLAIM_ONLY=1 turns the direct write off', () => {
    expect(directWriteAllowed({ ADMIN_CLAIM_ONLY: '1' })).toBe(false);
    expect(directWriteAllowed({})).toBe(true);
  });
});
