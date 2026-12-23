import { describe, it, expect } from 'vitest';
import { filingEvidence } from '../../../src/services/filing-field-evidence.js';
import { evaluateWrite } from '@ipodhan/shared/write-path';

const extraction = {
  fields: {
    lot_size: { value: 50, page: 2, check: { passed: true } },
    face_value: { value: 10, page: 7 },
  },
  page_texts: [
    [2, 'Cover\nBid lot: 50 Equity Shares and in multiples of 50\nOther'],
    [7, 'Unrelated text'],
  ] as Array<[number, string | null]>,
};

describe('filingEvidence', () => {
  it('quotes the line that prints the value and gives the printed page (zero-based index + 1)', () => {
    const ev = filingEvidence(extraction, { lotSize: 50 });
    expect(ev.lotSize?.page).toBe(3);
    expect(ev.lotSize?.quote).toContain('50 Equity Shares');
  });

  it('gives no evidence when no line prints the value, so the gate still counts it', () => {
    expect(filingEvidence(extraction, { faceValue: 10 }).faceValue).toBeUndefined();
  });

  it('turns a STATED_QUOTE_MISSING write into a clean one for the DRHP door', () => {
    const fields = { lotSize: 50 };
    expect(evaluateWrite({ door: 'd', source: 'DRHP', fields }).wouldRefuse).toBe(true);
    const evidence = filingEvidence(extraction, fields);
    expect(evaluateWrite({ door: 'd', source: 'DRHP', fields, evidence }).wouldRefuse).toBe(false);
  });
});

describe('filingEvidence for lists and long text (PR 1b)', () => {
  const managers = ['Motilal Oswal Investment Advisors Limited', 'ICICI Securities Limited'];
  const about = Array.from({ length: 12 }, (_, i) => `We are a maker of rubber part number ${i} for industrial customers in India.`).join('\n');
  const doc = {
    fields: {
      lead_managers: { value: managers, page: 0 },
      business_description: { value: about.replace(/\n/g, ' '), page: 1 },
    },
    page_texts: [
      [0, `BOOK RUNNING LEAD MANAGERS\n${managers[0]}\nTelephone: 022 0000\nEmail: a@b.com\nAddress line\nAddress line two\n${managers[1]}\nTelephone: 022 1111`],
      [1, `OUR BUSINESS\n${about}`],
    ] as Array<[number, string | null]>,
  };

  it('quotes a list by one line per name from the same page', () => {
    const evidence = filingEvidence(doc, { leadManagers: managers });
    expect(evidence.leadManagers?.page).toBe(1);
    expect(evaluateWrite({ door: 'd', source: 'RHP', fields: { leadManagers: managers }, evidence }).wouldRefuse).toBe(false);
  });

  it('gives no list evidence when one name is not printed', () => {
    expect(filingEvidence(doc, { leadManagers: [...managers, 'Nobody Capital Limited'] }).leadManagers).toBeUndefined();
  });

  it('quotes a long text whole when the page prints it', () => {
    const value = doc.fields.business_description.value;
    const evidence = filingEvidence(doc, { companyDescription: value });
    expect(evidence.companyDescription?.page).toBe(2);
    expect(evaluateWrite({ door: 'd', source: 'RHP', fields: { companyDescription: value }, evidence }).wouldRefuse).toBe(false);
  });
});
