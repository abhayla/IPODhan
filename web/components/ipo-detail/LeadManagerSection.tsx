/**
 * Lead Manager Section
 * Displays the Registrar and lead manager for an IPO
 *
 * Features:
 * - Numbered list of lead managers
 * - Clean card-based design
 * - Empty state handling
 *
 * @component
 * @note Lead managers data comes from ipoDetails.leadManagers (text array)
 */

import { syndicateMemberNames } from '@ipodhan/shared/utils/syndicate-member-name';
import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Building2, Users } from 'lucide-react';
import {
  currentRegistrarName,
  SEBI_RTA_LIST_AS_ON,
  SEBI_RTA_LIST_URL,
  type RegistrarContact,
  type ShownRegistrarContact,
  firstPhoneHref,
} from '@/lib/registrars/sebi-registrar-contacts';

/** One appointed intermediary (`ipo_intermediaries`). */
export interface IntermediaryView {
  role: string;
  name: string;
  sebiRegNo: string | null;
}

/** A BRLM's recent record (`brlm_track_record`). */
export interface BrlmTrackRecordView {
  brlmName: string;
  issues3y: number | null;
  closedBelowIssuePrice: number | null;
}

/** The one figure an advert prints for all lead managers together (`ipo_details.lead_managers_combined_record`). */
function readCombinedRecord(value: unknown) {
  const v = value as { issues?: unknown; closedBelow?: unknown; period?: unknown; page?: unknown } | null | undefined;
  const { issues, closedBelow, period, page } = v ?? {};
  if (typeof issues !== 'number' || typeof closedBelow !== 'number' || closedBelow > issues) return null;
  if (typeof period !== 'string' || !period || typeof page !== 'number') return null;
  return { issues, closedBelow, period, page };
}

interface LeadManagerSectionProps {
  leadManagers: string[] | null;
  /** Every appointed intermediary, by role. */
  intermediaries?: IntermediaryView[];
  /** Track record rows, matched to a BRLM by name. */
  brlmTrackRecords?: BrlmTrackRecordView[];
  /** Shown only when no listed manager has a figure of its own. */
  combinedRecord?: unknown;
  /** SEBI's published telephone and e-mail for this IPO's registrar. */
  registrarContact?: (Pick<RegistrarContact, 'phone' | 'email'> & Partial<ShownRegistrarContact>) | null;
  registrarName?: string | null;
}

const LINK_CLASS = 'inline-flex min-h-11 items-center font-medium text-primary hover:underline break-all md:min-h-0';

const ROLE_LABELS: Record<string, string> = {
  REGISTRAR: 'Registrar to the issue',
  SYNDICATE: 'Syndicate members',
  SUB_SYNDICATE: 'Sub-syndicate members',
  SPONSOR_BANK: 'Sponsor banks',
  ESCROW_BANK: 'Escrow collection banks',
  PUBLIC_ISSUE_BANK: 'Public issue banks',
};

/** Order the non-BRLM roles are listed in - closest to the investor first. */
const ROLE_ORDER = [
  'REGISTRAR',
  'SYNDICATE',
  'SUB_SYNDICATE',
  'SPONSOR_BANK',
  'ESCROW_BANK',
  'PUBLIC_ISSUE_BANK',
];

/** Syndicate entries read from an advert can carry signature or body text; show the firm names only. */
function shownMembers(role: string, members: IntermediaryView[]): IntermediaryView[] {
  if (role !== 'SYNDICATE' && role !== 'SUB_SYNDICATE') return members;
  const byName = new Map<string, IntermediaryView>();
  for (const member of members) {
    for (const name of syndicateMemberNames(member.name)) {
      byName.set(name.toLowerCase(), { ...member, name });
    }
  }
  return [...byName.values()];
}

