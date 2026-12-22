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
    render(<LeadManagerSection leadManagers={null} registrarContact={sebiRegistrarContact('Maashitla Securities Private Limited')} />);
    expect(screen.getByRole('link', { name: '+91 11 4512 1795' })).toHaveAttribute('href', 'tel:+911145121795');
    expect(screen.getByRole('link', { name: 'compliance@maashitla.com' })).toHaveAttribute('href', expect.stringContaining('mailto:'));
    expect(screen.getByRole('link', { name: /SEBI list of registrars/ })).toHaveAttribute('href', SEBI_RTA_LIST_URL);
  });

  it('never shows a named officer\'s address, and keeps the phone', () => {
    render(<LeadManagerSection leadManagers={null} registrarContact={sebiRegistrarContact('M/s Bigshare Services Private Limited')} />);
    expect(screen.getByRole('link', { name: '+91 22 6263 8200' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /@/ })).not.toBeInTheDocument();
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
