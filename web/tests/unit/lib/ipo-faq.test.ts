import { describe, it, expect } from 'vitest';
import { buildIpoFaq, generateFaqPageSchema, type IpoFaqInput } from '@/lib/seo/ipo-faq';

const full: IpoFaqInput = {
  companyName: 'Acme Ltd',
  status: 'UPCOMING',
  openDate: '2026-12-18',
  closeDate: '2026-12-22',
  allotmentDate: '2026-12-23',
  listingDate: '2026-12-26',
  priceRangeMin: 90,
  priceRangeMax: 95,
  lotSize: 150,
  registrarName: 'Link Intime',
  upiCutoffTime: '5:00 PM on last day',
};

describe('buildIpoFaq', () => {
  it('answers from stored fields', () => {
    const q = buildIpoFaq(full).map((i) => i.question).join('|');
    expect(q).toContain('open and close dates');
    expect(q).toContain('allotment date');
    expect(q).toContain('listing date');
    const lot = buildIpoFaq(full).find((i) => i.question.includes('lot size'))!;
    expect(lot.answer).toContain('150 shares');
    expect(lot.answer).toContain('₹14,250');
  });

  it('leaves out a question whose field is blank, never guesses', () => {
    const items = buildIpoFaq({ ...full, allotmentDate: null, listingDate: null, lotSize: null, upiCutoffTime: null });
    const q = items.map((i) => i.question).join('|');
    expect(q).not.toContain('allotment date');
    expect(q).not.toContain('listing date');
    expect(q).not.toContain('lot size');
    expect(q).not.toContain('UPI');
  });

  it('is empty when no field is stored, so no thin generic-only block', () => {
    const blank = { ...full, openDate: null, closeDate: null, allotmentDate: null, listingDate: null, priceRangeMin: null, priceRangeMax: null, lotSize: null, upiCutoffTime: null };
    expect(buildIpoFaq(blank)).toEqual([]);
  });

  it('needs both dates for the window question', () => {
    const items = buildIpoFaq({ ...full, closeDate: null });
    expect(items.some((i) => i.question.includes('open and close'))).toBe(false);
  });

  it('is empty for withdrawn and delisted IPOs', () => {
    expect(buildIpoFaq({ ...full, status: 'WITHDRAWN' })).toEqual([]);
    expect(buildIpoFaq({ ...full, status: 'DELISTED' })).toEqual([]);
    expect(buildIpoFaq({ ...full, status: 'withdrawn' })).toEqual([]);
  });

  it('is empty for a postponed IPO whose stored dates are stale', () => {
    expect(buildIpoFaq({ ...full, status: 'POSTPONED' })).toEqual([]);
  });

  it('uses past tense and no tentative wording for dates already passed', () => {
    const past = buildIpoFaq({ ...full, status: 'LISTED' }, new Date('2027-01-10T00:00:00Z'));
    const text = past.map((i) => i.answer).join(' ');
    expect(text).toContain('ran from 18 Dec 2026 to 22 Dec 2026');
    expect(text).toContain('was dated 23 Dec 2026');
    expect(text).toContain('listing date was 26 Dec 2026');
    expect(text).not.toMatch(/tentative|expected|scheduled|can change/);
  });

  it('treats a date equal to today (IST) as still ahead', () => {
    const a = buildIpoFaq(full, new Date('2026-12-25T20:00:00Z')); // 26 Dec 01:30 IST
    expect(a.find((i) => i.question.includes('listing date'))!.answer).toContain('expected');
  });

  it('words allotment and listing dates as tentative', () => {
    const a = buildIpoFaq(full, new Date('2026-12-16T00:00:00Z'));
    expect(a.find((i) => i.question.includes('allotment date'))!.answer).toContain('tentative');
    expect(a.find((i) => i.question.includes('listing date'))!.answer).toContain('tentative');
  });

  it('never uses advice or GMP wording', () => {
    const text = JSON.stringify(buildIpoFaq(full)).toLowerCase();
    for (const w of ['gmp', 'grey market', 'should apply', 'avoid', 'recommend', 'guaranteed']) {
      expect(text).not.toContain(w);
    }
  });

  it('emits FAQPage JSON-LD mirroring the visible items', () => {
    const items = buildIpoFaq(full);
    const schema = generateFaqPageSchema(items);
    expect(schema['@type']).toBe('FAQPage');
    expect(schema.mainEntity).toHaveLength(items.length);
  });

  it('adds the minimum retail application when it is more than one lot (SME)', () => {
    const lot = buildIpoFaq({ ...full, retailMinLots: 2 }).find((i) => i.question.includes('lot size'))!;
    expect(lot.answer).toContain('minimum retail application is 2 lots');
  });

  it('adds nothing for one lot or an unknown count', () => {
    for (const retailMinLots of [1, null]) {
      const lot = buildIpoFaq({ ...full, retailMinLots }).find((i) => i.question.includes('lot size'))!;
      expect(lot.answer).not.toContain('minimum retail application');
    }
  });
});
