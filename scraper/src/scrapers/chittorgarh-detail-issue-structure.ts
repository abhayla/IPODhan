/**
 * E-cg-fill-structure / D94: the issue's share structure, dates and market maker as the IPO's own
 * Chittorgarh page prints them. Read from the page's embedded record (structured numbers) and from its two
 * tables (reservation, "Reserved for Market Maker"). Chittorgarh is the last-ranked source, so every part
 * that does not add up is left out: absent is blank, never a guess. No prose is read here.
 */
import { parseTimelineDate, extractObjectivesFromDetailHtml } from './chittorgarh-detail-fields.js';

export interface CgReservationRow {
  category: string;
  shares: number;
  maxAllottees: number | null;
}

export interface CgIssueStructure {
  totalShares: number | null;
  /** The upper band or final price, only when shares times price is the page's issue amount. */
  price: number | null;
  freshShares: number | null;
  ofsShares: number | null;
  sharesPreIssue: number | null;
  sharesPostIssue: number | null;
  reservation: CgReservationRow[];
  marketMakerName: string | null;
  marketMakerShares: number | null;
  refundDate: string | null;
  creditDate: string | null;
  /** Objects-of-issue lines that print an amount (crore). Used only to match a stored line, never stored as text. */
  objectAmounts: Array<{ description: string; amountCrore: number }>;
  /** Every "website" link in the page record: the company's, the lead managers', others. */
  websites: string[];
  /** Why a part was left out. */
  refused: string[];
}

