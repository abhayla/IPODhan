/**
 * Row E-corrigendum-new-ipo-blank-counts: a correction notice on file holds only the figures it names.
 */
import { describe, it, expect, vi } from 'vitest';
import { familiesNamedBy, heldByCorrigendum } from '../../../src/services/unchecked-corrigendum';

const filler =
  'This is a corrigendum to the Red Herring Prospectus dated December 1, 2026 and the Pre Issue Advertisement dated December 4, 2026. ' +
  'Investors are requested to note the following change which is to be read with the offer document issued by the company. ';
const ALL_BUT_PRE = ['discount', 'holding', 'sellers', 'shareCounts', 'split'];
const sorted = (s: ReadonlySet<string>) => [...s].sort();

describe('familiesNamedBy', () => {
  it('holds nothing for a notice that only changes an e-mail address', () => {
    expect(sorted(familiesNamedBy([`${filler}The e-mail ID of the registrar shall be read as ipo@example.com.`]))).toEqual([]);
  });

  it('holds only the holding for a notice on the promoters percentage', () => {
    expect(sorted(familiesNamedBy([`${filler}Post issue: Pro moters 73.71% shall be read as 73.65%.`]))).toContain('holding');
    expect(sorted(familiesNamedBy([`${filler}The Pro moter holding 73.71% shall be read as 73.65%.`]))).toEqual(['holding']);
  });

  it('holds the share counts when the notice names a market maker portion', () => {
    const held = familiesNamedBy([`${filler}Market Maker portion 1,20,000 Equity Shares shall be read as 1,26,400 Equity Shares.`]);
    expect(held.has('shareCounts')).toBe(true);
    expect(held.has('holding')).toBe(false);
    expect(held.has('sellers')).toBe(false);
  });

  it('holds a bare share count with no row label', () => {
    expect(familiesNamedBy([`${filler}The figure 24,99,200 Equity Shares shall be read as 25,07,200.`]).has('shareCounts')).toBe(true);
  });

  it.each([
    ['no page was stored', []],
    ['a page came out empty', [`${filler}x`, '  ']],
    ['the text is too short to be a notice', ['corrigendum']],
    ['the text never says it is a correction', ['lorem ipsum '.repeat(40)]],
  ])('a notice that cannot be read (%s) holds every family it might change', (_why, pages) => {
    expect(sorted(familiesNamedBy(pages))).toEqual(ALL_BUT_PRE);
  });
});

describe('heldByCorrigendum', () => {
  const db = (rows: unknown[]) => ({ execute: vi.fn(async () => ({ rows })) });
  const doc = (over: Record<string, unknown>) => ({ id: 'd1', type: 'CORRIGENDUM', url: 'https://x/c.pdf', title: null, page_text: null, ...over });

  it('holds nothing without a notice', async () => {
    expect([...(await heldByCorrigendum(db([doc({ type: 'RHP', url: 'https://x/rhp.pdf' })]), 'i'))]).toEqual([]);
  });

  it('joins the families of every notice, and an unread one holds all', async () => {
    const readable = doc({ page_text: `${filler}The e-mail ID shall be read as ipo@example.com.` });
    expect([...(await heldByCorrigendum(db([readable]), 'i'))]).toEqual([]);
    expect(sorted(await heldByCorrigendum(db([readable, doc({ id: 'd2' })]), 'i'))).toEqual(ALL_BUT_PRE);
  });

  it('does not take the offer document pages of a mistyped zip as the notice', async () => {
    const mistyped = doc({ type: 'RHP', url: 'https://x/Corrigendum.zip', page_text: `${filler}nothing else` });
    expect(sorted(await heldByCorrigendum(db([mistyped]), 'i'))).toEqual(ALL_BUT_PRE);
  });
});
