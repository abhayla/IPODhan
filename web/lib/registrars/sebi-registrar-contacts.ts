/**
 * Registrar telephone and e-mail as SEBI publishes them in its list of registrars (a named officer's
 * address is not shown, only a role mailbox), plus the
 * company-website rule for the IPO page. The `registrars` table's seeded contacts have no source, so
 * the IPO page does not use them: a registrar not listed here shows nothing (never a guess).
 *
 * Snapshot, not live: re-read the list and update SEBI_RTA_LIST_AS_ON when SEBI changes it.
 * SEBI publishes no website, and prints no telephone for Purva or Integrated, so those stay blank.
 */
export const SEBI_RTA_LIST_URL =
  'https://www.sebi.gov.in/sebiweb/other/OtherAction.do?doRecognisedFpi=yes&intmId=10';
export const SEBI_RTA_LIST_AS_ON = '23 Dec 2026';

export interface RegistrarContact {
  regNo: string;
  phone: string | null;
  email: string | null;
}

const CONTACTS: Array<RegistrarContact & { names: string[] }> = [
  { names: ['mufgintime', 'linkintime'], regNo: 'INR000004058', phone: '+91 22 4918 6000', email: 'bn.ramakrishnan@in.mpms.mufg.com' },
  { names: ['bigshare'], regNo: 'INR000001385', phone: '+91 22 6263 8200', email: 'mohan@bigshareonline.com' },
  { names: ['kfin'], regNo: 'INR000000221', phone: '+91 22 4962 0337', email: 'compliance.corp@kfintech.com' },
  { names: ['maashitla'], regNo: 'INR000004370', phone: '+91 11 4512 1795', email: 'compliance@maashitla.com' },
  { names: ['nichetechnologies'], regNo: 'INR000003290', phone: '+91 33 2280 6616', email: 'compliance@nichetechpl.com' },
  { names: ['skylinefinancial'], regNo: 'INR000003241', phone: '011 3085 7557', email: null },
  { names: ['beetalfinancial'], regNo: 'INR000000262', phone: '011 2996 1281', email: null },
];

const ROLE_WORDS = new Set([
  'ipo', 'ipos', 'investor', 'investors', 'relation', 'relations', 'grievance', 'grievances', 'compliance', 'corp',
  'einward', 'ris', 'newissue', 'rta', 'registrar', 'registry', 'ir', 'info', 'contact', 'support', 'helpdesk', 'care', 'service', 'services',
]);

/** A role mailbox (ipo@, investor@): every word of the local part names a desk, so no word can be a person's name. */
export function isRoleMailbox(email: string): boolean {
  const words = email.split('@')[0].toLowerCase().split(/[._-]+/);
  return words.every((word) => ROLE_WORDS.has(word));
}

/** "M/s", "M/s." and "Messrs" are forms of address, not part of a registrar's name. */
const HONORIFIC = /^\s*(?:m\s*\/\s*s\b\.?|messrs\b\.?)/i;

const nameKey = (name: string | null | undefined) =>
  (name ?? '').replace(HONORIFIC, '').toLowerCase().replace(/[^a-z]/g, '');

/**
 * Registrars that changed their name, so a filing made under the old one is not shown as if the old
 * company were still the registrar. Link Intime India became MUFG Intime India on 31 December 2024
 * (the registrar's notice, filed by issuers on NSE/BSE). Same SEBI registration, INR000004058.
 */
const RENAMED: Array<{ from: string; to: string }> = [{ from: 'linkintime', to: 'MUFG Intime India Private Limited' }];

/** The name to print: the current one for a renamed registrar, otherwise the name as filed. */
export function currentRegistrarName(name: string): string {
  const key = nameKey(name);
  return RENAMED.find((r) => key.startsWith(r.from))?.to ?? name;
}

export function sebiRegistrarContact(name: string | null | undefined): RegistrarContact | null {
  const key = nameKey(name);
  const hit = key ? CONTACTS.find((c) => c.names.some((n) => key.startsWith(n))) : undefined;
  if (!hit) return null;
  return { regNo: hit.regNo, phone: hit.phone, email: hit.email && isRoleMailbox(hit.email) ? hit.email : null };
}

/** The registrar contact to show: each line says whether the offer document or SEBI's list gave it. */
export interface ShownRegistrarContact extends Pick<RegistrarContact, 'phone' | 'email'> {
  phoneFromDocument: boolean;
  emailFromDocument: boolean;
}

/** A filing's e-mail is shown only when it is a desk or an issue mailbox, never a named officer's. */
function isIssueMailbox(email: string, companyName: string | null | undefined): boolean {
  if (isRoleMailbox(email)) return true;
  const tokens = email.split('@')[0].toLowerCase().split(/[._-]+/);
  if (tokens.some((t) => t === 'ipo' || t === 'smeipo')) return true;
  // The company's own issue mailbox: at least its first two words, with or without "ipo".
  const words = (companyName ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const local = tokens.join('').replace(/(sme)?ipo$/, '');
  return words.length > 1 && words.slice(1).some((_, i) => words.slice(0, i + 2).join('') === local);
}

/**
 * The offer document's own contact for this issue's registrar (its `ipo_intermediaries` row) wins,
 * line by line; SEBI's general list is the backup. A row naming another registrar is ignored.
 */
export function registrarContactToShow(
  registrarName: string | null | undefined,
  intermediaries: ReadonlyArray<{ role: string; name: string; phone?: string | null; email?: string | null }>,
  companyName: string | null | undefined
): ShownRegistrarContact | null {
  const key = nameKey(registrarName && currentRegistrarName(registrarName));
  // A row under a registrar's OLD name carries that filing's old contact, so SEBI's current one stands.
  const row = key
    ? intermediaries.find((i) => i.role === 'REGISTRAR' && currentRegistrarName(i.name) === i.name && nameKey(i.name) === key)
    : undefined;
  const docPhone = row?.phone?.trim() || null;
  const docEmail = row?.email?.trim() || null;
  const email = docEmail && isIssueMailbox(docEmail, companyName) ? docEmail : null;
  const sebi = sebiRegistrarContact(registrarName);
  const shown = {
    phone: docPhone ?? sebi?.phone ?? null,
    email: email ?? sebi?.email ?? null,
    phoneFromDocument: docPhone !== null,
    emailFromDocument: email !== null,
  };
  return shown.phone || shown.email ? shown : null;
}

/** `tel:` for the FIRST number of a printed phone line ("080-23460815/816/817", "040 1 / 1800 309"). */
export function firstPhoneHref(printed: string): string {
  return `tel:${printed.split(/[/,;]|\band\b/i)[0].replace(/[^\d+]/g, '')}`;
}

/** Sites that are never the company's own, whatever a source stored in `ipos.company_website`. */
const NOT_A_COMPANY_SITE = /(^|\.)(chittorgarh\.com|bseindia\.com|nseindia\.com|sebi\.gov\.in)$/;

export function publicCompanyWebsite(raw: string | null | undefined): { href: string; label: string } | null {
  const text = (raw ?? '').trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!url.hostname.includes('.') || NOT_A_COMPANY_SITE.test(url.hostname)) return null;
  return { href: url.href, label: url.hostname.replace(/^www\./, '') };
}
