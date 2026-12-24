/**
 * D104: a held-back Chittorgarh figure may fill a blank only when the IPO's own filing shows the same figure on that
 * field's row, in that period's column. Finding the number elsewhere in the document proves nothing (a peer table, a
 * part-year column). Every check is all-or-nothing: an unclear header, a row whose numbers do not line up with the
 * columns, or two places that disagree leave the figure unproven.
 */

/** One entry per page of the IPO's RHP or prospectus. */
export type FilingPages = readonly string[];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** A month's name, whole or short; a column head's day is the month's last, so it is not read. */
const MONTH = /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\b\.?/gi;
const YEAR = /\b20[12]\d\b|(?<=')[12]\d\b/g;
const FISCAL = /\b(?:fiscal|fy)\s*(20[12]\d)\b/gi;
const NUMBER = /^\(?-?\d{1,3}(?:,\d{2,3})*(?:\.\d+)?\)?$|^\(?-?\d+(?:\.\d+)?\)?$|^-$|^–$/;
const HEADER_REACH = 30;

const CRORE_PER: Record<string, number> = { crore: 1, lakh: 0.01, lac: 0.01, million: 0.1 };
const UNIT = /(?:₹|rs\.?|inr|amount|`)[^\n]{0,20}?\b(crore|lakh|lac|million)s?\b/gi;

/** "31.03.2026" or "31/03/2026" column heads, as ISO days. */
const NUMERIC_DATE = /\b(\d{2})[./-](0[1-9]|1[0-2])[./-](20[12]\d|[12]\d)\b/g;

/** A page that states two units is one whose table's unit cannot be told. */
function unitOf(page: string): number | null {
  const units = new Set([...page.matchAll(UNIT)].map((m) => CRORE_PER[m[1].toLowerCase()]));
  return units.size === 1 ? [...units][0] : null;
}

const fullYear = (y: string): number => (y.length === 2 ? 2000 + Number(y) : Number(y));

const monthEnd = (year: number, month: number): string =>
  `${year}-${String(month).padStart(2, '0')}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`;

const newestFirst = (run: readonly string[]): boolean => run.every((e, i) => i === 0 || e < run[i - 1]);
const oldestFirst = (run: readonly string[]): boolean => run.every((e, i) => i === 0 || e > run[i - 1]);

/**
 * Columns run one way in time; the one other layout is a part-year and its year-earlier twin, then the full years.
 * Months and years read off wrapped header lines in the wrong order fit neither.
 */
function inOrder(ends: string[]): boolean {
  if (newestFirst(ends) || oldestFirst(ends)) return true;
  const [first, second, ...years] = ends;
  return (
    second !== undefined && first.slice(5) === second.slice(5) && second < first && years.length >= 2 &&
    years.every((e) => e.slice(5) === years[0].slice(5) && e.slice(5) !== first.slice(5)) && newestFirst(years)
  );
}

/** "period ended September 30, | year ended March 31," over "2026 2025 2026 2025 2024": one month to each run of years. */
function byRuns(months: readonly number[], years: readonly number[]): string[] | null {
  const runs: number[][] = [];
  for (const y of years) {
    const run = runs[runs.length - 1];
    if (run && y < run[run.length - 1]) run.push(y);
    else runs.push([y]);
  }
  return runs.length === months.length ? runs.flatMap((run, i) => run.map((y) => monthEnd(y, months[i]))) : null;
}

/** The period end of each column, left to right, from the header lines above a row; null when they cannot be paired. */
function columnsAbove(lines: readonly string[], at: number): string[] | null {
  const dated = (line: string): boolean => new RegExp(MONTH.source, 'i').test(line) || new RegExp(YEAR.source).test(line) || new RegExp(NUMERIC_DATE.source).test(line);
  for (let top = at - 1; top >= Math.max(0, at - HEADER_REACH); top--) {
    const block = lines.slice(top, at).join('\n');
    const numeric = [...block.matchAll(NUMERIC_DATE)].map((m) => monthEnd(fullYear(m[3]), Number(m[2])));
    const months = [...block.matchAll(MONTH)].map((m) => MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1);
    const years = [...block.replace(NUMERIC_DATE, ' ').matchAll(YEAR)].map((m) => fullYear(m[0]));
    if (numeric.length < 2 && (months.length < 2 || years.length < 2)) continue;
    // Widen until the header is whole: stop when the line above adds no date.
    if (top > 0 && dated(lines[top - 1])) continue;
    if (numeric.length >= 2) return inOrder(numeric) ? numeric : null;
    const paired =
      months.length === years.length ? months.map((m, i) => monthEnd(years[i], m))
      // "for the years ended March 31, 2026, 2025 and 2024": one month, every year.
      : new Set(months).size === 1 ? years.map((y) => monthEnd(y, months[0]))
      : byRuns(months, years);
    return paired && inOrder(paired) ? paired : null;
  }
  for (let top = at - 1; top >= Math.max(0, at - HEADER_REACH); top--) {
    const fiscal = [...lines[top].matchAll(FISCAL)].map((m) => `${m[1]}-03-31`);
    if (fiscal.length >= 2) return inOrder(fiscal) ? fiscal : null;
  }
  return null;
}

/** The figures at the end of a row, after its label. */
function figuresOf(rest: string): Array<number | null> {
  const tokens = rest.trim().split(/\s+/);
  const figures: Array<number | null> = [];
  for (let i = tokens.length - 1; i >= 0 && NUMBER.test(tokens[i]); i--) {
    const t = tokens[i];
    if (t === '-' || t === '–') figures.unshift(null);
    else figures.unshift((t.startsWith('(') ? -1 : 1) * Number(t.replace(/[(),]/g, '')));
  }
  return figures;
}

const PROFIT_ROW = /^\s*(?:[ivx]+\.?\s+|\(?[a-z0-9]{1,3}[).]\s+|\d{1,2}\s+)?(?:restated\s+)?(?:net\s+)?(?:profit\s*(?:\/\s*\(?\s*loss\s*\)?)?|\(loss\)\s*\/\s*profit)\s*(?:\/\s*)?(?:after\s+tax(?:es|ation)?|for\s+the\s+(?:period|year)s?(?:\s*\/\s*(?:period|year)s?)?)(?:\s*\([^)]*\))?(?:\s+for\s+the\s+(?:period|year)(?:\s*\/\s*(?:period|year))?)?(?:\s*\([^)]*\))?(?:\s*₹\s*(?:in\s+)?(?:million|lakhs?|crores?))?\s+/i;

/**
 * Only the issuer's restated profit and loss statement proves a profit: a subsidiary's or a peer's table elsewhere
 * in the filing has the same row name and other numbers.
 */
const STATEMENT_PAGE = /restated[\s\S]{0,80}?statement\s+of\s+profits?\s+(?:and|&)\s+loss(?:es)?/i;

/** Is `crore` the filing's profit after tax for the period ending `periodEnd`, everywhere the filing tables it? */
export function profitProven(pages: FilingPages, periodEnd: string, crore: number): boolean {
  let agreed = 0;
  for (const page of pages) {
    if (!STATEMENT_PAGE.test(page)) continue;
    const lines = page.split('\n');
    for (let at = 0; at < lines.length; at++) {
      const label = PROFIT_ROW.exec(lines[at]);
      if (!label) continue;
      const figures = figuresOf(lines[at].slice(label[0].length));
      if (figures.length < 2) continue;
      const columns = columnsAbove(lines, at);
      const unit = unitOf(page);
      if (!columns || unit === null) continue;
      // A leading note number is the one extra a table row may carry.
      const values = figures.length === columns.length + 1 && Number.isInteger(figures[0]) ? figures.slice(1) : figures;
      const i = columns.indexOf(periodEnd);
      if (values.length !== columns.length || i < 0 || values[i] === null) continue;
      // The filing's figure in crore, to the two decimals the page prints.
      if (Math.abs(Math.round(values[i]! * unit * 100) / 100 - crore) > 0.005) return false;
      agreed++;
    }
  }
  return agreed > 0;
}

const COUNT = '([\\d,]{5,})';
/** One row per share count: the words that name its row in the offer and capital structure tables. */
const SHARE_ROWS = {
  sharesPreIssue: /equity\s+shares\s+(?:of\s+[^\n]{0,60}?\s+)?outstanding\s+(?:prior\s+to|before)\s+the\s+(?:issue|offer)/i,
  sharesPostIssue: /equity\s+shares\s+(?:of\s+[^\n]{0,60}?\s+)?outstanding\s+after\s+the\s+(?:issue|offer)/i,
  totalSharesAtCap: /^\s*(?:public\s+)?(?:issue|offer)\s+of\s+equity\s+shares/i,
  freshSharesAtCap: /^\s*(?:(?:of\s+which|which\s+includes)\s*:?\s*)?fresh\s+(?:issue|offer)\b/i,
  ofsShares: /^\s*(?:(?:of\s+which|and)\s*:?\s*)?offer\s+for\s+sale\b/i,
  qibSharesOffered: /^\s*(?:[a-z]\)\s*)?qib\s+portion\b/i,
  niiSharesOffered: /^\s*(?:[a-z]\)\s*)?non[- ]institutional\s+(?:portion|category)\b/i,
  retailSharesOffered: /^\s*(?:[a-z]\)\s*)?(?:retail|individual)\s+(?:investors?\s+)?(?:portion|category)\b/i,
  employeeSharesOffered: /^\s*(?:[a-z]\)\s*)?employee\s+reservation\s+portion\b/i,
} as const;
export type ShareCountField = keyof typeof SHARE_ROWS | 'marketMakerShares';

/**
 * The market maker's count is stated in prose ("1,50,400 Equity Shares ... reserved for subscription by the Market
 * Maker"), with the net offer named in the same breath, so no other count may stand between the number and the words.
 */
const MARKET_MAKER = [
  /([\d,]{5,})\s*equity\s+shares\s(?:(?!equity\s+shares)[^;]){0,260}?subscription\s+by\s+(?:the\s+)?(?:designated\s+)?market\s+maker/gi,
  /(?:^|\n)\s*market\s+maker\s+reservation\s+portion\s*[:\-–]?\s*(?:of\s+)?(?:up\s*to\s+)?([\d,]{5,})\s*equity\s+shares/gi,
];

/** Is `count` the number every row of that name in the filing gives (and at least one does)? */
export function shareCountProven(pages: FilingPages, field: ShareCountField, count: number): boolean {
  if (field === 'marketMakerShares') {
    const given = pages.flatMap((page) => MARKET_MAKER.flatMap((form) => [...page.matchAll(form)].map((m) => Number(m[1].replace(/,/g, '')))));
    return given.length > 0 && given.every((n) => n === count);
  }
  const label = SHARE_ROWS[field];
  if (!label) return false;
  let agreed = 0;
  for (const page of pages) {
    const lines = page.split('\n');
    for (let at = 0; at < lines.length; at++) {
      if (!label.test(lines[at])) continue;
      // The number sits on the row or wraps to the next line; a "[●]" still to be priced gives none.
      const row = `${lines[at]} ${lines[at + 1] ?? ''}`;
      const from = row.slice(row.search(label));
      const found = new RegExp(`${COUNT}\\s*[\\*\\^#]*\\s*equity\\s+shares`, 'i').exec(from);
      if (!found || from.slice(0, found.index).includes('[●]')) continue;
      if (Number(found[1].replace(/,/g, '')) !== count) return false;
      agreed++;
    }
  }
  return agreed > 0;
}

