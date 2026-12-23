import { describe, it, expect } from 'vitest';
import { evaluateWrite } from '@ipodhan/shared/write-path';
import { filingEvidence } from '../../../src/services/filing-field-evidence.js';

// Document reading PR 1d: a value calculated from document figures has no line that prints it, so it is
// judged on the quotes of its inputs and on the calculation, not refused for lacking a quote of its own.
const doc = (fields: Record<string, number>, pages: Array<[number, string]>) => ({
  unit: 'millions',
  fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { value: v, page: 0, check: { passed: true } }])),
  page_texts: pages,
});
const judge = (extraction: ReturnType<typeof doc>, fields: Record<string, unknown>) =>
  evaluateWrite({ door: 'd', source: 'DRHP', fields, evidence: filingEvidence(extraction, fields) });

const COVER = 'Fresh Issue of up to ₹ 2,500.00 million and an Offer for Sale of up to ₹ 2,097.16 million';

describe('derived issue size', () => {
  it('passes on the quoted fresh and offer for sale legs that add up to it', () => {
    const verdict = judge(doc({ fresh_issue_amount: 2500, ofs_amount_at_cap: 2097.16 }, [[0, COVER]]), { issueSize: 4_597_160_000 });
    expect(verdict.issues).toEqual([]);
  });

  it('passes on the total the document prints', () => {
    const verdict = judge(doc({ total_offer_amount_at_cap: 4597.16 }, [[0, 'Total Offer size ₹ 4,597.16 million']]), {
      issueSize: 4_597_160_000,
    });
    expect(verdict.issues).toEqual([]);
  });

  it('passes a pure fresh issue, where the nil offer for sale has no figure to quote', () => {
    const verdict = judge(doc({ fresh_issue_amount: 2500, ofs_amount_at_cap: 0 }, [[0, 'Fresh Issue of up to ₹ 2,500.00 million']]), {
      issueSize: 2_500_000_000,
    });
    expect(verdict.issues).toEqual([]);
  });

  it('is refused when it is not what its inputs add up to', () => {
    const verdict = judge(doc({ fresh_issue_amount: 2500, ofs_amount_at_cap: 2097.16 }, [[0, COVER]]), { issueSize: 2_500_000_000 });
    expect(verdict.issues.map((i) => i.field)).toEqual(['issueSize']);
  });

  it('is refused when an input is not printed on a page', () => {
    const verdict = judge(doc({ fresh_issue_amount: 2500, ofs_amount_at_cap: 2097.16 }, [[0, 'Fresh Issue of up to ₹ 2,500.00 million']]), {
      issueSize: 4_597_160_000,
    });
    expect(verdict.issues.map((i) => i.field)).toEqual(['issueSize']);
  });
});

describe('derived exchanges and board', () => {
  const page = 'The Equity Shares are proposed to be listed on the SME Platform of BSE Limited (BSE SME). ';

  it('passes on the listing sentence that names them', () => {
    expect(judge(doc({}, [[0, page]]), { listingExchange: 'BSE', segment: 'SME' }).issues).toEqual([]);
  });

  it('is refused when the sentence does not name that exchange or board', () => {
    const verdict = judge(doc({}, [[0, page]]), { listingExchange: 'BOTH', segment: 'MAINBOARD' });
    expect(verdict.issues.map((i) => i.field).sort()).toEqual(['listingExchange', 'segment']);
  });

  it('refuses one exchange when the sentence names both', () => {
    const both = 'The Equity Shares are proposed to be listed on BSE Limited and National Stock Exchange of India Limited. ';
    expect(judge(doc({}, [[0, both]]), { listingExchange: 'BSE' }).issues.map((i) => i.field)).toEqual(['listingExchange']);
    expect(judge(doc({}, [[0, both]]), { listingExchange: 'BOTH' }).issues).toEqual([]);
  });

  it('gives a value that is not derived no way around its own quote', () => {
    const verdict = evaluateWrite({
      door: 'd',
      source: 'DRHP',
      fields: { lotSize: 84 },
      evidence: { lotSize: { derivedFrom: [{ value: 'x', quote: 'x', page: 1 }] } },
    });
    expect(verdict.issues.map((i) => i.code)).toEqual(['STATED_QUOTE_MISSING']);
  });
});
