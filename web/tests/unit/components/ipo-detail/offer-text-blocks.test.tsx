/** Document reading PR 3b page blocks, fed the real Appl Containers RHP read. */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CompanyStrengths } from '@/components/ipo-detail/CompanyStrengths';
import { SellingShareholders } from '@/components/ipo-detail/SellingShareholders';

const { fields } = JSON.parse(
  readFileSync(join(__dirname, '../../../../../scraper/tests/fixtures/extractor/appl-containers-ltd-rhp-offer-text.json'), 'utf-8')
);

describe('CompanyStrengths', () => {
  it('lists the strengths and says they are the company\'s own words', () => {
    const texts = fields.competitive_strengths.value.map((s: { text: string }) => s.text);
    render(<CompanyStrengths strengths={texts} />);
    expect(screen.getByText('As stated by the company in the offer document.')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(texts.length);
  });

  it('renders nothing without strengths', () => {
    expect(render(<CompanyStrengths strengths={[]} />).container.innerHTML).toBe('');
  });
});

describe('SellingShareholders', () => {
  it('shows every seller with type and Indian-grouped share count', () => {
    render(<SellingShareholders sellers={fields.selling_shareholders.value} />);
    expect(screen.getByText('Hasmukhbhai Meghjibhai Viradiya')).toBeTruthy();
    expect(screen.getByText('5,22,500 shares')).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(fields.selling_shareholders.value.length + 1);
  });

  it('shows the amount in crore when the cover prints no share count', () => {
    render(<SellingShareholders sellers={[{ name: 'A Holder', holderType: 'INVESTOR', sharesOffered: null, amountInr: '350000000.00' }]} />);
    expect(screen.getByText('₹35.00 Cr')).toBeTruthy();
  });

  it('renders nothing without sellers', () => {
    expect(render(<SellingShareholders sellers={[]} />).container.innerHTML).toBe('');
  });
});
