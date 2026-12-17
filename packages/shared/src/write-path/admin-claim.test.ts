import { describe, expect, it, vi } from 'vitest';
import { checkSourceRow } from './source-row';
import { adminClaimLink, adminOverrideToolName, buildAdminClaimRow, directWriteAllowed, fileAdminClaim } from './admin-claim';

const IPO = '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const now = new Date('2026-12-17T20:00:00Z');
const ok = { ipoId: IPO, toolName: 'backfill-lot-size-from-chittorgarh', now, fields: { lot_size: { value: 100, reason: 'Chittorgarh page lot size, tool run' } } };

describe('buildAdminClaimRow (D13)', () => {
  it('builds an ADMIN row keyed by tool, with the reason on each field', () => {
    const r = buildAdminClaimRow(ok);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.row.sourceType).toBe('ADMIN');
      expect(r.row.link).toBe('admin://backfill-lot-size-from-chittorgarh');
      expect(r.row.publishedDate).toBe('2026-12-18');
      expect(r.row.fields.lot_size).toMatchObject({ status: 'STATED', value: 100, tool: 'backfill-lot-size-from-chittorgarh' });
    }
  });
  it.each([
    ['no reason', { lot_size: { value: 100, reason: ' ' } }],
    ['short reason', { lot_size: { value: 100, reason: 'fix' } }],
    ['blank value', { lot_size: { value: null, reason: 'long enough reason here' } }],
    ['empty string value', { lot_size: { value: '  ', reason: 'long enough reason here' } }],
    ['no fields', {}],
  ])('rejects %s', (_n, fields) => {
    expect(buildAdminClaimRow({ ...ok, fields }).ok).toBe(false);
  });
  it('rejects a bad ipo id and a bad tool name', () => {
    expect(buildAdminClaimRow({ ...ok, ipoId: 'x' }).ok).toBe(false);
    expect(buildAdminClaimRow({ ...ok, toolName: '../x' }).ok).toBe(false);
  });
  it('keeps zero as a value (0 is stated, not blank)', () => {
    expect(buildAdminClaimRow({ ...ok, fields: { fresh_issue: { value: 0, reason: 'document states no fresh issue' } } }).ok).toBe(true);
  });
});

describe('fileAdminClaim', () => {
  it('dry run builds the row and executes nothing', async () => {
    const db = { execute: vi.fn() };
    const r = await fileAdminClaim(db, ok, { dryRun: true });
    expect(r.filed).toBe(false);
    expect(r.row?.link).toContain('admin://');
    expect(db.execute).not.toHaveBeenCalled();
  });
  it('apply executes one upsert; an invalid claim executes nothing', async () => {
    const db = { execute: vi.fn().mockResolvedValue(undefined) };
    expect((await fileAdminClaim(db, ok, { dryRun: false })).filed).toBe(true);
    expect(db.execute).toHaveBeenCalledTimes(1);
    const bad = await fileAdminClaim(db, { ...ok, fields: {} }, { dryRun: false });
    expect(bad.filed).toBe(false);
    expect(bad.issues?.length).toBeGreaterThan(0);
    expect(db.execute).toHaveBeenCalledTimes(1);
  });
});

describe('review fixes', () => {
  it('a built ADMIN row passes checkSourceRow (one contract)', () => {
    const r = buildAdminClaimRow(ok);
    if (!r.ok) throw new Error('build failed');
    expect(checkSourceRow({ ...r.row, readAt: r.row.readAt.toISOString() }).ok).toBe(true);
  });
  it('an ADMIN cell without a reason fails checkSourceRow', () => {
    const r = buildAdminClaimRow(ok);
    if (!r.ok) throw new Error('build failed');
    const row = { ...r.row, readAt: r.row.readAt.toISOString(), fields: { lot_size: { status: 'STATED', value: 100 } } };
    expect(checkSourceRow(row).ok).toBe(false);
  });
  it('published date is the IST day (01:30 IST 18 Dec)', () => {
    const r = buildAdminClaimRow({ ...ok, now: new Date('2026-12-17T20:00:00Z') });
    expect(r.ok && r.row.publishedDate).toBe('2026-12-18');
  });
  it('a failing save returns the error and never throws', async () => {
    const db = { execute: vi.fn().mockRejectedValue(new Error('relation "ipo_source_rows" does not exist')) };
    const res = await fileAdminClaim(db, ok, { dryRun: false });
    expect(res.filed).toBe(false);
    expect(res.error).toContain('does not exist');
  });
});

describe('directWriteAllowed', () => {
  it('is on by default and off with ADMIN_CLAIM_ONLY=1', () => {
    expect(directWriteAllowed({})).toBe(true);
    expect(directWriteAllowed({ ADMIN_CLAIM_ONLY: '1' })).toBe(false);
  });
});

describe('admin link format has one home', () => {
  it('builds the override link from table and column', () => {
    expect(adminClaimLink(adminOverrideToolName('ipo_details', 'lot_size'))).toBe('admin://admin-override-ipo_details-lot_size');
  });
});
