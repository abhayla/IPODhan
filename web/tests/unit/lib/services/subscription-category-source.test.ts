import { describe, it, expect, vi } from 'vitest';

const rows: unknown[] = [];
vi.mock('@/lib/db', () => ({
  fieldSources: {},
  db: { select: () => ({ from: () => ({ where: async () => rows }) }) },
}));
vi.mock('drizzle-orm', () => ({ and: () => null, eq: () => null }));

import { getChittorgarhCategories } from '@/lib/services/subscription-finality';

describe('getChittorgarhCategories (OD-319)', () => {
  const row = (fieldName: string, snapshotId: string, method = 'chittorgarh-sme-category') => ({ fieldName, dataLineage: { method, snapshotId } });

  it('names only the cells filled on the shown snapshot, in table order', async () => {
    rows.splice(0, rows.length, row('retailSubscription', 's2'), row('qibSubscription', 's2'), row('niiSubscription', 's1'), row('totalSubscription', 's2', 'other'));
    expect(await getChittorgarhCategories('i', 's2')).toEqual(['QIB', 'Retail']);
    expect(await getChittorgarhCategories('i', undefined)).toEqual([]);
  });
});
