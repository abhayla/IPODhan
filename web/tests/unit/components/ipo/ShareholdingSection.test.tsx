/** Part 4b: shareholding before and after the issue (Gujarat Victory Forgings prospectus pp.105, 111). */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ShareholdingSection, showPromoterSection } from '@/components/ipo/ShareholdingSection';

const ROWS = [
  { holderClass: 'Public and others', sharesPre: 39100, pctPre: 0.06, sharesPost: null, pctPost: 25.07 },
  { holderClass: 'Promoter and promoter group', sharesPre: 67408400, pctPre: 99.94, sharesPost: 55408400, pctPost: 74.93 },
];

describe('ShareholdingSection', () => {
  it('shows both holder classes before and after, promoters first', () => {
    render(<ShareholdingSection rows={ROWS} />);
    const rows = screen.getAllByRole('row').slice(1).map((r) => r.textContent);
    expect(rows[0]).toContain('Promoter and promoter group');
    expect(rows[0]).toContain('99.94%');
    expect(rows[0]).toContain('74.93%');
    expect(rows[1]).toContain('25.07%');
  });

  it('renders nothing when a holder class is missing', () => {
    const { container } = render(<ShareholdingSection rows={ROWS.slice(1)} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('showPromoterSection', () => {
  const complete = [
    { holderClass: 'Promoter and promoter group', pctPre: '99.94', pctPost: '74.93' },
    { holderClass: 'Public and others', pctPre: '0.06', pctPost: '25.07' },
  ] as never;
  it('is hidden when only the percentages the block replaces would be on it', () => {
    expect(showPromoterSection({ hasPromoterHolding: true, promoterRows: 0, acquisitionRanges: 0, shareholding: complete })).toBe(false);
  });
  it('stays for promoter names, and for percentages when the block is off', () => {
    expect(showPromoterSection({ hasPromoterHolding: true, promoterRows: 2, acquisitionRanges: 0, shareholding: complete })).toBe(true);
    expect(showPromoterSection({ hasPromoterHolding: true, promoterRows: 0, acquisitionRanges: 0, shareholding: [] })).toBe(true);
  });
});
