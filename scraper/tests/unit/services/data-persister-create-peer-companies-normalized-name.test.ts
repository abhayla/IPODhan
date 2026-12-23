// implements: R-158
/**
 * Item 1 slice s1 (row-key prep, F-74): `createPeerCompanies` in
 * `data-persister.ts` is the Moneycontrol peer-company write path — a
 * SEPARATE write site from the filing-persister peer_companies path already
 * covered by `filing-persister-normalized-name.test.ts`. Tier A review
 * (round 1) found the reviewer could delete the `normalizedName:` assignment
 * at this specific site and the entire scraper suite (259 files, 3284 tests)
 * stayed green — no test anywhere referenced `createPeerCompanies`. This
 * file closes that gap.
 */
import { describe, it, expect, vi } from 'vitest';
import { normalizeCompanyNameForMatching } from '@ipodhan/shared/utils/company-name-normalizer';
import { createPeerCompanies } from '../../../src/services/data-persister.js';
import type { PeerCompanyRepository } from '../../../src/repositories/peer-company-repository.js';
import type { ScrapedPeerCompany } from '../../../src/scrapers/peer-companies-scraper.js';

function makeScrapedPeers(): ScrapedPeerCompany[] {
  return [
    {
      companyName: 'Alpha Industries Limited',
      symbol: 'ALPHA',
      sector: 'Manufacturing',
      isListed: true,
      peRatio: 18.2,
      eps: 12.5,
      dilutedEps: 12.1,
      ronw: 15.4,
      nav: 88.2,
      pbvRatio: 2.1,
      dataSource: 'MONEYCONTROL',
    },
    {
      companyName: 'Beta Enterprises Pvt Ltd',
      symbol: 'BETA',
      sector: 'Manufacturing',
      isListed: true,
      peRatio: 22.0,
      eps: 9.0,
      dilutedEps: 8.8,
      ronw: 11.0,
      nav: 60.0,
      pbvRatio: 1.7,
      dataSource: 'MONEYCONTROL',
    },
  ];
}

function makeRepo() {
  const replaceForIpo = vi.fn(async (_ipoId: string, rows: Array<Record<string, unknown>>) =>
    rows.map((r, i) => ({ id: `peer-${i}`, ...r }))
  );
  const repo = { replaceForIpo } as unknown as PeerCompanyRepository;
  return { repo, replaceForIpo };
}

describe('createPeerCompanies (Moneycontrol path, data-persister.ts) — normalized_name on every row (R-158)', () => {
  it('every row handed to replaceForIpo carries a non-empty normalizedName derived from companyName', async () => {
    const { repo, replaceForIpo } = makeRepo();
    const scrapedPeers = makeScrapedPeers();

    await createPeerCompanies(repo, 'ipo-1', scrapedPeers);

    expect(replaceForIpo).toHaveBeenCalledTimes(1);
    const rows = replaceForIpo.mock.calls[0][1] as Array<Record<string, unknown>>;
    expect(rows.length).toBe(2);
    for (const row of rows) {
      expect(row.normalizedName).toBe(
        normalizeCompanyNameForMatching(row.companyName as string)
      );
      expect(row.normalizedName).not.toBe('');
    }
  });

  it('a whitespace-only peer name has no identity: it is skipped, the other peer in the batch still writes (Tier A round-2)', async () => {
    const { repo, replaceForIpo } = makeRepo();
    const scrapedPeers = [...makeScrapedPeers(), { ...makeScrapedPeers()[0], companyName: '   ' }];

    const created = await createPeerCompanies(repo, 'ipo-1', scrapedPeers);

    expect(replaceForIpo).toHaveBeenCalledTimes(1);
    const rows = replaceForIpo.mock.calls[0][1] as Array<Record<string, unknown>>;
    expect(rows.length).toBe(2);
    expect(created).toBe(2);
    expect(rows.every((r) => typeof r.companyName === 'string' && (r.companyName as string).trim() !== '')).toBe(
      true
    );
  });
});

describe('createPeerCompanies with the new-field switch on: one bad peer does not cost the list (W3)', () => {
  it('writes the good peers and keeps the stored row of the bad one', async () => {
    vi.stubEnv('WRITE_GATE_ENFORCE_NEW_FIELDS', 'enforce');
    const { repo, replaceForIpo } = makeRepo();
    const stored = { id: 'old-1', ipoId: 'ipo-1', companyName: 'Z', normalizedName: 'z', peRatio: '10.00' };
    (repo as unknown as { findByIPOId: unknown }).findByIPOId = vi.fn(async () => [stored]);

    await createPeerCompanies(repo, 'ipo-1', [...makeScrapedPeers(), { ...makeScrapedPeers()[0], companyName: 'Z', peRatio: 99 }]);
    vi.unstubAllEnvs();

    const rows = replaceForIpo.mock.calls[0][1] as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.companyName)).toEqual(['Alpha Industries Limited', 'Beta Enterprises Pvt Ltd', 'Z']);
    expect(rows[2]).toMatchObject({ peRatio: '10.00' });
    expect(rows[2]).not.toHaveProperty('id');
  });
});
