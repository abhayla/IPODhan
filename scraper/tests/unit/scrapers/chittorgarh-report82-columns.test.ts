import { describe, it, expect, vi, afterEach } from 'vitest';
import { REQUIRED_REPORT82_COLUMNS, findMissingReport82Columns } from '../../../src/scrapers/chittorgarh-report82-columns.js';
import { fetchChittorgarhAPI } from '../../../src/scrapers/chittorgarh-scraper.js';

const fullRow = () => Object.fromEntries(REQUIRED_REPORT82_COLUMNS.map(c => [c, 'x']));

describe('report 82 column guard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports nothing for a full row and for an empty payload', () => {
    expect(findMissingReport82Columns([fullRow()])).toEqual([]);
    expect(findMissingReport82Columns([])).toEqual([]);
  });

  it('names a renamed column', () => {
    const row: Record<string, unknown> = fullRow();
    row['Offer for sale (Rs. cr.)'] = row['Offer for sale (Rs.cr.)'];
    delete row['Offer for sale (Rs.cr.)'];
    expect(findMissingReport82Columns([row, { ...row }])).toEqual(['Offer for sale (Rs.cr.)']);
  });

  it('accepts a column present on only some rows', () => {
    const partial = fullRow();
    delete partial['Listing at'];
    expect(findMissingReport82Columns([partial, fullRow()])).toEqual([]);
  });

  it('fetchChittorgarhAPI throws instead of returning rows with renamed columns', async () => {
    const row: Record<string, unknown> = fullRow();
    delete row['Fresh Capital (Rs.cr.)'];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ msg: 1, sSearchWhere: '', reportTableData: [row] }) })));
    await expect(fetchChittorgarhAPI(1, 10, 'all', 2026)).rejects.toThrow(/Fresh Capital/);
  });

  it('fetchChittorgarhAPI still returns a full payload', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ msg: 1, sSearchWhere: '', reportTableData: [fullRow()] }) })));
    const d = await fetchChittorgarhAPI(1, 10, 'all', 2026);
    expect(d.reportTableData).toHaveLength(1);
  });
});
