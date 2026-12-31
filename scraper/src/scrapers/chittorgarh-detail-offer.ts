/**
 * Offer facts and the closing bid book as the IPO's own Chittorgarh page embeds them (structured record, no prose).
 * Chittorgarh is the last-ranked source (D94): anything that does not add up is left out.
 */
import type { ScrapedSubscription } from '../utils/validators.js';

export interface CgOfferFacts {
  promoters: string[];
  employeeDiscount: number | null;
}

const unescapePage = (html: string): string =>
  (html ?? '').replace(/\\u003c/gi, '<').replace(/\\u003e/gi, '>').replace(/\\u0026(amp;)?/gi, '&').replace(/\\"/g, '"');

/** The one value the page gives for a key; null when absent or when two copies disagree. */
function recordValue(text: string, key: string): string | null {
  const found = new Set<string>();
  for (const m of text.matchAll(new RegExp(`"${key}":(?:"([^"]*)"|(\\d+(?:\\.\\d+)?))`, 'g'))) found.add((m[1] ?? m[2] ?? '').trim());
  return found.size === 1 ? [...found][0] : null;
}

const SUFFIXED = /\b(ltd|limited|llp|trust|huf|inc|company)\.?$/i;

function promoterNames(raw: string | null): string[] {
  const names = (raw ?? '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').split(/[,;]/).map((n) => n.replace(/\s+/g, ' ').replace(/\.$/, '').trim()).filter(Boolean);
  // "A and B" may be two people or one firm; a list that cannot be split with certainty stays blank.
  const unsure = (n: string) => n.length < 3 || n.length > 120 || !/[A-Za-z]/.test(n) || (/\s(and|&)\s/i.test(n) && !SUFFIXED.test(n)) || /^(n\/?a|nil|tbd)$/i.test(n);
  return names.length === 0 || names.length > 25 || names.some(unsure) ? [] : [...new Set(names)];
}

export function readChittorgarhOfferFacts(html: string): CgOfferFacts {
  const text = unescapePage(html);
  const discount = Number(recordValue(text, 'discount_employee') || NaN);
  const price = Number(recordValue(text, 'issue_price_upper') || NaN);
  const plausible = discount > 0 && (Number.isNaN(price) || discount < price * 0.2);
  return {
    promoters: promoterNames(recordValue(text, 'promoters')),
    employeeDiscount: plausible ? discount : null,
  };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Dec 10, 2026 17:53", printed in IST. */
function istStamp(raw: string | null): string | null {
  const m = raw?.match(/^([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2})$/);
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (!m || month < 0) return null;
  return new Date(Date.UTC(Number(m[3]), month, Number(m[2]), Number(m[4]), Number(m[5])) - 330 * 60_000).toISOString();
}

/** [times, offered, bid] columns -> the page's key stem and suffix. */
const CATEGORIES = [
  ['qibSubscription', 'qibSharesOffered', 'qibSharesBid', 'qib', ''],
  ['niiSubscription', 'niiSharesOffered', 'niiSharesBid', 'nii', ''],
  ['retailSubscription', 'retailSharesOffered', 'retailSharesBid', 'rii', ''],
  ['employeeSubscription', 'employeeSharesOffered', 'employeeSharesBid', 'emp', ''],
  ['bNIISubscription', 'bNiiSharesOffered', 'bNiiSharesBid', 'nii', '_big'],
  ['sNIISubscription', 'sNiiSharesOffered', 'sNiiSharesBid', 'nii', '_small'],
] as const;

export function readChittorgarhFinalSubscription(html: string): ScrapedSubscription | null {
  const text = unescapePage(html);
  const count = (key: string): number | null => {
    const raw = recordValue(text, key);
    return raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
  };
  const timestamp = istStamp(recordValue(text, 'bid_date'));
  const printedOffered = count('total_offered');
  const bid = count('total_shares_bid_for');
  if (!timestamp || !printedOffered || !bid) return null;

  const times = (b: number, o: number) => Math.round((b / o) * 100) / 100;
  // app-clock-ok: the page's own report time (source time), not this process's clock
  const reading: Record<string, unknown> = { timestamp, totalSharesBid: bid };
  let offeredSum = count('other_offered') ?? 0;
  let bidSum = count('other_shares_bid_for') ?? 0;
  for (const [timesKey, offeredKey, bidKey, stem, suffix] of CATEGORIES) {
    const o = count(`${stem}_offered${suffix}`);
    const b = count(`${stem}_shares_bid_for${suffix}`);
    if (!o || b === null) continue;
    Object.assign(reading, { [timesKey]: times(b, o), [offeredKey]: o, [bidKey]: b });
    if (suffix === '') {
      offeredSum += o;
      bidSum += b;
    }
  }
  // The printed total offered includes the anchor portion when there was one; the public book does not.
  const anchor = count('shares_offered_anchor_investor') ?? 0;
  const adds = Math.abs(offeredSum - printedOffered) <= 10 || Math.abs(offeredSum + anchor - printedOffered) <= 10;
  if (!offeredSum || !adds || Math.abs(bidSum - bid) > 10) return null;
  Object.assign(reading, { sharesOffered: offeredSum, totalSubscription: times(bid, offeredSum) });
  return reading as unknown as ScrapedSubscription;
}

/**
 * OD-388: true when the page's own record AND its header flag both say the issue was withdrawn; false when both say it
 * was not; null when either is absent or they disagree (never a guess).
 */
export function readChittorgarhWithdrawn(html: string): boolean | null {
  const text = unescapePage(html);
  const record = recordValue(text, 'issue_withdraw');
  const flags = new Set([...text.matchAll(/"flags":\{"withdrawn":(true|false)/g)].map((m) => m[1]));
  if (record === '1' && flags.size === 1 && flags.has('true')) return true;
  if (record === '0' && flags.size === 1 && flags.has('false')) return false;
  return null;
}
