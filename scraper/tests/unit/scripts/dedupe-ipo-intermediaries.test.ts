import { describe, it, expect } from 'vitest';
import { planDedupe, pickSurvivor, ledgerChanges, type IntermediaryRow } from '../../../scripts/dedupe-ipo-intermediaries';

const row = (over: Partial<IntermediaryRow>): IntermediaryRow => ({
  id: 'a',
  ipoId: 'ipo-1',
  role: 'BRLM',
  name: 'Axis Capital',
  normalizedName: 'axis capital',
  sebiRegNo: null,
  contactPerson: null,
  phone: null,
  email: null,
  grievanceEmail: null,
  createdAt: '2026-10-13T18:50:20.973Z',
  ...over,
});

describe('dedupe-ipo-intermediaries planDedupe', () => {
  it('the staging case: keeps the fuller name, deletes the other', () => {
    const plan = planDedupe([
      row({ id: '31f52360', name: 'Axis Capital' }),
      row({ id: '8476dd01', name: 'Axis Capital Limited' }),
    ]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.keep.id).toBe('8476dd01');
    expect(plan.groups[0]!.victims.map((v) => v.id)).toEqual(['31f52360']);
  });

  it('same name: earliest created_at wins, then smallest id', () => {
    expect(pickSurvivor([row({ id: 'b', createdAt: '2026-10-14' }), row({ id: 'c', createdAt: '2026-10-13' })]).id).toBe('c');
    expect(pickSurvivor([row({ id: 'z' }), row({ id: 'm' })]).id).toBe('m');
  });

  it('one bank in two roles, different IPOs, and unbackfilled rows are not groups', () => {
    const plan = planDedupe([
      row({ id: '1', role: 'BRLM' }),
      row({ id: '2', role: 'REGISTRAR' }),
      row({ id: '3', ipoId: 'ipo-2' }),
      row({ id: '4', normalizedName: '' }),
      row({ id: '5', normalizedName: '' }),
    ]);
    expect(plan.groups).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it('rows with different populated contact data are a CONFLICT and nothing is deleted', () => {
    const plan = planDedupe([row({ id: '1', email: 'a@x.in' }), row({ id: '2', email: 'b@x.in' })]);
    expect(plan.groups).toEqual([]);
    expect(plan.conflicts).toEqual([{ ipoId: 'ipo-1', role: 'BRLM', normalizedName: 'axis capital', ids: ['1', '2'], fields: ['email'] }]);
  });

  it('a populated field on one row and null on the other is not a conflict', () => {
    const plan = planDedupe([row({ id: '1', email: 'a@x.in' }), row({ id: '2' })]);
    expect(plan.groups).toHaveLength(1);
  });

  it('a sole phone or email held only by the row that would be deleted is carried onto the survivor (OD-196)', () => {
    const plan = planDedupe([
      row({ id: '31f52360', name: 'Axis Capital' , phone: '022-1234', email: 'ipo@axis.in' }),
      row({ id: '8476dd01', name: 'Axis Capital Limited' }),
    ]);
    expect(plan.groups[0]!.keep.id).toBe('8476dd01');
    expect(plan.groups[0]!.carry).toEqual({ phone: '022-1234', email: 'ipo@axis.in' });
    const ledger = ledgerChanges(plan, new Set(['31f52360']));
    expect(ledger.filter((c) => c.field === 'phone' || c.field === 'email').map((c) => [c.rowKey, c.field, c.after])).toEqual([
      ['8476dd01', 'phone', '022-1234'],
      ['8476dd01', 'email', 'ipo@axis.in'],
    ]);
  });

  it('a field the survivor already holds is never overwritten by a victim', () => {
    const plan = planDedupe([
      row({ id: '1', name: 'Axis Capital Limited', phone: '1' }),
      row({ id: '2', name: 'Axis Capital', phone: '1', email: 'x@y.in' }),
    ]);
    expect(plan.groups[0]!.carry).toEqual({ email: 'x@y.in' });
  });

  it('three rows in one group delete two; ledger lists only deleted ids when applying', () => {
    const plan = planDedupe([row({ id: '1' }), row({ id: '2' }), row({ id: '3' })]);
    expect(plan.groups[0]!.victims).toHaveLength(2);
    expect(ledgerChanges(plan, null)).toHaveLength(2);
    expect(ledgerChanges(plan, new Set(['2']))).toHaveLength(1);
  });
});
