import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LeadManagerSection } from '@/components/ipo-detail/LeadManagerSection';

const member = (role: string, name: string) => ({ role, name, sebiRegNo: null }) as never;

describe('LeadManagerSection: syndicate member entries already stored with advert text', () => {
  it('shows the firm names only, each once', () => {
    const { container } = render(
      <LeadManagerSection
        leadManagers={null}
        intermediaries={[
          member('SUB_SYNDICATE', 'Anand Rathi Share & Stock Brokers Limited HDFC Securities Limited. Date: December 21'),
          member('SUB_SYNDICATE', '2026 Company Secretary and Compliance Officer'),
          member('SUB_SYNDICATE', 'HDFC Securities Limited'),
        ]}
      />
    );
    expect(screen.getByText('Anand Rathi Share & Stock Brokers Limited')).toBeInTheDocument();
    expect(screen.getAllByText('HDFC Securities Limited')).toHaveLength(1);
    expect(container.textContent).not.toContain('Compliance Officer');
    expect(container.textContent).not.toContain('December');
  });

  it('drops the whole group when no entry is a firm name', () => {
    render(
      <LeadManagerSection
        leadManagers={['Choice Capital Advisors Private Limited']}
        intermediaries={[member('SYNDICATE', 'On behalt of the Board of Directors')]}
      />
    );
    expect(screen.queryByText('Syndicate members')).not.toBeInTheDocument();
  });
});
