/**
 * Row E-sub-bse-fixed-price-zero: a total computed from BSE's bids is stored with no category
 * figures and is marked as computed on the reading's provenance row.
 */
import { describe, it, expect, vi } from 'vitest';
import { createSubscriptionSnapshot } from '../../../src/services/data-persister.js';
import { validateSubscriptionData } from '../../../src/utils/validators.js';
import { confirmReading, markReading } from '../../../src/services/final-subscription-marks.js';

const computed = {
  ipoCompanyName: 'Maharaja Polyfab',
  totalSubscription: 1.13,
  sharesOffered: 5651200,
  totalSharesBid: 6372800,
  computedFromBids: true,
  exchangeTimed: true,
  timestamp: new Date().toISOString(),
};

function fakes() {
  const createSnapshot = vi.fn(async (_data: Record<string, unknown>) => ({ id: 'snap-1' }));
  const repository = {
    findIssueContext: async () => null,
    findLatest: async () => null,
    findShown: async () => null,
    hasExchangeReading: async () => false,
    createSnapshot,
  };
  const trackFieldUpdate = vi.fn(async (_input: Record<string, unknown>) => ({}));
  return { repository, createSnapshot, fieldSources: { trackFieldUpdate } };
}

describe('a subscription total computed from BSE bids', () => {
  it('survives validation and is stored with no category figures, marked as computed', async () => {
    const validated = validateSubscriptionData(computed);
    expect(validated.data?.computedFromBids).toBe(true);
    const { repository, createSnapshot, fieldSources } = fakes();

    const id = await createSubscriptionSnapshot(repository as never, 'ipo-8167', validated.data!, { source: 'BSE', fieldSources: fieldSources as never });

    expect(id).toBe('snap-1');
    const stored = createSnapshot.mock.calls[0][0];
    expect(stored).toMatchObject({ totalSubscription: '1.13', sharesOffered: 5651200, totalSharesBid: 6372800 });
    for (const key of ['qibSubscription', 'niiSubscription', 'retailSubscription', 'employeeSubscription']) expect(stored[key]).toBeUndefined();
    expect(fieldSources.trackFieldUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        fieldName: 'totalSubscription',
        dataLineage: { method: 'computed-from-bse-bids', computedFromBids: true, snapshotId: 'snap-1' },
      })
    );
  });

  it('marks nothing on a total BSE printed', async () => {
    const { repository, fieldSources } = fakes();
    const { computedFromBids: _computed, ...printed } = computed;

    await createSubscriptionSnapshot(repository as never, 'ipo-8167', printed, { source: 'BSE', fieldSources: fieldSources as never });

    expect(fieldSources.trackFieldUpdate).not.toHaveBeenCalled();
  });
});

describe('the final pass marks keep a computed total marked (OD-310)', () => {
  it.each([
    ['the read mark', (store: never) => markReading(store, 'ipo-8167', 'BSE', 'snap-1', computed.timestamp)],
    ['the confirmation', (store: never) => confirmReading(store, 'ipo-8167', 'BSE', 'snap-1')],
  ])('%s', async (_name, mark) => {
    const trackFieldUpdate = vi.fn(async (_input: { dataLineage: Record<string, unknown> }) => ({}));
    const findByField = async () => ({ source: 'BSE', dataLineage: { method: 'computed-from-bse-bids', computedFromBids: true, snapshotId: 'snap-1' } });

    await mark({ findByField, trackFieldUpdate } as never);

    expect(trackFieldUpdate.mock.calls[0][0].dataLineage).toMatchObject({ snapshotId: 'snap-1', computedFromBids: true });
  });
});

// Review B1: the persister's own note moves the mark to the new snapshot before markReading sees it.
describe('a computed total drops what the mark said about an earlier reading (E-final-pass-gaps-30dec)', () => {
  it('persister note, read mark, confirmation: no agreement with Chittorgarh is inherited', async () => {
    let row = {
      source: 'CHITTORGARH',
      dataLineage: { method: 'final-subscription-confirmed', snapshotId: 'old', basis: 'SAME', agreedWith: 'CHITTORGARH', asOn: 'x', url: 'u', readAt: 'r' } as Record<string, unknown>,
    };
    // As the repository does: the new lineage is merged into the stored one.
    const fieldSources = {
      findByField: async () => row,
      trackFieldUpdate: async (i: { source: string; dataLineage: Record<string, unknown> }) => {
        row = { source: i.source, dataLineage: { ...row.dataLineage, ...i.dataLineage } };
      },
    };
    const { repository } = fakes();

    await createSubscriptionSnapshot(repository as never, 'ipo-8167', validateSubscriptionData(computed).data!, { source: 'BSE', fieldSources: fieldSources as never });
    await markReading(fieldSources as never, 'ipo-8167', 'BSE', 'snap-1', computed.timestamp);
    await confirmReading(fieldSources as never, 'ipo-8167', 'BSE', 'snap-1');

    expect(row.dataLineage).toMatchObject({ snapshotId: 'snap-1', computedFromBids: true });
    for (const key of ['basis', 'agreedWith', 'asOn', 'url']) expect(row.dataLineage[key] ?? null).toBeNull();
  });
});
