import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ListingNotConfirmedNotice } from '@/components/ipo-detail/ListingNotConfirmedNotice';

describe('ListingNotConfirmedNotice (OD-234 part 3)', () => {
  it('renders the neutral notice when shown', () => {
    const html = renderToStaticMarkup(<ListingNotConfirmedNotice show />);
    expect(html).toContain('Listing not confirmed.');
    expect(html).toContain('data-testid="listing-not-confirmed"');
  });
  it('renders nothing otherwise', () => {
    expect(renderToStaticMarkup(<ListingNotConfirmedNotice show={false} />)).toBe('');
  });
});
