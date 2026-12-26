import { describe, expect, it } from 'vitest';
import { planZeroRepair, selectCells, summarizeByIpo, toCsv, type StoredRow } from '../../../scripts/repair-unread-category-zero';

const row = (id: string, over: Record<string, unknown> = {}): StoredRow => ({
  id, ipoId: 'i1', slug: 'x', segment: 'SME', status: 'CLOSED', exchanges: ['NSE'], scope: 'NSE_ONLY', at: '2026-12-10 17:00', order: Number(id.slice(1)),
  total_subscription: '2.50', shown: false, ...over,
});
const blanked = (rows: StoredRow[]) => planZeroRepair(rows).filter((c) => c.action === 'blank').map((c) => `${c.rowId}:${c.column}`);
const allZero = { qib_subscription: '0.00', nii_subscription: '0.00', retail_subscription: '0.00' };

describe('stored 0.00 categories (E-sme-sub-zero)', () => {
  it('keeps a true early zero: QIB not bid yet, no share counts stored', () => {
    const rows = [row('r1', { total_subscription: '0.40', qib_subscription: '0.00', nii_subscription: '0.20', retail_subscription: '0.90' })];
    expect(blanked(rows)).toEqual([]);
    expect(planZeroRepair(rows)).toMatchObject([{ column: 'qib_subscription', action: 'keep' }]);
  });

  it('keeps a zero before anyone has bid, and a zero with shares offered or bid', () => {
    expect(blanked([row('r1', { total_subscription: '0.00', ...allZero })])).toEqual([]);
    expect(blanked([row('r1', { ...allZero, qib_shares_offered: '10', nii_shares_offered: '10', retail_shares_bid: '5' })])).toEqual([]);
  });

  it('keeps all-zero categories when the total could be the market maker alone', () => {
    expect(blanked([row('r1', { total_subscription: '0.14', ...allZero })])).toEqual([]);
  });

  it('never blanks when a category that really has bids, stored or not, can explain the total', () => {
    const action = (over: Record<string, unknown>) => planZeroRepair([row('r1', { ...allZero, ...over })]).map((c) => c.action);
    // market maker alone: at most 10% of the issue, about 0.14 of a book without the anchor portion
    expect(action({ total_subscription: '0.14' })).toEqual(['keep', 'keep', 'keep']);
    // stored employee bids explain it
    expect(action({ employee_subscription: '1.20' })).not.toContain('blank');
    // categories that are not stored: a shareholder quota on a mainboard issue, or a reserved quota with no figure
    expect(action({ segment: 'MAINBOARD' })).toEqual(['undecided', 'undecided', 'undecided']);
    expect(action({ other_quota: true })).toEqual(['undecided', 'undecided', 'undecided']);
  });

  it('blanks QIB, NII and retail all 0.00 beside a total above zero', () => {
    expect(blanked([row('r1', allZero)])).toEqual(['r1:qib_subscription', 'r1:nii_subscription', 'r1:retail_subscription']);
  });

  it('does not call them false when another category explains the total', () => {
    expect(blanked([row('r1', { ...allZero, employee_subscription: '1.20' })])).toEqual([]);
    expect(blanked([row('r1', { ...allZero, others_subscription: '1.20' })])).toEqual([]);
  });

  it('leaves a part of a proven-false NII zero undecided', () => {
    const cells = planZeroRepair([row('r1', { ...allZero, b_nii_subscription: '0.00' })]);
    expect(cells.find((c) => c.column === 'b_nii_subscription')?.action).toBe('undecided');
  });

  it('blanks a zero that follows a figure above zero in the same book, and only there', () => {
    const earlier = row('r1', { qib_subscription: '1.10', retail_subscription: '2.00' });
    expect(blanked([earlier, row('r2', { qib_subscription: '0.00', retail_subscription: '3.00' })])).toEqual(['r2:qib_subscription']);
    expect(blanked([earlier, row('r2', { scope: 'BSE_ONLY', qib_subscription: '0.00', retail_subscription: '3.00' })])).toEqual([]);
    expect(blanked([row('r1', { qib_subscription: '0.00', retail_subscription: '3.00' }), row('r2', { qib_subscription: '1.10' })])).toEqual([]);
  });

  it('limits to the latest reading or named IPOs, and the summary adds up to the list', () => {
    const rows = [row('r1', allZero), row('r2', { ...allZero, shown: true }), row('r3', { ...allZero, shown: true, ipoId: 'i2', slug: 'y', segment: 'MAINBOARD', status: 'OPEN', exchanges: ['NSE', 'BSE'] })];
    const cells = planZeroRepair(rows);
    expect(selectCells(cells, { latestOnly: true }).map((c) => c.rowId)).toEqual(['r2', 'r2', 'r2', 'r3', 'r3', 'r3']);
    expect(selectCells(cells, { slugs: ['y'] }).map((c) => c.slug)).toEqual(['y', 'y', 'y']);
    const summary = summarizeByIpo(cells);
    expect(summary).toEqual([
      { slug: 'x', type: 'NSE SME', state: 'closed', blank: 6, blankInLatest: 3, kept: 0, undecided: 0 },
      { slug: 'y', type: 'mainboard', state: 'open', blank: 0, blankInLatest: 0, kept: 0, undecided: 3 },
    ]);
    const csv = toCsv(cells).trim().split('\n');
    expect(csv).toHaveLength(1 + 9);
    expect(csv[1]).toBe('x,NSE SME,closed,2026-12-10 17:00,qib_subscription,0.00,no,blank,QIB NII and retail all 0.00 beside a total of 2.50,r1');
    expect(csv[7]).toContain(',undecided,');
  });
});
