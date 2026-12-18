/** Removing an override needs a reason of the same minimum length as a save, checked before any database call. */
import { describe, expect, it, vi } from 'vitest';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn(() => { throw new Error('database must not be touched'); }) }));
vi.mock('@/lib/db', () => ({ db: {}, getDb }));

import { removeOverride } from '@/lib/admin/field-overrides';

const ID = '11111111-1111-4111-8111-111111111111';

describe('removeOverride reason', () => {
  it.each(['', '   ', 'too short', '          x         '])('refuses %j without touching the database', async (reason) => {
    const out = await removeOverride(ID, 'ipos.price_band_max', reason, 'admin');
    expect(out.removed).toBe(0);
    expect(out.issues[0]?.code).toBe('OVERRIDE_REASON_SHORT');
    expect(getDb).not.toHaveBeenCalled();
  });

  it('refuses a missing reason', async () => {
    const out = await removeOverride(ID, 'ipos.price_band_max', undefined as unknown as string, 'admin');
    expect(out.issues[0]?.code).toBe('OVERRIDE_REASON_SHORT');
  });
});