const personKey = (name: string): string =>
  name
    .toLowerCase()
    .replace(/^\s*(?:\((?:[ivx]+|\d)\)\s*)?(?:(?:mr|mrs|ms|miss|dr|shri|smt|m\/s)\b\.?\s*)?/i, '')
    .replace(/\bprivate\b/g, 'pvt')
    .replace(/\blimited\b/g, 'ltd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** The ways a cover introduces its promoters; the names follow on the same line or the next. */
const PROMOTER_HEAD =
  /^\s*(?:(?:the\s+)?(?:names?\s+of\s+)?(?:the\s+|our\s+)?promoters?(?:\s+of\s+(?:our|the)\s+company)?)\s*(?::|\bare\b|\bis\b|$)\s*/i;
/** What ends the list. A list that runs into none of these was not read whole. */
const PROMOTER_END =
  /^\s*(?:details\s+of|initial\s+public|public\s+(?:issue|offer)|total\s+(?:issue|offer)|issue\s+of|offer\s+of|offer\s+details|price\s+band|type\b|our\s+company)/i;

/** The names the cover gives as promoters, or null when the cover has none or the list cannot be read whole. */
function coverPromoters(pages: FilingPages): string[] | null {
  for (const page of pages.slice(0, 5)) {
    const lines = page.split('\n');
    const at = lines.findIndex((l) => PROMOTER_HEAD.test(l));
    if (at < 0) continue;
    const list = [lines[at].replace(PROMOTER_HEAD, '')];
    let next = at + 1;
    while (next < lines.length && next <= at + 6 && !PROMOTER_END.test(lines[next])) list.push(lines[next++]);
    if (next >= lines.length || !PROMOTER_END.test(lines[next])) return null;
    const names = list
      .join(' ')
      .split(/\s*(?:,|&|\band\b|(?=\((?:[ivx]+|\d)\)))\s*/i)
      .map(personKey)
      .filter(Boolean);
    return names.length > 0 ? names : null;
  }
  return null;
}

/** Every page name is on the filing's cover, spelled the same, and the cover names no one more. */
export function promotersProven(pages: FilingPages, names: readonly string[]): boolean {
  const cover = coverPromoters(pages);
  if (!cover || names.length === 0) return false;
  const want = new Set(names.map(personKey));
  return want.size === new Set(cover).size && cover.every((n) => want.has(n));
}
