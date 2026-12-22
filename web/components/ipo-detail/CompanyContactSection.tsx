/**
 * Company Contact Section
 * Story 11.14: Company Contact Information Display
 *
 * Displays comprehensive company contact information including:
 * - Registered office address
 * - Contact phone and email (clickable)
 * - Compliance officer details
 *
 * @component
 * @param {Object} contactData - Company contact information from database
 */

import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Building, Phone, Mail, MapPin, User, Globe } from 'lucide-react';
import { publicCompanyWebsite } from '@/lib/registrars/sebi-registrar-contacts';

interface CompanyContactData {
  companyAddress: string | null;
  companyPhone: string | null;
  companyEmail: string | null;
  companyCity: string | null;
  companyState: string | null;
  companyPincode: string | null;
  complianceOfficer: string | null;
  complianceOfficerPhone: string | null;
  complianceOfficerEmail: string | null;
  /** Corporate Identity Number from the company's filings (`ipos.cin`). */
  cin?: string | null;
  /** The company's own site (`ipos.company_website`). */
  website?: string | null;
}

interface CompanyContactSectionProps {
  contactData: CompanyContactData | null;
}

/**
 * Format complete address from individual components
 */
function formatAddress(data: CompanyContactData): string | null {
  const parts = [
    data.companyAddress,
    data.companyCity,
    data.companyState,
    data.companyPincode,
  ].filter(Boolean);

  return parts.length > 0 ? parts.join(', ') : null;
}

export function CompanyContactSection({ contactData }: CompanyContactSectionProps) {
  // Don't render if no contact data
  if (!contactData) {
    return null;
  }

  const website = publicCompanyWebsite(contactData.website);

  // Check if we have any contact information to display
  const hasContactInfo =
    website !== null ||
    Boolean(contactData.cin) ||
    contactData.companyAddress !== null ||
    contactData.companyPhone !== null ||
    contactData.companyEmail !== null ||
    contactData.companyCity !== null ||
    contactData.companyState !== null ||
    contactData.companyPincode !== null;

  const hasCin = Boolean(contactData.cin);

  const hasComplianceInfo =
    contactData.complianceOfficer !== null ||
    contactData.complianceOfficerPhone !== null ||
    contactData.complianceOfficerEmail !== null;

  // Don't render if no data available
  if (!hasContactInfo && !hasComplianceInfo && !hasCin) {
    return null;
  }

  const fullAddress = formatAddress(contactData);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Building className="h-5 w-5 text-primary" />
          <CardTitle>Company contact</CardTitle>
        </div>
        <p className="text-sm text-muted-foreground">
          Get in touch with the company
        </p>
      </CardHeader>
      <CardContent>
        <div className="space-y-6">
          {/* Registered Office Address */}
          {hasContactInfo && (
            <div>
              <h3 className="ds-card-title">Registered Office</h3>
              <div className="space-y-3">
                {contactData.cin && (
                  <div className="flex items-start gap-3">
                    <Building className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm text-muted-foreground mb-1">
                        Corporate Identity Number (CIN)
                      </p>
                      <p className="font-medium break-all">{contactData.cin}</p>
                    </div>
                  </div>
                )}

                {fullAddress && (
                  <div className="flex items-start gap-3">
                    <MapPin className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm text-muted-foreground mb-1">Address</p>
                      <p className="font-medium">{fullAddress}</p>
                    </div>
                  </div>
                )}

                {website && (
                  <div className="flex items-start gap-3">
                    <Globe className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm text-muted-foreground mb-1">Website</p>
                      <a
                        href={website.href}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="inline-flex min-h-11 items-center font-medium text-primary hover:underline break-all md:min-h-0"
                      >
                        {website.label}
                      </a>
                    </div>
                  </div>
                )}

                {contactData.companyPhone && (
                  <div className="flex items-start gap-3">
                    <Phone className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm text-muted-foreground mb-1">Phone</p>
                      <a
                        href={`tel:${contactData.companyPhone}`}
                        className="inline-flex min-h-11 items-center font-medium text-primary hover:underline md:min-h-0"
                      >
                        {contactData.companyPhone}
                      </a>
                    </div>
                  </div>
                )}

                {contactData.companyEmail && (
                  <div className="flex items-start gap-3">
                    <Mail className="h-5 w-5 text-muted-foreground mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm text-muted-foreground mb-1">Email</p>
                      <a
                        href={`mailto:${contactData.companyEmail}`}
                        className="inline-flex min-h-11 items-center font-medium text-primary hover:underline break-all md:min-h-0"
                      >
                        {contactData.companyEmail}
                      </a>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Compliance Officer */}
          {hasComplianceInfo && (
            <div className="border-t pt-6">
              <h3 className="ds-card-title">
                <User className="h-4 w-4" />
                Compliance Officer
              </h3>
              <div className="space-y-3">
                {contactData.complianceOfficer && (
                  <div>
                    <p className="text-sm text-muted-foreground mb-1">Name</p>
                    <p className="font-medium">{contactData.complianceOfficer}</p>
                  </div>
                )}

                {contactData.complianceOfficerPhone && (
                  <div>
                    <p className="text-sm text-muted-foreground mb-1">Phone</p>
                    <a
                      href={`tel:${contactData.complianceOfficerPhone}`}
                      className="inline-flex min-h-11 items-center font-medium text-primary hover:underline md:min-h-0"
                    >
                      {contactData.complianceOfficerPhone}
                    </a>
                  </div>
                )}

                {contactData.complianceOfficerEmail && (
                  <div>
                    <p className="text-sm text-muted-foreground mb-1">Email</p>
                    <a
                      href={`mailto:${contactData.complianceOfficerEmail}`}
                      className="inline-flex min-h-11 items-center font-medium text-primary hover:underline break-all md:min-h-0"
                    >
                      {contactData.complianceOfficerEmail}
                    </a>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Information Note */}
          <div className="text-xs text-muted-foreground border-t pt-4">
            <p>
              <strong>Note:</strong> Contact information is sourced from company regulatory filings.
              For investor queries, please contact the compliance officer or company directly.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
