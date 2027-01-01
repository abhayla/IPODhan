// 11.3: when a stored table row is another company's document's, and when it must stay.
import { describe, it, expect } from 'vitest';
import { decideForeignRow } from '../../../src/services/foreign-document-table-clear.js';

const col = (name: string, notNull = false) => ({ name, notNull });
const list = { kind: 'list' as const, columns: { name: col('name', true), waca: col('waca') } };
const cells = { kind: 'cells' as const, columns: { fiscalYear: col('fiscal_year', true), revenue: col('revenue'), pat: col('pat') } };
const printed = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k, [v]]));
const base = { held: false, rewritten: false, laterFields: new Set<string>(), ownRow: undefined, sameValue: (a: string, b: string) => a === b };
const promoter = { ...base, table: list, row: { name: 'A Person', waca: '12.5' }, printed: printed({ name: 'A Person', waca: '12.5' }) };
const statement = { ...base, table: cells, row: { fiscal_year: 2026, revenue: '50', pat: '5' }, printed: printed({ fiscalYear: '2026', revenue: '50', pat: '5' }) };

describe('decideForeignRow', () => {
  it('removes a list row that still holds what the foreign document printed', () => {
    expect(decideForeignRow(promoter).action).toBe('remove');
  });
  it('removes a statement row left with no value', () => {
    expect(decideForeignRow(statement).action).toBe('remove');
  });
  it('blanks only the cells the foreign document wrote', () => {
    expect(decideForeignRow({ ...statement, printed: printed({ revenue: '50' }) })).toEqual({ action: 'blank', fields: ['revenue'] });
  });
  it('reports a changed cell of a kept row, and of a blanked one', () => {
    const changed = { ...statement, row: { fiscal_year: 2026, revenue: '51', pat: '5' } };
    expect(decideForeignRow(changed)).toEqual({ action: 'blank', fields: ['pat'], changed: ['revenue'] });
    expect(decideForeignRow({ ...changed, printed: printed({ revenue: '50' }) })).toEqual({ action: 'untouched', changed: ['revenue'] });
    expect(decideForeignRow({ ...changed, laterFields: new Set(['revenue']) })).toEqual({ action: 'blank', fields: ['pat'] });
    expect(decideForeignRow({ ...changed, printed: printed({ revenue: '50' }), ownRow: printed({ revenue: '51' }) })).toEqual({ action: 'untouched' });
  });
  it('keeps what the own document printed too', () => {
    expect(decideForeignRow({ ...statement, ownRow: statement.printed }).action).toBe('ownAgrees');
  });
  it('keeps an admin or hidden row, and a list a later source rewrote', () => {
    expect(decideForeignRow({ ...promoter, held: true }).action).toBe('held');
    expect(decideForeignRow({ ...promoter, rewritten: true }).action).toBe('laterSource');
  });
  it('never guesses: a list row changed since is left and counted', () => {
    expect(decideForeignRow({ ...promoter, row: { name: 'A Person', waca: '20' } }).action).toBe('unproven');
  });
});
