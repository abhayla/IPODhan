/**
 * OD-280: a card with no current score says so, and a card never carries a verdict word.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { IPOCard } from '@/components/ipo/IPOCard';
import { mockIPO } from '@/lib/db/types';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/dashboard' }));

const ipo = mockIPO({ companyName: 'Sagar Defence Engineering', slug: 'sagar-defence-engineering', status: 'OPEN', rating: null });

describe('IPOCard score', () => {
  it('says "Not available yet" when there is no current score', () => {
    render(<IPOCard ipo={{ ...ipo, ipoScore: null }} />);
    expect(screen.getByText('Score: Not available yet')).toBeInTheDocument();
  });

  it('shows the number and no verdict word', () => {
    render(
      <IPOCard
        ipo={{ ...ipo, ipoScore: { totalScore: 47, confidence: 'HIGH' } as never }}
      />,
    );
    expect(screen.getByText('4.7/10')).toBeInTheDocument();
    expect(screen.queryByText(/^(Apply|Consider|Skip)$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Not available yet/)).not.toBeInTheDocument();
  });
});
