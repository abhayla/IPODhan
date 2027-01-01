// 11.3: the repair of another company's document also runs the table clear, in the same transaction, while the
// per-row receipts that prove the rows still exist (the DB proof is the integration test of the same name).
import { describe, it, expect, vi } from 'vitest';

const order: string[] = [];
vi.mock('@ipodhan/shared/services/field-hold', () => ({
  lockAndReadFieldHolds: async (_tx: unknown, ids: string[]) =>
    new Map(ids.map((id) => [id, { writeBlocked: false, hidden: false, protectedFields: new Set<string>() }])),
  protectionTableName: (t: string) => t,
}));
vi.mock('../../../src/services/foreign-document-table-clear.js', () => ({
  clearForeignDocumentTables: async () => {
    order.push('tables');
    return { cleared: ['promoters[a person]'], held: [], laterSource: [], ownDocumentAgrees: [], unproven: ['ipo_risk_factors: 1 row(s)'], reopenedPlanRows: 2 };
  },
}));

const { repairForeignDocument } = await import('../../../src/services/foreign-document-repair.js');

const db = {
  execute: async (q: { queryChunks?: unknown[] }) => {
    const text = JSON.stringify(q.queryChunks ?? []);
    if (text.includes('DELETE FROM document_field_receipts')) order.push('receipts deleted');
    return { rows: [] };
  },
  transaction: async (run: (tx: unknown) => Promise<void>) => run(db),
};
const doc = {
  documentId: '11300000-0000-4000-8000-0000000000d1', docType: 'RHP', sha256: null, leg: 'cin' as const, by: 'cin' as const,
  basis: 'prints CIN X', ipo: { id: '11300000-0000-4000-8000-000000000001', cin: null, slug: 'a', companyName: 'A', openDate: null },
  owner: { id: '11300000-0000-4000-8000-000000000002', slug: 'b', companyName: 'B', cin: 'X' },
};

describe('repairForeignDocument and table rows', () => {
  it('clears the table rows before the receipts go, and reports them', async () => {
    const result = await repairForeignDocument(db as never, doc, { apply: true });
    expect(order).toEqual(['tables', 'receipts deleted']);
    expect(result.cleared).toContain('promoters[a person]');
    expect(result.unproven).toEqual(['ipo_risk_factors: 1 row(s)']);
    expect(result.reopenedPlanRows).toBe(2);
  });
});
