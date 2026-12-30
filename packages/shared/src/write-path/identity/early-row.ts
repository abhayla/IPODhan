// Requirement 1.18 (D255): does a later exchange record join the early page made from the list? One fixed rule,
// never a person, read by the live join and by the recorder.
import { stripPageStatusToken } from '../../utils/identity-decoration';
import { daysBetweenIso } from './link-score';
import type { IdentityRules } from './rules';

export interface EarlyRow {
  id: string;
  name: string;
  segment?: string | null;
  openDate?: string | null;
  closeDate?: string | null;
  listingDate?: string | null;
  /** A record's stated open date where `openDate` is withheld (one-day window): it sets the day limit only. */
  openedOn?: string | null;
  priceMin?: number | null;
  priceMax?: number | null;
  status?: string | null;
  symbol?: string | null;
}

const SHORT_FORMS: Record<string, string> = {
  amc: 'asset management company', pru: 'prudential', pvt: 'private', ltd: 'limited', inds: 'industries', ind: 'industries',
  tech: 'technologies', corp: 'corporation', intl: 'international', infra: 'infrastructure', engg: 'engineering', co: 'company',
};
const IGNORED_WORDS = new Set(['limited', 'private', 'company', 'the', 'ipo', 'and']);
const SLIP_MIN_LENGTH = 5;

const singular = (w: string) =>
  w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;

const plainWords = (name: string, expand: boolean) =>
  name.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
    .flatMap((w) => (expand ? SHORT_FORMS[w] ?? w : w).split(' '))
    .filter((w) => w && !IGNORED_WORDS.has(w));

/**
 * A name may carry a source's page-status token ("Ltd. O") or the exchange's title text after "Limited - ..."
 * (OD-68): neither is part of the name.
 */
const untitled = (name: string) => stripPageStatusToken(name).replace(/(\b(?:limited|ltd)\b\.?)\s*-\s+.*$/i, '$1');

/** Words in brackets are words of the name; only (India), and a bracket repeating the name's own words, add nothing. */
const nameWords = (name: string, expand = true) => {
  const text = name.replace(/\(\s*india\s*\)/gi, ' ');
  const outside = new Set(plainWords(text.replace(/\([^)]*\)/g, ' '), expand).map(singular));
  const kept = text.replace(/\(([^)]*)\)/g, (all, inner: string) =>
    plainWords(inner, expand).every((w) => outside.has(singular(w))) ? ' ' : all);
  return plainWords(kept, expand);
};

/** Every word list of a name: short forms written out or not, "(India)" also read as a plain word. */
const wordReadings = (name: string) =>
  [true, false]
    .flatMap((expand) => [plainWords(name.replace(/[()]/g, ' '), expand), nameWords(name, expand)])
    .map((words) => words.map(singular))
    .filter((words) => words.length > 0);

/** Every spacing-free reading of a name. */
const readings = (name: string) => wordReadings(name).map((words) => words.join(''));

const shareReading = (a: string[], b: string[]) => {
  const other = new Set(b);
  return a.some((r) => other.has(r));
};

const SHRI_SPELLINGS = new Set(['shree', 'shri', 'sri']);

/** Word boundaries are kept, so 'Shree Ram' stays apart from 'Shriram'. */
const shriReadings = (name: string) =>
  wordReadings(name).map((words) => words.map((w) => (SHRI_SPELLINGS.has(w) ? 'shri' : w)).join(' '));

/**
 * The same name only once Shree, Shri and Sri are read as one word (requirement 3.2). One company's sources
 * spell it either way, but two companies can differ in nothing else, so their other facts must not disagree.
 */
export function differsOnlyInShriSpelling(first: string, second: string): boolean {
  const a = untitled(first);
  const b = untitled(second);
  return !shareReading(readings(a), readings(b)) && shareReading(shriReadings(a), shriReadings(b));
}

/** One letter added, dropped or changed, or two neighbours swapped. */
function oneSlip(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1 || Math.max(a.length, b.length) < SLIP_MIN_LENGTH) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
}

export type NameRelation = 'SAME' | 'SHORT' | 'SLIP' | 'DIFFERENT';

export function companyNameRelation(first: string, second: string): NameRelation {
  const a = untitled(first);
  const b = untitled(second);
  if (shareReading(readings(a), readings(b)) || shareReading(shriReadings(a), shriReadings(b))) return 'SAME';
  const x = nameWords(a);
  const y = nameWords(b);
  const [short, full] = x.length < y.length ? [x, y] : [y, x];
  // The short name's last word must be exactly the same word: 'Oswal Cables' does not start 'Oswal Cable Industries'.
  const starts = short.length > 0 && short.length < full.length
    && short.every((w, i) => (i === short.length - 1 ? w === full[i] : singular(w) === singular(full[i])));
  if (starts) return 'SHORT';
  if (x.length !== y.length) return 'DIFFERENT';
  const unlike = x.map((w, i) => [w, y[i]]).filter(([p, q]) => singular(p) !== singular(q));
  return unlike.length === 1 && oneSlip(unlike[0][0], unlike[0][1]) ? 'SLIP' : 'DIFFERENT';
}

/** A closed or listed page: its dates and band are settled, so a record that disagrees is doubted, not believed. */
const SETTLED = new Set(['CLOSED', 'LISTED']);
export const isSettledPage = (page: { status?: string | null }) => SETTLED.has(page.status ?? '');

const differs = (a: unknown, b: unknown) => Boolean(a && b && a !== b);
const symbolOf = (symbol: string | null | undefined) => symbol?.trim().toUpperCase() || null;

/**
 * JOIN: it is this page. WAIT: cannot be told yet, so nothing is created. HELD: it disagrees with a settled page,
 * so it joins nothing, makes nothing and changes nothing (OD-68). NO: another company.
 */
