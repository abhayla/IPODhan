import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchRightsIssuesFromChittorgarh } from '../../../src/scrapers/chittorgarh-rights-debt-adapter.js';

// Same clock-made placeholder as the main list (Transline Technologies, 16 Dec 2026): blank display, non-midnight ISO.
const row = (open: string, iso: string) => ({
  Company: '<a href="https://www.chittorgarh.com/ipo/x-rights/1/">X Rights Issue</a>',
  'Opening Date': open, 'Issue Price (Rs.)': '100.00', 'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '10.00', 'Closing Date': '', '~Issue_Open_Date': iso, '~IssueCloseDate': '',
});

describe('rights/debt adapter never stores a placeholder open date', () => {
  afterEach(() => vi.unstubAllGlobals());
  const run = async (r: object) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ reportTableData: [r] }) })));
    return fetchRightsIssuesFromChittorgarh(new Date('2026-12-16T00:00:00Z'));
  };
  it('skips a row whose only open date is the placeholder', async () => {
    const out = await run(row('', '2027-03-26T12:42:50.000Z'));
    expect(out.every((o) => o.openDate !== '2027-03-26')).toBe(true);
  });
  it('keeps a stated date', async () => {
    const out = await run(row('22-Dec-2026', '2026-12-22T00:00:00.000Z'));
    expect(out.some((o) => o.openDate === '2026-12-22')).toBe(true);
  });
});
