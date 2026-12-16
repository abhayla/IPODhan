import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AllotmentChanceCard } from '@/components/ipo-detail/AllotmentChanceCard';

const base = {
  status: 'CLOSED',
  segment: 'MAINBOARD',
  closeDate: '2026-12-10',
  retailSubscription: '5.00',
  snapshotAt: new Date('2026-12-10T12:00:00Z'),
  allotmentDate: '2026-12-14',
  listingDate: '2026-12-17',
};
const at = (iso: string) => new Date(iso);
const html = (props: Record<string, unknown>) => renderToStaticMarkup(<AllotmentChanceCard {...base} {...props} />);

describe('AllotmentChanceCard after allotment', () => {
  it('shows the card up to and on the allotment day (IST)', () => {
    const out = html({ now: at('2026-12-14T18:29:00Z') }); // 23:59 IST on 14 Dec
    expect(out).toContain('allotment-chance');
    expect(out).not.toContain('allotment-done-note');
  });
  it('shows only the done note from the next IST day', () => {
    const out = html({ now: at('2026-12-14T18:30:00Z') }); // 00:00 IST on 15 Dec
    expect(out).toContain('allotment-done-note');
    expect(out).toContain('Allotment done; check status with the registrar.');
    expect(out).not.toContain('allotment-chance"');
  });
  it('uses the listing date when the allotment date is blank', () => {
    expect(html({ allotmentDate: null, now: at('2026-12-17T10:00:00Z') })).toContain('allotment-chance');
    expect(html({ allotmentDate: null, now: at('2026-12-17T19:00:00Z') })).toContain('allotment-done-note');
  });
  it('keeps the old behaviour with both dates blank, and for SME shows nothing', () => {
    expect(html({ allotmentDate: null, listingDate: null, now: at('2030-01-01T00:00:00Z') })).toContain('allotment-chance');
    expect(html({ segment: 'SME', now: at('2030-01-01T00:00:00Z') })).toBe('');
  });
  it('does not trust an allotment date before the close date', () => {
    const out = html({ allotmentDate: '2026-12-01', listingDate: null, now: at('2026-12-12T10:00:00Z') });
    expect(out).toContain('allotment-chance');
    expect(out).not.toContain('allotment-done-note');
  });
});
