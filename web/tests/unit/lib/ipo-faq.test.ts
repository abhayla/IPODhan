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

  it('words allotment and listing dates as tentative', () => {
    const a = buildIpoFaq(full);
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
});
