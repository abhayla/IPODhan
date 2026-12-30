/**
 * Requirement 3.2: a record bound by a saved exchange key is judged by its name too. The key table is faked here;
 * the real NSE and BSE save path is in scraper/tests/integration/live-name-rename.integration.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('./ipo-source-keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ipo-source-keys')>()),
  resolveBySourceKeys: vi.fn(async () => ({ kind: 'bound', ipoId: 'ipo-1', keyIds: ['k1'], revisionProven: false })),
}));

import { resolveIpoRow, type IpoIdentity } from './ipo-identity';
import type { IPORepository } from './ipo-repository';

const ROW = { id: 'ipo-1', slug: 'oswal-cables-limited', companyName: 'Oswal Cables Limited', offeringType: 'IPO', symbol: 'KWAL' };

/** The one query made through it: how the matched key was bound. */
const keyDb = { select: () => ({ from: () => ({ where: async () => [{ boundVia: 'KEY' }] }) }) };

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
