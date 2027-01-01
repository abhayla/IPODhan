// 11.3: what the admin is told after another company's document is dealt with.
import { describe, it, expect } from 'vitest';
import { foreignDocumentNotice } from '../../../src/scheduler/jobs/foreign-document-job.js';

const none = { deactivated: true, cleared: [], held: [], notClearable: [], unproven: [], receiptsDeleted: 0 };

describe('foreignDocumentNotice', () => {
  it('is sent when the only thing to say is that rows are left, since the document is not looked at again', () => {
    expect(foreignDocumentNotice({ ...none, unproven: ['ipo_reservation: 3 row(s) stay, nothing says which document wrote them'] }))
      .toContain('Check by hand: ipo_reservation: 3 row(s) stay');
  });
  it('is not sent when nothing was removed and nothing is left to check', () => {
    expect(foreignDocumentNotice(none)).toBeNull();
    expect(foreignDocumentNotice({ ...none, deactivated: false, cleared: ['ipos.issueSize'] })).toBeNull();
  });
  it('asks for a check only of rows that are still there', () => {
    const body = foreignDocumentNotice({
      ...none,
      cleared: ['promoters[a]', 'ipo_valuation[PROSPECTUS]'],
      notClearable: ['promoters.rows', 'ipo_valuation.PROSPECTUS', 'peer_companies.rows', 'ipos.issueSize'],
      unproven: ['peer_companies: 1 row(s) changed since the document wrote them'],
    })!;
    expect(body).toContain('Check by hand: peer_companies.rows, ipos.issueSize, peer_companies: 1 row(s)');
    expect(body).not.toContain('promoters.rows');
    expect(body).not.toContain('ipo_valuation.PROSPECTUS');
  });
});
