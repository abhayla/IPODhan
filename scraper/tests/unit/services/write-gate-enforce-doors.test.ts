/**
 * D50: the scraper-side doors honour their enforce switch. Real upsertIPO and clearIpoDetailsColumn with real
 * gate counters; only the database edges are faked. Flags default to shadow: nothing here sets one in prod.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ipodhan/shared', () => ({ db: {}, getRedisClient: () => ({}) }));
vi.mock('@ipodhan/shared/db/schema', async (importOriginal) => ({ ...(await importOriginal<typeof import('@ipodhan/shared/db/schema')>()), ipoDemandGraph: {} }));
vi.mock('@ipodhan/shared/utils/registrar-matcher', () => ({ resolveRegistrarId: () => null }));
vi.mock('@ipodhan/shared/repositories', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ipodhan/shared/repositories')>();
  const track = vi.fn().mockResolvedValue(1);
  return {
    ...actual,
    FieldSourcesRepository: vi.fn().mockImplementation(() => ({ bulkTrackFieldUpdates: track, withDb: () => ({ bulkTrackFieldUpdates: track }) })),
    DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
    RegistrarRepository: vi.fn().mockImplementation(() => ({ findAll: vi.fn().mockResolvedValue([]) })),
  };
});
vi.mock('../../../src/config/feature-flags.js', () => ({ FEATURE_FLAGS: { ENABLE_DATA_CONSOLIDATION: true, ENABLE_SOURCE_TRACKING: true }, shouldUseFeature: () => false }));
vi.mock('../../../src/services/data-consolidation-service.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../src/services/data-consolidation-service.js')>()), DataConsolidationService: vi.fn() }));

const { upsertIPO } = await import('../../../src/services/data-persister.js');
const { clearIpoDetailsColumn } = await import('../../../src/services/ipo-details-clear.js');
const { withFetchProvenance } = await import('@ipodhan/shared/write-path');
const { WriteGateRefusedError, resetShadowCounters, ENFORCE_FLAG_BY_GROUP, DOOR_GROUPS, getShadowCounters } = await import('@ipodhan/shared/write-path');

function enforceThrough(group: (typeof DOOR_GROUPS)[number]) {
  for (const g of DOOR_GROUPS) {
    process.env[ENFORCE_FLAG_BY_GROUP[g]] = 'enforce';
    if (g === group) break;
  }
}

const scraped = () => ({ companyName: 'Mopshop Distribution Ltd.', issueSize: 27260000, priceRangeMin: 138, priceRangeMax: 138, openDate: '2026-08-19', closeDate: '2026-08-21', listingExchange: 'BSE', segment: 'SME', offeringType: 'IPO', status: 'CLOSED' }) as any;

function repo() {
  const created = { id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' };
  return {
    findByNormalizedName: vi.fn().mockResolvedValue(null), findBySlug: vi.fn().mockResolvedValue(null), findByFuzzyName: vi.fn().mockResolvedValue(null), findBySymbol: vi.fn().mockResolvedValue(null),
    create: vi.fn(async (_d: unknown, o?: { inTx?: (tx: unknown, c: unknown) => Promise<void> }) => { await o?.inTx?.({}, created); return created; }),
    update: vi.fn(),
  } as any;
}

afterEach(() => { for (const g of DOOR_GROUPS) delete process.env[ENFORCE_FLAG_BY_GROUP[g]]; });
beforeEach(() => resetShadowCounters());

describe('upsertIPO (main-merge door)', () => {
  it('in shadow a web source with no URL scope still writes', async () => {
    const r = repo();
    await upsertIPO(r, scraped(), 'BSE', null);
    expect(r.create).toHaveBeenCalled();
  });

  it('in enforce a write the gate refuses (web source, no URL + fetch time) writes nothing', async () => {
    enforceThrough('main-merge');
    const r = repo();
    await expect(upsertIPO(r, scraped(), 'BSE', null)).rejects.toBeInstanceOf(WriteGateRefusedError);
    expect(r.create).not.toHaveBeenCalled();
    expect(r.update).not.toHaveBeenCalled();
  });

  it('a later group alone does not enforce the main-merge door', async () => {
    process.env[ENFORCE_FLAG_BY_GROUP.documents] = 'enforce';
    const r = repo();
    await upsertIPO(r, scraped(), 'BSE', null);
    expect(r.create).toHaveBeenCalled();
  });
});

describe('a main-merge refusal costs only the bad field', () => {
  it('creates the row without the refused field', async () => {
    enforceThrough('main-merge');
    const r = repo();
    await withFetchProvenance({ sourceUrl: 'https://api.bseindia.com/x', fetchedAt: new Date('2026-12-18T10:00:00Z') }, () => upsertIPO(r, { ...scraped(), leadManagers: [] } as never, 'BSE', null));
    expect(r.create).toHaveBeenCalled();
    expect(r.create.mock.calls[0][0].leadManagers ?? null).toBeNull();
  });
});

describe('a document (DRHP) claim is the documents door, not the main merge (D50)', () => {
  it('main-merge enforce does not refuse a filing write that has no quote yet', async () => {
    enforceThrough('main-merge');
    const r = repo();
    await upsertIPO(r, scraped(), 'DRHP', null);
    expect(r.create).toHaveBeenCalled();
    expect(Object.keys(getShadowCounters())).toContain('data-persister.upsertIPO:document|DRHP');
    expect(Object.keys(getShadowCounters())).not.toContain('data-persister.upsertIPO|DRHP');
  });

  it('documents enforce still refuses it, and writes nothing', async () => {
    enforceThrough('documents');
    const r = repo();
    await expect(upsertIPO(r, scraped(), 'DRHP', null)).rejects.toBeInstanceOf(WriteGateRefusedError);
    expect(r.create).not.toHaveBeenCalled();
    expect(r.update).not.toHaveBeenCalled();
  });
});

describe('B1: a write that passed the outer upsertIPO door is not gated a second time', () => {
  it('under main-merge enforce, a web write with URL + fetch time still reaches updateReportingHolds, with no inner door', async () => {
    enforceThrough('main-merge');
    const r = repo();
    r.updateReportingHolds = vi.fn().mockResolvedValue({ dropped: [] });
    const existing = { id: 'ipo-1', slug: 'mopshop-distribution-ltd', companyName: 'Mopshop Distribution Ltd.', status: 'UPCOMING', segment: 'SME', listingExchanges: ['BSE'], offeringType: 'IPO' } as any;
    await withFetchProvenance({ sourceUrl: 'https://api.bseindia.com/x', fetchedAt: new Date('2026-12-18T10:00:00Z') }, () => upsertIPO(r, scraped(), 'BSE', existing));
    expect(r.updateReportingHolds).toHaveBeenCalled();
    for (const call of r.updateReportingHolds.mock.calls) expect(call[2]?.door).toBeUndefined();
  });
});

describe('clearIpoDetailsColumn (fill-jobs door)', () => {
  const tx = () => ({ execute: vi.fn().mockResolvedValue({ rows: [{ ipo_id: 'x' }] }) });

  it('clears in shadow even when the gate would refuse (no source named)', async () => {
    const t = tx();
    expect(await clearIpoDetailsColumn(t as never, { ipoId: 'x', column: 'ofsIssue', door: 'lone-leg-repair.clear', source: '' })).toBe(true);
    expect(t.execute).toHaveBeenCalled();
  });

  it('keeps the stored value when the fill-jobs door is in enforce and the gate refuses', async () => {
    enforceThrough('fill-jobs');
    const t = tx();
    expect(await clearIpoDetailsColumn(t as never, { ipoId: 'x', column: 'ofsIssue', door: 'lone-leg-repair.clear', source: '' })).toBe(false);
    expect(t.execute).not.toHaveBeenCalled();
  });

  it('a named source clears even in enforce (a not-found claim passes the gate)', async () => {
    enforceThrough('fill-jobs');
    const t = tx();
    expect(await clearIpoDetailsColumn(t as never, { ipoId: 'x', column: 'ofsIssue', door: 'lone-leg-repair.clear', source: 'repair-lone-leg' })).toBe(true);
  });
});
