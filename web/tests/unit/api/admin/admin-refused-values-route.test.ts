/** Document reading PR 1d: the list of values the checks refused is admin only, and says why each was refused. */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

const execute = vi.fn();
vi.mock('@/lib/db', () => ({ getDb: () => ({ execute }), db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: vi.fn(() => ({})) }));

import { GET } from '@/app/api/admin/refused-values/route';
import { listRefusedValues } from '@/lib/admin/refused-values';

describe('/api/admin/refused-values', () => {
  it('answers 401 without admin auth and reads nothing', async () => {
    expect((await GET(new NextRequest('http://localhost/api/admin/refused-values'))).status).toBe(401);
    expect(execute).not.toHaveBeenCalled();
  });

  it('lists each refused value with its IPO, reason and time read as UTC', async () => {
    execute.mockResolvedValueOnce({
      rows: [
        {
          id: 'f1', company: 'Oswal Cables', slug: 'oswal-cables', status: 'OPEN', tableName: 'ipos', fieldName: 'faceValue',
          ruleId: 'DOC_CHECK:face_value_set', value: '710', cause: 'PRICE_BAND_AD: check_failed: 710', occurredAt: '2026-12-23 09:00:00', total: '1',
        },
      ],
    });
    const list = await listRefusedValues();
    expect(list.total).toBe(1);
    expect(list.items).toEqual([
      {
        id: 'f1', company: 'Oswal Cables', slug: 'oswal-cables', status: 'OPEN', field: 'ipos.faceValue',
        rule: 'DOC_CHECK:face_value_set', value: '710', cause: 'PRICE_BAND_AD: check_failed: 710', occurredAt: '2026-12-23T09:00:00.000Z',
      },
    ]);
  });
});