export interface PageJudgement {
  relation: NameRelation;
  verdict: 'JOIN' | 'WAIT' | 'HELD' | 'NO';
  /** HELD because a Shree / Shri / Sri variant is not proven to be this page. */
  unproven?: true;
}

/**
 * A variant spelling is this page when the symbols agree. Otherwise the other facts decide: two symbols that
 * differ, or an opening one day off with no symbol to settle it, are held (neither written nor made again).
 * Null: nothing speaks against the name.
 */
function judgeShriVariant(record: Omit<EarlyRow, 'id'>, page: Omit<EarlyRow, 'id'>): PageJudgement | null {
  const incoming = symbolOf(record.symbol);
  const stored = symbolOf(page.symbol);
  if (incoming && incoming === stored) return null;
  const opened = record.openDate ?? record.openedOn;
  const dayDiffers = differs(opened, page.openDate);
  const bandDiffers = differs(record.priceMin, page.priceMin) || differs(record.priceMax, page.priceMax);
  const held: PageJudgement = { relation: 'SAME', verdict: 'HELD', unproven: true };
  const another: PageJudgement = { relation: 'DIFFERENT', verdict: 'NO' };
  if (!dayDiffers && !bandDiffers) return incoming && stored ? held : null;
  const oneDayOff = Math.abs(daysBetweenIso(opened, page.openDate) ?? 0) === 1;
  return !(incoming && stored) && oneDayOff && !bandDiffers ? held : another;
}

export function judgeEarlyPage(record: Omit<EarlyRow, 'id'>, page: Omit<EarlyRow, 'id'>, r: IdentityRules): PageJudgement {
  const relation = companyNameRelation(page.name, record.name);
  const no: PageJudgement = { relation, verdict: 'NO' };
  if (relation === 'DIFFERENT' || (record.segment && page.segment && record.segment !== page.segment)) return no;
  // OD-255: no branch joins, holds or waits for a page opened more than the window away.
  const shift = daysBetweenIso(record.openDate ?? record.openedOn, page.openDate ?? page.closeDate ?? page.listingDate);
  if (shift !== null && Math.abs(shift) > r['early.window_days']) return no;
  const bandDiffers = differs(record.priceMin, page.priceMin) || differs(record.priceMax, page.priceMax);
  const variant = differsOnlyInShriSpelling(page.name, record.name) ? judgeShriVariant(record, page) : null;
  if (variant) return variant;
  if (relation === 'SAME') {
    return { relation, verdict: isSettledPage(page) && bandDiffers ? 'HELD' : 'JOIN' };
  }
  const oneDate = differs(record.openDate, page.openDate) !== differs(record.closeDate, page.closeDate);
  if (relation === 'SLIP' && isSettledPage(page) && oneDate && !bandDiffers) return { relation, verdict: 'HELD' };
  const terms = [
    [record.openDate, page.openDate], [record.closeDate, page.closeDate],
    [record.priceMin, page.priceMin], [record.priceMax, page.priceMax],
  ];
  if (terms.some(([a, b]) => differs(a, b))) return no;
  return { relation, verdict: terms.every(([a, b]) => a && b) ? 'JOIN' : 'WAIT' };
}

export interface JoinRow extends EarlyRow {
  /** The row has no key yet from the exchange whose record is arriving. */
  early: boolean;
  /** The row has no exchange key at all. */
  unkeyed: boolean;
}

export type EarlyJoin =
  | { verdict: 'NONE' }
  | { verdict: 'BIND'; id: string }
  | { verdict: 'HOLD'; reason: 'TWO_PAGES' | 'DATA_MISSING' | 'SETTLED_PAGE' | 'NAME_VARIANT'; ids: string[] };

/** Written into the reason of every early-page hold, so a later join by any step can close it. */
export const EARLY_HOLD_MARK = ' may be the early page ';

/** Join the one early page, hold (create nothing, ask again next run), or leave the record to the ordinary path. */
export function decideEarlyJoin(record: Omit<EarlyRow, 'id'>, rows: readonly JoinRow[], r: IdentityRules): EarlyJoin {
  const judged = rows.map((row) => ({ row, ...judgeEarlyPage(record, row, r) }));
  const joins = judged.filter((j) => j.verdict === 'JOIN');
  // A page of the same name outranks pages whose name only starts it or is one slip away.
  // Of those, a page spelled as the record spells it outranks a Shree / Shri / Sri variant.
  const alike = joins.filter((j) => j.relation === 'SAME');
  const spelled = alike.filter((j) => !differsOnlyInShriSpelling(j.row.name, record.name));
  const sameName = spelled.length ? spelled : alike;
  const best = sameName.length ? sameName : joins;
  // A settled page that disagrees outranks a weaker name's join, and holds whether or not it has this exchange's key.
  const held = judged.filter((j) => j.verdict === 'HELD');
  if (!sameName.length && held.length) {
    const reason = held.every((j) => j.unproven) ? 'NAME_VARIANT' : 'SETTLED_PAGE';
    return { verdict: 'HOLD', reason, ids: held.map((j) => j.row.id) };
  }
  if (best.length === 1) return best[0].row.early ? { verdict: 'BIND', id: best[0].row.id } : { verdict: 'NONE' };
  const open = best.length ? best : judged.filter((j) => j.verdict === 'WAIT');
  if (!open.some((j) => j.row.early)) return { verdict: 'NONE' };
  const ids = [...open].sort((a, b) => Number(b.row.early) - Number(a.row.early)).map((j) => j.row.id);
  return { verdict: 'HOLD', reason: best.length ? 'TWO_PAGES' : 'DATA_MISSING', ids };
}
