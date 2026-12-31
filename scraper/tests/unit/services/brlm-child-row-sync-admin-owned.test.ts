import { describe, it, expect } from 'vitest';
import { syncBrlmChildRows } from '@ipodhan/shared/services/brlm-child-row-sync';

/**
 * Requirement 8.5: the page shows BRLM names from ipo_intermediaries. A scraper write leaves an
 * admin-owned intermediaries list alone; the admin's own lead manager save must still reach it.
 */
function ownedListTx() {
  const deleted: unknown[] = [];
  const stored = [
    { id: 'a', key: 'axis', name: 'Axis Capital Limited' },
    { id: 'b', key: 'icici', name: 'ICICI Securities Limited' },
  ];
  // Every query is awaitable and chainable; only the BRLM row read returns rows.
  const chain = (rows: unknown[]): unknown =>
    new Proxy(Promise.resolve(rows), {
      get: (p, k) => (k === 'then' ? p.then.bind(p) : () => chain(rows)),
    });
  let selects = 0;
  const tx = {
    execute: async () => ({ rows: [{ id: 'ipo-1' }] }),
    select: () => chain(selects++ === 0 ? stored : []),
    delete: () => ({ where: async (w: unknown) => void deleted.push(w) }),
    update: () => chain([]),
    insert: () => chain([]),
  };
  return { tx: tx as never, deleted };
}

describe('syncBrlmChildRows on an admin-owned intermediaries list', () => {
  it('a scraper write leaves the rows', async () => {
    const { tx, deleted } = ownedListTx();
    await expect(syncBrlmChildRows(tx, 'ipo-1', [])).resolves.toMatchObject({ skipped: 'ADMIN_OWNED', deleted: 0 });
    expect(deleted).toHaveLength(0);
  });

  it("the admin's own save removes the rows the admin's lead manager list no longer names", async () => {
    const { tx } = ownedListTx();
    await expect(syncBrlmChildRows(tx, 'ipo-1', [], { adminWrite: true })).resolves.toMatchObject({ skipped: null, deleted: 2 });
  });
});
