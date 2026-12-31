/**
 * Requirement 3.2: a record bound by a saved exchange key is judged by its name too. The key table is faked here;
 * the real NSE and BSE save path is in scraper/tests/integration/live-name-rename.integration.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('./ipo-source-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ipo-source-keys')>()),
  resolveBySourceKeys: vi.fn(async () => ({ kind: 'bound', ipoId: 'ipo-1', keyIds: ['k1'], revisionProven: false })),
}));

import { ADMIN_FIELD_AUDIT_ACTION } from '../services/admin-field-write';
import { ADMIN_NAME_EDIT_ACTION, resolveIpoRow, type IpoIdentity } from './ipo-identity';
import type { IPORepository } from './ipo-repository';

const ROW = { id: 'ipo-1', slug: 'oswal-cables-limited', companyName: 'Oswal Cables Limited', offeringType: 'IPO', symbol: 'KWAL' };

/** How the matched key was bound; no admin wrote the page name. */
const rows = () => Object.assign(Promise.resolve([{ boundVia: 'KEY' }]), { limit: async () => [] });
const keyDb = { select: () => ({ from: () => ({ where: rows }) }) };

const run = (companyName: string) => {
  const flag = vi.fn(async () => {});
  const repo = { findByIdUncached: async () => ROW, sourceKeyDb: () => keyDb, recordAliasIdentityHold: flag };
  const identity = {
    companyName,
    normalizedName: companyName.toLowerCase(),
    slug: companyName.toLowerCase().replace(/ /g, '-'),
    symbol: 'KWAL',
    offeringType: 'IPO',
    sourceKeys: [{ source: 'NSE', keyType: 'NSE_ISSUE', keyValue: 'KWAL|SME' }],
  } as IpoIdentity;
  return { flag, bound: resolveIpoRow(repo as unknown as IPORepository, identity) };
};

describe('saved exchange key', () => {
  it("reads former names under the admin write's own audit action", () => {
    expect(ADMIN_NAME_EDIT_ACTION).toBe(ADMIN_FIELD_AUDIT_ACTION);
  });

  it("holds and flags another company's record", async () => {
    const { flag, bound } = run('Sona Metals Limited');
    await expect(bound).rejects.toMatchObject({ name: 'IdentityHeldForReviewError' });
    expect(flag).toHaveBeenCalledTimes(1);
  });

  it.each(['Oswal Cables Limited', 'Oswal Cables Ltd'])('binds the record of %s', async (name) => {
    const { flag, bound } = run(name);
    await expect(bound).resolves.toMatchObject({ id: 'ipo-1' });
    expect(flag).not.toHaveBeenCalled();
  });
});

describe('saved exchange key, a Shree / Shri / Sri spelling (requirement 3.2)', () => {
  const page = { ...ROW, companyName: 'Shree Oswal Cables Limited', openDate: '2026-12-28', priceRangeMin: 100, priceRangeMax: 105 };
  const terms = { openDate: '2026-12-28', closeDate: '2026-12-30', priceRangeMin: 100, priceRangeMax: 105 };
  const boards: ReadonlyArray<readonly [string, string, string, string]> = [['MAINBOARD', 'NSE', 'NSE_ISSUE', 'KWAL|EQ'], ['SME', 'NSE', 'NSE_ISSUE', 'KWAL|SME'], ['SME', 'BSE', 'BSE_IPO_NO', '7001']];

  const send = (board: (typeof boards)[number], over: Partial<IpoIdentity>, stored: object = page) => {
    const [segment, source, keyType, keyValue] = board;
    const flag = vi.fn(async () => {});
    const repo = { findByIdUncached: async () => stored, findAllBySymbol: async () => [], sourceKeyDb: () => keyDb, recordAliasIdentityHold: flag };
    const identity = {
      companyName: 'Shri Oswal Cables Limited', normalizedName: 'shri oswal cables', slug: 'shri-oswal-cables-limited',
      symbol: 'KWAL', offeringType: 'IPO', segment, sourceKeys: [{ source, keyType, keyValue }], ...terms, ...over,
    } as IpoIdentity;
    return { flag, bound: resolveIpoRow(repo as unknown as IPORepository, identity) };
  };

  it.each(boards)('%s %s: binds Shri and Sri records to the Shree page', async (...board) => {
    for (const companyName of ['Shri Oswal Cables Limited', 'Sri Oswal Cables Ltd']) {
      const { flag, bound } = send(board, { companyName });
      await expect(bound).resolves.toMatchObject({ id: 'ipo-1' });
      expect(flag).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['a postponed open date', { openDate: '2026-12-30', closeDate: '2027-01-01' }],
    ['a raised upper band', { priceRangeMax: 110 }],
  ])('binds its own record with %s', async (_what, over) => {
    for (const board of boards) {
      for (const symbol of ['KWAL', null]) {
        const { flag, bound } = send(board, { ...over, symbol });
        await expect(bound).resolves.toMatchObject({ id: 'ipo-1' });
        expect(flag).not.toHaveBeenCalled();
      }
    }
  });

  it.each([
    ['another rest of the name', { companyName: 'Shri Oswal Wires Limited' }],
    ['another symbol', { symbol: 'SOWL' }],
  ])('holds a record with %s', async (_what, over) => {
    for (const board of boards) {
      const { flag, bound } = send(board, over);
      await expect(bound).rejects.toMatchObject({ name: 'IdentityHeldForReviewError' });
      expect(flag).toHaveBeenCalledTimes(1);
    }
  });

  it('binds when the page states no symbol, date or band', async () => {
    const thin = { ...page, symbol: null, openDate: null, priceRangeMin: null, priceRangeMax: null };
    await expect(send(boards[0], {}, thin).bound).resolves.toMatchObject({ id: 'ipo-1' });
  });

  it('the exact spelling is not held for a moved date or band', async () => {
    const { flag, bound } = send(boards[0], { companyName: 'Shree Oswal Cables Limited', openDate: '2026-12-29', priceRangeMin: 90 });
    await expect(bound).resolves.toMatchObject({ id: 'ipo-1' });
    expect(flag).not.toHaveBeenCalled();
  });
});
