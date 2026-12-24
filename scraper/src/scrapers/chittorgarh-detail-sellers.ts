/**
 * E-fill-selling-shareholders / D94: the "Offer For Sale - Selling Shareholders" table of the IPO's own
 * Chittorgarh page. Names and figures only. The list is taken whole or not at all: a part of it would
 * misstate who is selling.
 */
export interface CgSeller {
  name: string;
  /** Only "Promoter" is kept; the site's other groupings are its own judgement. */
  holderType: 'PROMOTER' | null;
  sharesOffered: number | null;
  amountInr: number | null;
}

export interface CgSellers {
  sellers: CgSeller[];
  refused: string[];
}

const HEADING = 'Offer For Sale - Selling Shareholders';
const CRORE = 1e7;
const MORE_THAN_ONE = /\b(jointly|along with|together with|and others|others)\b/i;

const cell = (raw: string): string =>
  raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const figure = (raw: string): number | null => (/^\d[\d,]*(\.\d+)?$/.test(raw) ? Number(raw.replace(/,/g, '')) : null);

export function readChittorgarhSellers(html: string): CgSellers {
  const none = (reason?: string): CgSellers => ({ sellers: [], refused: reason ? [`selling shareholders: ${reason}`] : [] });
  const at = (html ?? '').indexOf(HEADING);
  if (at < 0) return none();
  const table = /<table\b[\s\S]*?<\/table>/i.exec(html.slice(at))?.[0];
  if (!table) return none('the heading has no table');
  const headers = [...table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => cell(m[1]));
  if (headers.some((h) => /estimated/i.test(h))) return none('the table is marked estimated');
  const nameAt = headers.findIndex((h) => /^Name$/i.test(h));
  const sharesAt = headers.findIndex((h) => /^No\. of Shares/i.test(h));
  const amountAt = headers.findIndex((h) => /^Amount\b/i.test(h));
  const typeAt = headers.findIndex((h) => /^Category$/i.test(h));
  if (nameAt < 0 || (sharesAt < 0 && amountAt < 0)) return none(`unknown columns ${headers.join(' | ')}`);

  const sellers: CgSeller[] = [];
  let total: { shares: number | null; crore: number | null } | null = null;
  let crores = 0;
  for (const tr of table.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => cell(m[1]));
    if (cells.length === 0) continue;
    if (cells.length !== headers.length) return none('a row does not match the columns');
    const name = cells[nameAt];
    const shares = sharesAt < 0 ? null : figure(cells[sharesAt]);
    const crore = amountAt < 0 ? null : figure(cells[amountAt]);
    if (/^total$/i.test(name)) {
      total = { shares, crore };
      continue;
    }
    if (MORE_THAN_ONE.test(name)) return none(`"${name}" names more than one holder`);
    if (name.length < 2 || name.length > 255) return none('a name is missing or too long');
    if (sharesAt >= 0 && !(shares !== null && Number.isSafeInteger(shares) && shares > 0)) return none(`no share count for "${name}"`);
    if (amountAt >= 0 && crore === null) return none(`no amount for "${name}"`);
    crores += crore ?? 0;
    sellers.push({
      name,
      holderType: typeAt >= 0 && /^promoter$/i.test(cells[typeAt]) ? 'PROMOTER' : null,
      sharesOffered: shares,
      amountInr: crore === null ? null : Math.round(crore * CRORE),
    });
  }
  if (sellers.length === 0) return none();
  if (new Set(sellers.map((s) => s.name.toLowerCase())).size !== sellers.length) return none('a name is listed twice');
  if (!total) return none('the table prints no total');
  if (sharesAt >= 0 && sellers.reduce((s, r) => s + r.sharesOffered!, 0) !== total.shares) return none('the rows do not make the total shares');
  // Each row is rounded to 0.01 crore on the page.
  if (amountAt >= 0 && (total.crore === null || Math.abs(crores - total.crore) > 0.005 * sellers.length + 0.01)) return none('the rows do not make the total amount');
  return { sellers, refused: [] };
}
