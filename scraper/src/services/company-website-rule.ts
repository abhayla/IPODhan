/**
 * OD-300: a lead manager's or registrar's site is never the company's website. Pure.
 * Used at the write door (the IPO's own intermediaries) and by the stored-row sweep (all known ones).
 */
const GENERIC = new Set(
  ('limited ltd private pvt the and company co india indian capital advisors advisory advisor services service financial finance ' +
    'securities consultants consultancy consulting corporate management markets market partners investment investments bankers bank ' +
    'merchant holdings global solutions ventures llp enterprises industries technologies technology international group').split(' ')
);
const LEGAL = new Set(['limited', 'ltd', 'private', 'pvt', 'the', 'and']);

const words = (name: string): string[] => name.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
const initials = (w: readonly string[]): string => w.filter((x) => !LEGAL.has(x)).map((x) => x[0]).join('');

function host(url: string): string {
  return url.trim().toLowerCase().replace(/^https?:\/\//, '').split(/[/?#]/)[0].replace(/^www\./, '');
}

/** "H.No" / "R.S.No" from an address, read as a domain. */
const ADDRESS_TEXT = /^(h|s|sy|r\.?s|d|sur|gat|kh|plot)\.no$/;

export function isNotCompanyWebsite(url: string, companyName: string, intermediaryNames: readonly string[]): boolean {
  const h = host(url);
  if (ADDRESS_TEXT.test(h)) return true;
  const label = h.split('.')[0].replace(/-/g, '');
  const own = words(companyName);
  // Any sign of the company's own name keeps the site: a wrong blank is worse than a missed one.
  if (own.some((w) => w.length >= 3 && !GENERIC.has(w) && label.includes(w))) return false;
  if (initials(own).length >= 3 && label.includes(initials(own).slice(0, 3))) return false;
  return intermediaryNames.some((name) => {
    const w = words(name);
    const ini = initials(w);
    return w.some((x) => x.length >= 5 && !GENERIC.has(x) && label.includes(x)) || (ini.length >= 3 && (label === ini || label === `${ini}l`));
  });
}
