import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DocumentsCard } from '@/components/ipo-detail/DocumentsCard';

const doc = {
  id: 'd1', ipoId: 'i1', type: 'RHP', title: 'RHP', url: 'https://nsearchives.nseindia.com/content/ipo/RHP_X.zip',
  fileSize: null, uploadedAt: new Date('2027-01-01'), createdAt: new Date('2027-01-01'), updatedAt: new Date('2027-01-01'),
};

describe('DocumentsCard', () => {
  it('says the official link is awaited when no document is shown', () => {
    render(<DocumentsCard documents={[]} />);
    expect(screen.getByText('Documents')).toBeInTheDocument();
    expect(screen.getByText('Official offer document link awaited.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
  it('lists a shown document and says nothing is awaited', () => {
    render(<DocumentsCard documents={[doc as never]} />);
    expect(screen.getByText('Red Herring Prospectus')).toBeInTheDocument();
    expect(screen.queryByText(/awaited/)).not.toBeInTheDocument();
  });
});
