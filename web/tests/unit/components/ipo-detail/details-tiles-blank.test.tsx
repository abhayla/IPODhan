import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { IpoDetailsTiles } from '@/components/ipo-detail/IpoDetailsTiles';
import { blankLabels } from '@/lib/ipo-detail/blank-label';

const EMPTY = { priceMin: null, priceMax: null, issueType: null, lotSize: null, minRetailLots: 1, issueSize: null, marketCap: null };

describe('IPO detail tiles with no value', () => {
  it('reads Not confirmed yet with no proven reason', () => {
    render(<IpoDetailsTiles {...EMPTY} blank={blankLabels()} />);
    expect(screen.getAllByText('Not confirmed yet')).toHaveLength(5);
  });

  it('tells an unannounced band from an unconfirmed issue size', () => {
    render(<IpoDetailsTiles {...EMPTY} blank={blankLabels({ 'ipos.priceRangeMax': 'NOT_ANNOUNCED_YET' })} />);
    expect(screen.getAllByText('Not announced yet')).toHaveLength(1);
    expect(screen.getAllByText('Not confirmed yet')).toHaveLength(4);
  });
});
