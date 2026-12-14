import { describe, it, expect } from 'vitest';
import { assertSafeToList, listRowsFromRecords } from '../../../scripts/reconcile-stuck-closed.js';

describe('E1681: the list rows come from the same report 82 records that feed the unsafe-link set', () => {
  it('builds one row per page and keeps the page link', () => {
    const rows = listRowsFromRecords([
      { Company: '<a href="https://www.chittorgarh.com/ipo/a-ipo/1/">A Ltd IPO</a>', 'Closing Date': 'Oct 01, 2026', 'Listing Date': 'Oct 07, 2026' },
      { Company: '<a href="https://www.chittorgarh.com/ipo/a-ipo/1/">A Ltd IPO</a>', 'Closing Date': 'Oct 01, 2026', 'Listing Date': 'Oct 07, 2026' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].verifierUrl).toBe('https://www.chittorgarh.com/ipo/a-ipo/1/');
    expect(rows[0].companyName).toBe('A Ltd IPO');
  });

  it('the tripwire refuses a LISTED write for a slug in the unsafe set and allows others', () => {
    expect(() => assertSafeToList('bad-ltd', new Set(['bad-ltd']))).toThrow('UNSAFE_LINK_WRITE');
    expect(() => assertSafeToList('ok-ltd', new Set(['bad-ltd']))).not.toThrow();
  });
});
