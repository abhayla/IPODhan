import { describe, it, expect, vi } from 'vitest';
import { reconcileClosedIpoPlans, listResourcedClosedIpoIds } from '../../../src/scheduler/closed-ipo-plan-reconcile.js';

const dbWith = (ids: string[]) => ({
  // First call lists IPO ids; the key read returns no held keys; later calls are the stamping UPDATE.
  execute: vi.fn().mockImplementation(async (q: unknown) => {
    const t = JSON.stringify(q);
    if (t.includes('closed_ipo_resourcing')) return { rows: ids.map((id) => ({ id })) };
    return { rows: [] };
  }),
});

describe('reconcileClosedIpoPlans (E-j-sector-populated)', () => {
  it('plants every resourced closed IPO and counts only the IPOs that gained rows', async () => {
    const plantPlan = vi.fn(async (id: string) => ({ rowsGenerated: 41, inserted: id === 'b' ? 0 : 1, updated: 0 }));
    const r = await reconcileClosedIpoPlans({ db: dbWith(['a', 'b', 'c']), plantPlan });
    expect(plantPlan.mock.calls.map((c) => c[0])).toEqual(['a', 'b', 'c']);
    expect(r).toMatchObject({ ipos: 2, inserted: 2, failed: 0 });
  });

  it('stamps next_due_at only for an IPO that gained rows (OD-81 event 4), not for an unchanged one', async () => {
    const db = dbWith(['a', 'b']);
    const plantPlan = vi.fn(async (id: string) => ({ rowsGenerated: 41, inserted: id === 'a' ? 1 : 0, updated: 0 }));
    await reconcileClosedIpoPlans({ db, plantPlan });
    const updates = db.execute.mock.calls.map((c) => JSON.stringify(c[0])).filter((t) => t.includes('UPDATE ipo_field_plan'));
    expect(updates).toHaveLength(1);
    expect(updates[0]).toContain('next_due_at');
    expect(updates[0]).toContain('next_due_at IS NULL');
  });

  it('one IPO failing does not stop the rest and is counted', async () => {
    const plantPlan = vi.fn(async (id: string) => {
      if (id === 'a') throw new Error('lock timeout');
      return { rowsGenerated: 41, inserted: 1, updated: 0 };
    });
    const r = await reconcileClosedIpoPlans({ db: dbWith(['a', 'b']), plantPlan });
    expect(r).toMatchObject({ ipos: 1, inserted: 1, failed: 1 });
  });

  it('selects only visible LISTED/CLOSED IPOs that already have a resourcing row', async () => {
    const db = dbWith([]);
    await listResourcedClosedIpoIds(db);
    const text = JSON.stringify(db.execute.mock.calls[0][0]);
    expect(text).toContain('closed_ipo_resourcing');
    expect(text).toContain('hidden_at IS NULL');
    expect(text).toContain("'LISTED', 'CLOSED'");
  });
});
