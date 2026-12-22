import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LeadManagerSection } from '@/components/ipo-detail/LeadManagerSection';
import { CompanyContactSection } from '@/components/ipo-detail/CompanyContactSection';
import { sebiRegistrarContact, SEBI_RTA_LIST_URL } from '@/lib/registrars/sebi-registrar-contacts';

const blank = {
  companyAddress: null, companyPhone: null, companyEmail: null, companyCity: null, companyState: null,
  companyPincode: null, complianceOfficer: null, complianceOfficerPhone: null, complianceOfficerEmail: null,
};

describe('registrar contacts on the IPO page', () => {
  it('shows phone, email and the SEBI source even when no lead manager is stored', () => {
    render(<LeadManagerSection leadManagers={null} registrarContact={sebiRegistrarContact('MUFG Intime India Private Limited')} />);
    expect(screen.getByRole('link', { name: '+91 22 4918 6000' })).toHaveAttribute('href', 'tel:+912249186000');
    expect(screen.getByRole('link', { name: /@in\.mpms\.mufg\.com/ })).toHaveAttribute('href', expect.stringContaining('mailto:'));
    expect(screen.getByRole('link', { name: /SEBI list of registrars/ })).toHaveAttribute('href', SEBI_RTA_LIST_URL);
  });

  it('renders nothing when there is neither a manager nor a proven contact', () => {
    const { container } = render(<LeadManagerSection leadManagers={null} registrarContact={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('company website on the IPO page', () => {
  it('shows the stored website, also when it is the only contact value', () => {
    render(<CompanyContactSection contactData={{ ...blank, website: 'https://www.sagardefence.com' }} />);
    expect(screen.getByRole('link', { name: 'sagardefence.com' })).toHaveAttribute('href', 'https://www.sagardefence.com/');
  });

  it('shows no website row for a value that is not a company site', () => {
    const { container } = render(<CompanyContactSection contactData={{ ...blank, website: 'https://www.chittorgarh.com/x' }} />);
    expect(container).toBeEmptyDOMElement();
  });
});