export function LeadManagerSection({
  leadManagers,
  intermediaries = [],
  brlmTrackRecords = [],
  combinedRecord = null,
  registrarContact = null,
  registrarName = null,
}: LeadManagerSectionProps) {
  const brlms = intermediaries.filter((i) => i.role === 'BRLM');

  // The BRLM names come from ipo_intermediaries when available; the legacy
  // ipo_details.leadManagers text array is the fallback.
  const brlmNames: string[] =
    brlms.length > 0 ? brlms.map((b) => b.name) : leadManagers ?? [];

  const regNoByName = new Map(brlms.map((b) => [b.name, b.sebiRegNo]));
  const trackByName = new Map(brlmTrackRecords.map((t) => [t.brlmName, t]));

  const combined =
    brlmNames.length > 1 && !brlmNames.some((n) => trackByName.has(n)) ? readCombinedRecord(combinedRecord) : null;

  const otherRoles = ROLE_ORDER.map((role) => ({
    role,
    members: shownMembers(role, intermediaries.filter((i) => i.role === role)),
  })).filter((g) => g.members.length > 0);

  // Don't render if there is nothing at all to show
  if (brlmNames.length === 0 && otherRoles.length === 0 && !registrarContact) {
    return null;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Building2 className="h-5 w-5" />
          Registrar and lead manager
        </CardTitle>
        <p className="text-sm text-muted-foreground mt-1">
          Merchant bankers managing the IPO process
        </p>
      </CardHeader>
      <CardContent>
        <div className="space-y-3">
          {brlmNames.map((manager, index) => (
            <div
              key={index}
              className="flex items-start gap-4 p-4 border rounded-lg hover:bg-accent/50 transition-colors"
            >
              {/* Number Badge */}
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary font-bold text-lg">
                {index + 1}
              </div>

              {/* Manager Name */}
              <div className="flex-1 pt-2">
                <p className="font-semibold text-base leading-tight">{manager}</p>
                {regNoByName.get(manager) && (
                  <p className="text-xs text-muted-foreground mt-1">
                    SEBI registration no. {regNoByName.get(manager)}
                  </p>
                )}
                {trackByName.get(manager) && (
                  <p className="text-xs text-muted-foreground mt-1">
                    Track record:{' '}
                    {trackByName.get(manager)!.issues3y ?? '—'} issues in the last 3
                    years,{' '}
                    {trackByName.get(manager)!.closedBelowIssuePrice ?? '—'} closed below
                    the issue price on listing day
                  </p>
                )}
              </div>

              {/* Icon */}
              <div className="shrink-0 pt-2">
                <Users className="h-5 w-5 text-muted-foreground" />
              </div>
            </div>
          ))}
        </div>

        {combined && (
          <p className="mt-3 text-sm border rounded-lg p-4" data-testid="lm-combined-record">
            All lead managers of this issue together, not any one of them: {combined.issues} public{' '}
            {combined.issues === 1 ? 'issue' : 'issues'} {combined.period}, of which {combined.closedBelow} closed below
            the issue price on listing day.{' '}
            <span className="text-muted-foreground">Source: price band advertisement, page {combined.page}.</span>
          </p>
        )}

        {/* Total Count */}
        {brlmNames.length > 0 && (
          <div className="mt-6 p-4 bg-muted/50 rounded-lg">
            <p className="text-sm text-center">
              <strong className="font-semibold">{brlmNames.length}</strong>{' '}
              {brlmNames.length === 1 ? 'Lead Manager' : 'Lead Managers'} appointed for this IPO
            </p>
          </div>
        )}

        {registrarContact && (
          <div className="mt-6">
            <h4 className="text-sm font-semibold mb-3">Registrar contact</h4>
            <div className="text-sm border rounded-lg p-3 space-y-1">
              {registrarName && <p className="font-medium">{currentRegistrarName(registrarName)}</p>}
              {registrarContact.phone && (
                <p>
                  Phone:{' '}
                  <a href={firstPhoneHref(registrarContact.phone)} className={LINK_CLASS}>
                    {registrarContact.phone}
                  </a>
                </p>
              )}
              {registrarContact.email && (
                <p>
                  Email:{' '}
                  <a href={`mailto:${registrarContact.email}`} className={LINK_CLASS}>
                    {registrarContact.email}
                  </a>
                </p>
              )}
              {(registrarContact.phoneFromDocument || registrarContact.emailFromDocument) && (
                <p className="text-xs text-muted-foreground">
                  {[registrarContact.phoneFromDocument && 'Phone', registrarContact.emailFromDocument && 'Email']
                    .filter(Boolean)
                    .join(' and ')}{' '}
                  from the offer document
                </p>
              )}
              {((registrarContact.phone && !registrarContact.phoneFromDocument) ||
                (registrarContact.email && !registrarContact.emailFromDocument)) && (
                <p className="text-xs text-muted-foreground">
                  {[
                    registrarContact.phone && !registrarContact.phoneFromDocument && 'Phone',
                    registrarContact.email && !registrarContact.emailFromDocument && 'Email',
                  ]
                    .filter(Boolean)
                    .join(' and ')}
                  : the registrar&apos;s general contact, not one for this IPO. As on {SEBI_RTA_LIST_AS_ON}, from the{' '}
                  <a href={SEBI_RTA_LIST_URL} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
                    SEBI list of registrars
                  </a>
                </p>
              )}
            </div>
          </div>
        )}

        {/* The rest of the appointed intermediaries, grouped by their role.
            Each group renders only when the issue actually named someone. */}
        {otherRoles.map((group) => (
          <div key={group.role} className="mt-6">
            <h4 className="text-sm font-semibold mb-3">
              {ROLE_LABELS[group.role] ?? group.role}
            </h4>
            <ul className="space-y-2">
              {group.members.map((m, i) => (
                <li key={`${m.name}-${i}`} className="text-sm border rounded-lg p-3">
                  <span className="font-medium">{group.role === 'REGISTRAR' ? currentRegistrarName(m.name) : m.name}</span>
                  {m.sebiRegNo && (
                    <span className="text-muted-foreground">
                      {' '}
                      · SEBI reg. no. {m.sebiRegNo}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}

        {/* Info Note */}
        {brlmNames.length > 0 && (
          <div className="mt-4 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800">
            <p className="text-xs text-blue-900 dark:text-blue-100">
              <strong>Role of BRLMs:</strong> Book Running Lead Managers are investment banks responsible for
              managing the IPO process, including pricing, marketing, regulatory filings, and coordinating with
              exchanges and registrars.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
