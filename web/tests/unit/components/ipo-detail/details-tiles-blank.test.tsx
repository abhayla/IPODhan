import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { IpoDetailsTiles } from '@/components/ipo-detail/IpoDetailsTiles';
import { blankLabels } from '@/lib/ipo-detail/blank-label';

const EMPTY = { priceMin: null, priceMax: null, issueType: null, lotSize: null, minRetailLots: 1, issueSize: null, marketCap: null };

describe('IPO detail tiles with no value', () => {
  it('reads Not available yet on a listed IPO', () => {
    render(<IpoDetailsTiles {...EMPTY} blank={blankLabels('LISTED', new Set())} />);
    expect(screen.getAllByText('Not available yet')).toHaveLength(5);
    expect(screen.queryByText('To be declared')).toBeNull();
  });

  it('tells a refused price from a lot not yet declared', () => {
    render(<IpoDetailsTiles {...EMPTY} blank={blankLabels('UPCOMING', new Set(['ipos.priceRangeMin']))} />);
    // price band, minimum investment and market cap follow the refused price
    expect(screen.getAllByText('Not available yet')).toHaveLength(3);
    expect(screen.getAllByText('To be declared')).toHaveLength(2);
  });
});
