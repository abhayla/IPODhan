/**
 * E-lead-manager-stale-rows. Values are the real prod rows of 23 Dec 2026 (provenance readings runs
 * 51365681952 and 51366042791) and the A J Packaging RHP cover.
 */
import { describe, expect, it } from 'vitest';
import { decideDocumentLeadManagers, type LeadManagerReceipt } from '../../../src/services/document-lead-manager-correction.js';
import { sanitizeLeadManagers } from '../../../src/utils/validators.js';

const rhp = (names: string[], type = 'RHP'): LeadManagerReceipt => ({
  value: JSON.stringify(names),
  document: { documentId: `${type}-1`, docType: type, filingDate: '2026-11-18' },
});

describe('decideDocumentLeadManagers', () => {
  it('replaces a name the exchange feed cut with the offer document name (a-j-packaging-ltd)', () => {
    const r = decideDocumentLeadManagers({
      stored: ['A Financial Service Private Limited'],
      owner: 'NSE',
      receipts: [rhp(['D & A Financial Services Private Limited'])],
    });
    expect(r).toMatchObject({ verdict: 'CORRECT', names: ['D & A Financial Services Private Limited'] });
  });

  it('writes the full name over a website short name and adds the missing co-lead', () => {
    const r = decideDocumentLeadManagers({
      stored: ['BOI Merchant Bankers'],
      owner: 'CHITTORGARH',
      receipts: [rhp(['BOI Merchant Bankers Limited', 'PNB Investment Services Limited'])],
    });
    expect(r.verdict).toBe('CORRECT');
  });

  it.each([
    ['alps-digital-devices-ltd', ['Indcap Advisors Private Limited', 'Hem Securities Limited'], ['HEM SECURITIES LIMITED']],
    ['optimystix', ['LSI Financial Services Private Limited', 'Nexgen Financial Solutions Private Limited'], ['NEXGEN FINANCIAL SOLUTIONS PRIVATE LIMITED']],
  ])('never drops a stored firm the document read does not name (%s)', (_slug, stored, read) => {
    expect(decideDocumentLeadManagers({ stored, owner: 'NSE', receipts: [rhp(read)] }).verdict).toBe('KEEP_DIFFERENT_FIRM');
  });

  it('never writes the tail of a wrapped name (pngs-reva: "Advisors Private Limited")', () => {
    const r = decideDocumentLeadManagers({
      stored: ['Smart Horizon Capital'],
      owner: 'CHITTORGARH',
      receipts: [rhp(['Advisors Private Limited'])],
    });
    expect(r.verdict).toBe('NO_DOCUMENT_ANSWER');
  });

  it('keeps an identical name, an admin value, a document value and an unowned value', () => {
    const receipts = [rhp(['D and A Financial Services Private Limited'])];
    expect(decideDocumentLeadManagers({ stored: ['D & A Financial Services Pvt. Ltd.'], owner: 'NSE', receipts }).verdict).toBe('KEEP_SAME');
    for (const owner of ['ADMIN', 'DRHP', null]) {
      expect(decideDocumentLeadManagers({ stored: ['A Financial Service Private Limited'], owner, receipts }).verdict).toBe('KEEP_OWNER');
    }
  });

  it('reads only a final offer document, and the prospectus over the RHP', () => {
    const stored = ['Emkay Global'];
    expect(decideDocumentLeadManagers({ stored, owner: 'CHITTORGARH', receipts: [rhp(['Emkay Global Financial Services Limited'], 'DRHP')] }).verdict).toBe('NO_DOCUMENT_ANSWER');
    const r = decideDocumentLeadManagers({
      stored,
      owner: 'CHITTORGARH',
      receipts: [rhp(['Emkay Global Services Limited']), rhp(['Emkay Global Financial Services Limited'], 'PROSPECTUS')],
    });
    expect(r).toMatchObject({ verdict: 'CORRECT', names: ['Emkay Global Financial Services Limited'] });
  });
});

describe('sanitizeLeadManagers: a tail of generic words is not a firm', () => {
  it.each(['Advisors Private Limited', 'Advisors Limited', 'PRIVATE LIMITED'])('drops %s', (name) => {
    expect(sanitizeLeadManagers([name])).toBeNull();
  });
  it.each(['SBI Capital Markets Limited', 'Corporate Capital Ventures Private Limited', 'JM Financial Limited', 'BOI Merchant Bankers', 'D & A Financial Services Private Limited'])(
    'keeps %s',
    (name) => expect(sanitizeLeadManagers([name])).toEqual([name])
  );
});