/** The page is a Next.js page: much of it sits escaped inside script strings. */
function unescapePage(html: string): string {
  return html
    .replace(/\\u003c/gi, '<')
    .replace(/\\u003e/gi, '>')
    .replace(/\\u0026(amp;)?/gi, '&')
    .replace(/\\"/g, '"')
    .replace(/<!--[\s\S]*?-->/g, '');
}

/** The one value the page's record gives for a key; null when absent or when two copies disagree. */
function recordValue(text: string, key: string): string | null {
  const found = new Set<string>();
  for (const m of text.matchAll(new RegExp(`"${key}":(?:"([^"]*)"|(-?\\d+(?:\\.\\d+)?))`, 'g'))) found.add((m[1] ?? m[2] ?? '').trim());
  return found.size === 1 ? [...found][0] : null;
}

function recordCount(text: string, key: string): number | null {
  const raw = recordValue(text, key);
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

const positive = (n: number | null): number | null => (n !== null && n > 0 ? n : null);

const cellText = (raw: string): string => raw.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

/** Row label -> {shares, maxAllottees} from the "Issue Reservation" table that prints a Max Allottees column. */
function allotteeRows(text: string): Array<{ label: string; shares: number; max: number }> {
  const out: Array<{ label: string; shares: number; max: number }> = [];
  for (const table of text.match(/<table[\s\S]*?<\/table>/gi) ?? []) {
    if (!/Max Allottees/i.test(table)) continue;
    const headers = [...table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => cellText(m[1]));
    const maxAt = headers.findIndex((h) => /^Max Allottees/i.test(h));
    const sharesAt = headers.findIndex((h) => /^Shares/i.test(h));
    if (maxAt < 0 || sharesAt < 0) continue;
    for (const tr of table.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? []) {
      const cells = [...tr.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => cellText(m[1]));
      if (cells.length <= Math.max(maxAt, sharesAt)) continue;
      const shares = Number(cells[sharesAt].replace(/,/g, ''));
      const max = cells[maxAt].replace(/,/g, '');
      if (Number.isSafeInteger(shares) && shares > 0 && /^\d+$/.test(max) && Number(max) > 0) {
        out.push({ label: cells[0], shares, max: Number(max) });
      }
    }
  }
  return out;
}

const ALLOTTEE_LABEL: Record<string, RegExp> = {
  RETAIL: /^Retail\b/i,
  SNII: /\bsNII\b/i,
  BNII: /\bbNII\b/i,
  EMPLOYEE: /^Employee\b/i,
};

function reservationRows(text: string, total: number | null, refused: string[]): CgReservationRow[] {
  const count = (key: string) => positive(recordCount(text, key));
  const found: Array<[string, number | null]> = [
    ['QIB', count('shares_offered_qib_with_anchor')],
    ['ANCHOR', count('shares_offered_anchor_investor')],
    ['QIB_EX_ANCHOR', count('shares_offered_qib_ex_anchor')],
    ['NII', count('shares_offered_nii')],
    ['SNII', count('shares_offered_small_nii')],
    ['BNII', count('shares_offered_big_nii')],
    ['RETAIL', count('shares_offered_rii')],
    ['EMPLOYEE', count('shares_offered_emp')],
    ['MARKET_MAKER', count('shares_offered_market_maker')],
  ];
  const shares = new Map(found.filter((f): f is [string, number] => f[1] !== null));
  if (!shares.has('QIB') && !shares.has('NII') && !shares.has('RETAIL')) return [];
  // Sub-rows sit inside QIB or NII; the top rows must make the whole issue (a few shares of rounding).
  const near = (a: number, b: number) => Math.abs(a - b) <= 10;
  const top = ['QIB', 'NII', 'RETAIL', 'EMPLOYEE', 'MARKET_MAKER'].reduce((s, c) => s + (shares.get(c) ?? 0), 0);
  if (total === null || !near(top, total)) {
    refused.push(`reservation: categories add up to ${top}, the issue is ${total ?? 'unknown'}`);
    return [];
  }
  const pairs: Array<[string, string, string]> = [['QIB', 'ANCHOR', 'QIB_EX_ANCHOR'], ['NII', 'SNII', 'BNII']];
  for (const [whole, a, b] of pairs) {
    if (shares.has(a) && shares.has(b) && !near((shares.get(a) ?? 0) + (shares.get(b) ?? 0), shares.get(whole) ?? 0)) {
      refused.push(`reservation: ${a} plus ${b} is not ${whole}`);
      return [];
    }
  }
  const allottees = allotteeRows(text);
  return [...shares].map(([category, n]) => {
    // Only the row that prints the same share count as the record speaks for the category.
    const label = ALLOTTEE_LABEL[category];
    const matches = label ? allottees.filter((r) => label.test(r.label.replace(/^[−–-]\s*/, '')) && r.shares === n) : [];
    const max = new Set(matches.map((r) => r.max));
    return { category, shares: n, maxAllottees: max.size === 1 ? [...max][0] : null };
  });
}

function marketMakerName(text: string): string | null {
  const names = new Set<string>();
  for (const m of text.matchAll(/Reserved for[\s\S]{0,300}?title="Market Maker"[\s\S]{0,600}?<\/tr>/gi)) {
    const link = m[0].match(/<a title="([^"]+)" href="\/report\/ipo-market-maker[^"]*"/i);
    if (link) names.add(cellText(link[1]));
  }
  const name = names.size === 1 ? [...names][0] : '';
  return name.length >= 3 && name.length <= 255 ? name : null;
}

function printedDate(text: string, key: string): string | null {
  const raw = recordValue(text, key);
  if (!raw) return null;
  // "Wednesday, September 2, 2026": the weekday must agree with the date, else the page is not to be trusted.
  const iso = parseTimelineDate(raw);
  if (!iso) return null;
  const weekday = raw.split(',')[0].trim().slice(0, 3).toLowerCase();
  const actual = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${iso}T00:00:00Z`).getUTCDay()];
  return weekday === actual ? iso : null;
}

/** Words too common in company names to identify a domain by. */
const GENERIC_NAME_WORDS = new Set(
  ('limited ltd private pvt the and company co india indian industries industry enterprises enterprise services solutions ' +
    'technologies technology tech international global group holdings ventures infra infrastructure products').split(' ')
);

/**
 * The page's link for the company itself: https, and a domain that carries a distinctive word of the
 * company's name or its initials. Anything else (or two different matches) is left blank.
 */
export function pickCompanyWebsite(websites: readonly string[], companyName: string): string | null {
  const words = companyName.toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  const distinctive = words.filter((w) => w.length >= 4 && !GENERIC_NAME_WORDS.has(w));
  const initials = words.filter((w) => !['limited', 'ltd', 'private', 'pvt', 'the', 'and'].includes(w)).map((w) => w[0]).join('');
  const matches = new Set<string>();
  for (const link of websites) {
    const host = /^https:\/\/(?:www\.)?([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?:\/|$)/i.exec(link.trim())?.[1]?.toLowerCase();
    if (!host) continue;
    const name = host.split('.')[0].replace(/-/g, '');
    if (distinctive.some((w) => name.includes(w)) || (initials.length >= 3 && (name === initials || name === `${initials}l`))) matches.add(link.trim());
  }
  return matches.size === 1 ? [...matches][0] : null;
}

export function readChittorgarhIssueStructure(html: string): CgIssueStructure {
  const text = unescapePage(html ?? '');
  const refused: string[] = [];

  const totalShares = positive(recordCount(text, 'ttl_issue_size_in_shares'));
  let freshShares = recordCount(text, 'ttl_issue_size_fresh_in_shares');
  let ofsShares = recordCount(text, 'ttl_issue_size_ofs_in_shares');
  if (totalShares === null || freshShares === null || ofsShares === null || Math.abs(freshShares + ofsShares - totalShares) > 10) {
    if (freshShares !== null || ofsShares !== null) refused.push(`split: fresh ${freshShares} plus offer for sale ${ofsShares} is not the issue ${totalShares}`);
    freshShares = null;
    ofsShares = null;
  }

  let sharesPreIssue = positive(recordCount(text, 'total_shareholding_pre_issue'));
  let sharesPostIssue = positive(recordCount(text, 'total_shareholding_post_issue'));
  if (sharesPreIssue !== null && sharesPostIssue !== null && sharesPostIssue < sharesPreIssue) {
    refused.push(`shareholding: after the issue ${sharesPostIssue} is less than before ${sharesPreIssue}`);
    sharesPreIssue = null;
    sharesPostIssue = null;
  }

  // Only the price-dependent figures are cross-checked against what else the page states (coverage check 24 Dec).
  if (sharesPostIssue !== null && sharesPreIssue !== null && (freshShares === null || Math.abs(sharesPostIssue - sharesPreIssue - freshShares) > Math.max(10, freshShares / 100))) {
    refused.push(`shareholding: after minus before is not the fresh issue ${freshShares}`);
    sharesPostIssue = null;
  }
  // A fixed price page has no band: the upper price is blank and the one price is the final price.
  const price = Number(recordValue(text, 'issue_price_upper') || recordValue(text, 'issue_price_final') || NaN);
  const amount = Number(recordValue(text, 'ttl_issue_size_in_amt') ?? NaN);
  const sizeAgrees = totalShares !== null && price > 0 && amount > 0 && Math.abs(totalShares * price - amount) <= amount / 100;
  if (totalShares !== null && !sizeAgrees) refused.push(`issue size: ${totalShares} shares at ${price} is not ${amount}`);

  let mmShares = positive(recordCount(text, 'shares_offered_market_maker'));
  if (mmShares !== null && totalShares !== null && mmShares >= totalShares) {
    refused.push(`market maker: ${mmShares} shares of an issue of ${totalShares}`);
    mmShares = null;
  }

  return {
    totalShares: sizeAgrees ? totalShares : null,
    price: sizeAgrees ? price : null,
    freshShares,
    ofsShares,
    sharesPreIssue,
    sharesPostIssue,
    reservation: reservationRows(text, totalShares, refused),
    marketMakerName: mmShares !== null ? marketMakerName(text) : null,
    marketMakerShares: mmShares,
    refundDate: printedDate(text, 'timetable_refunds_dt'),
    creditDate: printedDate(text, 'timetable_share_credit_dt'),
    objectAmounts: extractObjectivesFromDetailHtml(html)
      .filter((o) => o.amount !== null && o.amount > 0)
      .map((o) => ({ description: o.description, amountCrore: o.amount as number })),
    websites: [...new Set([...text.matchAll(/"website":"([^"]*)"/g)].map((m) => m[1].trim()).filter(Boolean))],
    refused,
  };
}
