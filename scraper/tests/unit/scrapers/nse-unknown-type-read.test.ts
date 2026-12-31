/** A list read where no row has a type we know is a failed reading; only known other offerings are a quiet day. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readNSEPageTables } from '../../../src/scrapers/nse-page-rows.js';
import { fetchCurrentIssueList } from '../../../src/scrapers/nse-api-client.js';

const HEADERS = ['Company Name', 'Security Type', 'Issue Price', 'Issue Start Date', 'Issue End Date', 'Status'];
const row = (type: string) => ['Zeta Limited', type, 'Rs.500', '30-Dec-2026', '05-Jan-2027', 'Active'];
const page = (...types: string[]) =>
  readNSEPageTables([{ headers: HEADERS, rows: types.map(row) }], new Date('2026-12-31T13:00:00+05:30'));
const service = (...types: string[]) => {
  const rows = types.map((series) => ({ companyName: 'Zeta Limited', series, issueStartDate: '30-Dec-2026', issueEndDate: '05-Jan-2027', status: 'Active' }));
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } }));
  return fetchCurrentIssueList();
};

afterEach(() => vi.unstubAllGlobals());

describe('NSE rows of a type we cannot read', () => {
  it.each([[''], ['Warrants'], ['Warrants', 'Buyback']])('page with only %j: read failure', (...types) => {
    expect(page(...types).brokenRows.length).toBeGreaterThan(0);
  });
  it('page with no type column: read failure', () => {
    const reading = readNSEPageTables(
      [{ headers: ['Company Name', 'Issue Start Date', 'Issue End Date'], rows: [['Zeta Limited', '30-Dec-2026', '05-Jan-2027']] }],
      new Date('2026-12-31T13:00:00+05:30')
    );
    expect(reading.brokenRows.length).toBeGreaterThan(0);
  });
  it.each([['Buyback'], ['Tender Offer', 'OFS']])('page with only %j: quiet', (...types) => {
    expect(page(...types).brokenRows).toEqual([]);
  });
  it('page with an unknown row beside a read one: quiet', () => {
    expect(page('Warrants', 'EQ').brokenRows).toEqual([]);
  });
  it.each([[''], ['Warrants'], ['Warrants', 'Buyback']])('data service with only %j: throws', async (...types) => {
    await expect(service(...types)).rejects.toThrow('none of which could be read');
  });
  it('data service with only known other offerings: empty', async () => {
    await expect(service('Buyback', 'OFS')).resolves.toEqual([]);
  });
});
