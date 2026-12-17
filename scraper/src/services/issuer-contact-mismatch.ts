/**
 * OD-241 follow-up A53-R1-W5: decide whether a value the IPO's Chittorgarh page filled and the value an offer
 * document later prints are the same thing. Spacing, case and punctuation never count; a different set of address
 * words, digits, or email does. The filing persister calls this when a document replaces a page-filled column.
 */
import type { IssuerContactColumn } from '../scrapers/chittorgarh-detail-issuer-contact.js';

const words = (s: string): string[] => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const digits = (s: string): string => s.replace(/\D/g, '');

export function issuerValuesDisagree(col: IssuerContactColumn, pageValue: string, documentValue: string): boolean {
  const a = String(pageValue ?? '').trim();
  const b = String(documentValue ?? '').trim();
  if (a === '' || b === '') return false;
  if (col === 'companyEmail') return a.toLowerCase() !== b.toLowerCase();
  if (col === 'companyPincode') return digits(a) !== digits(b);
  if (col === 'companyPhone') {
    const x = digits(a);
    const y = digits(b);
    if (x === '' || y === '') return false;
    const n = Math.min(x.length, y.length, 10);
    return x.slice(-n) !== y.slice(-n);
  }
  const wa = new Set(words(a));
  const wb = new Set(words(b));
  if (wa.size === 0 || wb.size === 0) return false;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / Math.min(wa.size, wb.size) < 0.6;
}
