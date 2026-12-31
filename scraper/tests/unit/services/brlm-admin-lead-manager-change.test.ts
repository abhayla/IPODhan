import { describe, it, expect } from 'vitest';
import { applyAdminLeadManagerChange } from '@ipodhan/shared/services/brlm-child-row-sync';

/** Requirement 8.5: on an admin-owned intermediaries list only what this lead manager save changed is applied. */
function fakeTx(stored: Array<{ id: string; key: string; name: string }>) {
  const writes = { deleted: 0, inserted: [] as string[] };
  const chain = (rows: unknown[]): unknown =>
    new Proxy(Promise.resolve(rows), {
      get: (p, k) => (k === 'then' ? p.then.bind(p) : () => chain(rows)),
    });
  let selects = 0;
  const tx = {
    execute: async () => ({ rows: [] }),
    select: () => chain(selects++ === 0 ? stored : []),
    delete: () => ({ where: async () => void writes.deleted++ }),
    update: () => chain([]),
    insert: () => ({ values: async (v: { name: string }) => void writes.inserted.push(v.name) }),
  };
  return { tx: tx as never, writes };
}

describe('applyAdminLeadManagerChange', () => {
  it('adds the new name only: a scraper name the column still holds is not brought back, the admin row stays', async () => {
    const { tx, writes } = fakeTx([
      { id: 'a', key: '', name: 'Axis Capital Limited' },
      { id: 'k', key: '', name: 'Kotak Capital Limited' },
    ]);
    const before = ['Axis Capital Limited', 'ICICI Securities Limited'];
    const out = await applyAdminLeadManagerChange(tx, 'ipo-1', before, [...before, 'SBI Capital Markets Limited']);
    expect(writes).toEqual({ deleted: 0, inserted: ['SBI Capital Markets Limited'] });
    expect(out.after).toEqual(['Axis Capital Limited', 'Kotak Capital Limited', 'SBI Capital Markets Limited']);
  });

  it('removes the row of a name the save removed', async () => {
    const { tx, writes } = fakeTx([{ id: 'a', key: '', name: 'Axis Capital Limited' }]);
    const out = await applyAdminLeadManagerChange(tx, 'ipo-1', ['Axis Capital Limited'], []);
    expect(writes.deleted).toBe(1);
    expect(out).toMatchObject({ changed: true, after: [] });
  });
});
