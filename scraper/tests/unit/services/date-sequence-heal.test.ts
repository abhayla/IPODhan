import { describe, it, expect } from 'vitest';
import { decideDateSequenceHeal, type DateHealInput } from '../../../src/services/date-sequence-heal';

// Shapes of the three prod rows read 16 Dec 2026 (audit run 49799212734, provenance run 49857687176); open and listing dates are representative.
const ravita: DateHealInput = { dates: { openDate: '2026-10-12', closeDate: '2026-10-16', allotmentDate: '2026-10-16', listingDate: '2026-10-21' }, allotmentSource: 'MONEYCONTROL', held: false, adminEdited: false };
const greenAsia: DateHealInput = { dates: { openDate: '2026-09-25', closeDate: '2026-10-01', allotmentDate: '2026-09-29', listingDate: '2026-10-07' }, allotmentSource: 'MONEYCONTROL', held: false, adminEdited: false };
const acme: DateHealInput = { dates: { openDate: '2026-10-01', closeDate: '2026-10-06', allotmentDate: '2026-10-06', listingDate: '2026-10-09' }, allotmentSource: 'MONEYCONTROL', held: false, adminEdited: false };

describe('A12 stored date-sequence heal decision (OD-238)', () => {
  it('blanks an allotment date equal to or before the close date, written by a retired source', () => {
    for (const row of [ravita, greenAsia, acme]) {
      expect(decideDateSequenceHeal(row)).toEqual({ verdict: 'NULL_ALLOTMENT', changed: ['allotmentDate'] });
    }
  });
  it('leaves a coherent row alone, and a row with no allotment date', () => {
    expect(decideDateSequenceHeal({ ...ravita, dates: { ...ravita.dates, allotmentDate: '2026-10-19' } }).verdict).toBe('COHERENT');
    expect(decideDateSequenceHeal({ ...ravita, dates: { ...ravita.dates, allotmentDate: null } }).verdict).toBe('COHERENT');
  });
  it('blanks an allotment date at or after the listing date', () => {
    expect(decideDateSequenceHeal({ ...ravita, dates: { ...ravita.dates, allotmentDate: '2026-10-21' } }).verdict).toBe('NULL_ALLOTMENT');
  });
  it('writes only for a retired, untracked or Chittorgarh writer', () => {
    for (const src of [null, 'MONEYCONTROL', 'CHITTORGARH']) expect(decideDateSequenceHeal({ ...ravita, allotmentSource: src }).verdict).toBe('NULL_ALLOTMENT');
    for (const src of ['NSE', 'BSE', 'DRHP', 'RHP']) expect(decideDateSequenceHeal({ ...ravita, allotmentSource: src }).verdict).toBe('REVIEW_ALLOTMENT_SOURCE');
  });
  it('keeps an admin value and a held value, even when broken', () => {
    expect(decideDateSequenceHeal({ ...ravita, allotmentSource: 'ADMIN' }).verdict).toBe('KEEP_ADMIN');
    expect(decideDateSequenceHeal({ ...ravita, adminEdited: true }).verdict).toBe('KEEP_ADMIN');
    expect(decideDateSequenceHeal({ ...ravita, held: true }).verdict).toBe('KEEP_HELD');
  });
  it('names, and never auto-writes, a break the sanitizer would fix on another field', () => {
    const openAfterClose = decideDateSequenceHeal({ ...ravita, dates: { ...ravita.dates, openDate: '2026-10-20' } });
    expect(openAfterClose.verdict).toBe('REVIEW_OTHER_FIELD');
    expect(openAfterClose.changed).toContain('openDate');
    // no listing: the sanitizer would null the close date, which this pass never does
    const noListing = decideDateSequenceHeal({ ...ravita, dates: { ...ravita.dates, listingDate: null } });
    expect(noListing.verdict).toBe('REVIEW_OTHER_FIELD');
    expect(noListing.changed).toEqual(['closeDate']);
  });
  it('accepts timestamp-shaped values', () => {
    expect(decideDateSequenceHeal({ ...acme, dates: { ...acme.dates, closeDate: '2026-10-06T00:00:00.000Z' } }).verdict).toBe('NULL_ALLOTMENT');
  });
});
