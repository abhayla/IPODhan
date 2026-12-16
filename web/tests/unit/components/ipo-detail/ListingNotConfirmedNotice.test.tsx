import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ListingNotConfirmedNotice, showListingNotConfirmed } from '@/components/ipo-detail/ListingNotConfirmedNotice';

const nl = (source: string, at: string) => ({ source, value: null, outcome: 'NOT_LISTED', at });
const fresh = [nl('NSE', '2026-12-15T10:00:00.000Z'), nl('BSE', '2026-12-15T10:00:00.000Z')];

describe('ListingNotConfirmedNotice (OD-234 part 3)', () => {
  it('shows for LISTED with fresh NSE and BSE NOT_LISTED witnesses', () => {
    expect(showListingNotConfirmed('LISTED', fresh, '2026-12-16')).toBe(true);
    expect(renderToStaticMarkup(<ListingNotConfirmedNotice status="LISTED" witnesses={fresh} today="2026-12-16" />)).toContain('Listing not confirmed.');
  });
  it('stays hidden for one exchange only, stale answers, other statuses and no witnesses', () => {
    expect(showListingNotConfirmed('LISTED', [fresh[0]], '2026-12-16')).toBe(false);
    expect(showListingNotConfirmed('LISTED', fresh, '2026-12-30')).toBe(false);
    expect(showListingNotConfirmed('CLOSED', fresh, '2026-12-16')).toBe(false);
    expect(showListingNotConfirmed('LISTED', null, '2026-12-16')).toBe(false);
    expect(renderToStaticMarkup(<ListingNotConfirmedNotice status="OPEN" witnesses={fresh} today="2026-12-16" />)).toBe('');
  });
});
