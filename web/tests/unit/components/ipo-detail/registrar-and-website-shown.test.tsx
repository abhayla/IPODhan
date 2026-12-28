import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LeadManagerSection } from '@/components/ipo-detail/LeadManagerSection';
import { CompanyContactSection } from '@/components/ipo-detail/CompanyContactSection';
import { registrarContactToShow, sebiRegistrarContact, SEBI_RTA_LIST_URL } from '@/lib/registrars/sebi-registrar-contacts';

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
    expect(screen.getByText(/Phone and Email: the registrar's general contact, not one for this IPO\./)).toBeInTheDocument();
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

describe('a renamed registrar (E-registrar-contact-stale-name)', () => {
  it.each(['LINK INTIME INDIA PRIVATE LIMITED', 'Link Intime India Private Limited', 'M/s Link Intime India Pvt. Ltd.'])(
    'shows the current name, not "%s", in the contact block and the registrar list',
    (stored) => {
      render(
        <LeadManagerSection
          leadManagers={null}
          registrarName={stored}
          registrarContact={sebiRegistrarContact(stored)}
          intermediaries={[{ role: 'REGISTRAR', name: stored, sebiRegNo: 'INR000004058' }]}
        />
      );
      expect(screen.getAllByText('MUFG Intime India Private Limited')).toHaveLength(2);
      expect(screen.queryByText(/link intime/i)).not.toBeInTheDocument();
    }
  );

  it('leaves a name that already says who it was renamed from, and every other registrar, as filed', () => {
    const filed = 'MUFG Intime India Private Limited (formerly Link Intime India Private Limited)';
    render(<LeadManagerSection leadManagers={null} registrarName={filed} registrarContact={sebiRegistrarContact(filed)} />);
    expect(screen.getByText(filed)).toBeInTheDocument();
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

describe("the offer document's registrar contact", () => {
  const row = {
    role: 'REGISTRAR', name: 'MUFG Intime India Private Limited',
    phone: '+91 81081 14949', email: 'krishnabuildspace@in.mpms.mufg.com',
  };
  const name = 'MUFG Intime India Private Limited';
  const company = 'Krishna Buildspace Limited';

  it("wins over SEBI's general number and is labelled as the document's", () => {
    render(
      <LeadManagerSection leadManagers={null} registrarName={name}
        registrarContact={registrarContactToShow(name, [row], company)} />
    );
    expect(screen.getByRole('link', { name: '+91 81081 14949' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'krishnabuildspace@in.mpms.mufg.com' })).toBeInTheDocument();
    expect(screen.getByText('Phone and Email from the offer document')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /SEBI list/ })).not.toBeInTheDocument();
  });

  it('keeps the SEBI list as the backup when the filing printed nothing', () => {
    expect(registrarContactToShow(name, [{ ...row, phone: null, email: null }], company)).toMatchObject({
      phone: sebiRegistrarContact(name)!.phone, phoneFromDocument: false,
    });
  });

  it('never shows a person\'s address from a filing, and ignores another registrar\'s row', () => {
    expect(registrarContactToShow(name, [{ ...row, email: 'shanti.gopalkrishnan@in.mpms.mufg.com' }], company))
      .toMatchObject({ emailFromDocument: false, phone: row.phone });
    expect(registrarContactToShow('Bigshare Services Private Limited', [row], company))
      .toMatchObject({ phoneFromDocument: false, emailFromDocument: false });
  });

  it('shows an issue mailbox', () => {
    expect(registrarContactToShow(name, [{ ...row, email: 'sagardefence.ipo@in.mpms.mufg.com' }], 'Sagar Defence'))
      .toMatchObject({ email: 'sagardefence.ipo@in.mpms.mufg.com', emailFromDocument: true });
  });

  it.each([
    ['+914067162222/18003094001', 'tel:+914067162222'],
    ['080-23460815/816/817/818', 'tel:08023460815'],
  ])('links only the first number of %s and prints the line as filed', (phone, href) => {
    render(<LeadManagerSection leadManagers={null} registrarName={name}
      registrarContact={registrarContactToShow(name, [{ ...row, phone }], company)} />);
    expect(screen.getByRole('link', { name: phone })).toHaveAttribute('href', href);
  });

  it('refuses a mailbox that only shares a first word, and an old-name row', () => {
    expect(registrarContactToShow(name, [{ ...row, email: 'ganesh@in.mpms.mufg.com' }], 'Ganesh Infra Limited'))
      .toMatchObject({ emailFromDocument: false });
    expect(registrarContactToShow(name, [{ ...row, name: 'Link Intime India Private Limited' }], company))
      .toMatchObject({ phoneFromDocument: false, emailFromDocument: false });
  });

  it.each(['einward.ris@kfintech.com', 'newissue@purvashare.com'])('shows the desk %s', (email) => {
    expect(registrarContactToShow(name, [{ ...row, email }], company)).toMatchObject({ email, emailFromDocument: true });
  });
});
