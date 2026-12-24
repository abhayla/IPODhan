/**
 * OD-241: the issuer's registered office and contact as the IPO's own Chittorgarh page prints them
 * (the page's embedded record carries address_1..3, city, state, pin_code, phone, email). Rank 2 for the
 * six `ipo_details.company_*` columns, below the offer document. Fail closed: a part the page does not
 * print is absent, two different records on one page are refused, nothing is inferred or composed from
 * another column (the address is the page's own address lines joined, never plus city or pincode).
 */
import type { DetailRead } from './chittorgarh-detail-financials.js';

export type IssuerContactColumn =
  | 'companyAddress'
  | 'companyCity'
  | 'companyState'
  | 'companyPincode'
  | 'companyPhone'
  | 'companyEmail';

const ABSENT: DetailRead = { absent: true };
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/;
const PLACEHOLDER = /^(n\/?a|na|nil|-+|\.+|tbd|tba)$/i;

function clean(raw: string | null): string {
  if (raw === null) return '';
  const s = raw
    .replace(/\\u0026|&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .replace(/[\s,;]+$/g, '')
    .trim();
  return PLACEHOLDER.test(s) ? '' : s;
}

function field(window: string, key: string): string | null {
  const m = window.match(new RegExp(`"${key}":(?:"([^"]*)"|(\\d+))`));
  return m ? (m[1] ?? m[2] ?? '') : null;
}

type Record6 = Record<IssuerContactColumn, string>;

/** Every distinct issuer record the page embeds (the page repeats the same record several times). */
function records(html: string): Record6[] {
  const text = html.replace(/\\"/g, '"');
  const out = new Map<string, Record6>();
  for (const m of text.matchAll(/"address_1":/g)) {
    const w = text.slice(m.index, m.index + 900);
    const lines = ['address_1', 'address_2', 'address_3'].map((k) => clean(field(w, k))).filter((x) => x !== '');
    const rec: Record6 = {
      companyAddress: lines.join(', '),
      companyCity: clean(field(w, 'city')),
      companyState: clean(field(w, 'state')),
      companyPincode: clean(field(w, 'pin_code')),
      companyPhone: clean(field(w, 'phone')),
      companyEmail: clean(field(w, 'email')),
    };
    out.set(JSON.stringify(rec), rec);
  }
  return [...out.values()];
}

export function readChittorgarhIssuerContact(html: string, column: IssuerContactColumn): DetailRead {
  if (!html) return ABSENT;
  const recs = records(html);
  if (recs.length === 0) return ABSENT;
  if (recs.length > 1) return { refused: `the page prints ${recs.length} different issuer records` };
  const v = recs[0][column];
  if (v === '') return ABSENT;
  if (column === 'companyPincode' && !/^\d{6}$/.test(v)) return { refused: `pincode "${v}" is not 6 digits` };
  if (column === 'companyEmail' && !EMAIL.test(v)) return { refused: `email "${v}" is not an email address` };
  if (column === 'companyPhone' && (v.length > 50 || !/\d{5}/.test(v))) return { refused: `phone "${v}" is not a phone number` };
  if ((column === 'companyCity' || column === 'companyState') && v.length > 100) return { refused: `${column} longer than 100 characters` };
  if (column === 'companyAddress' && v.length < 8) return { refused: `address "${v}" is too short to be an address` };
  return { value: v };
}

/** The company name the page's own record carries, read from the same embedded block as the address (nearest `company_name` before it). */
export function readChittorgarhIssuerPageName(html: string): string | null {
  if (!html) return null;
  const text = html.replace(/\\"/g, '"');
  const at = text.indexOf('"address_1":');
  if (at < 0) return null;
  const before = text.slice(Math.max(0, at - 6000), at);
  const all = [...before.matchAll(/"company_name":"([^"]+)"/g)];
  if (!all.length) return null;
  // The record sits in a script string, where "&" is written as its JSON escape: undecoded, the name of
  // every company with an "&" failed the identity check and its page was never used.
  return all[all.length - 1][1].replace(/\\*\\u0026(amp;)?|&amp;/gi, '&').replace(/\s+/g, ' ').trim();
}
