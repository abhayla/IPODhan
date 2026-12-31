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
const TITLE_REACH = 10;

const CRORE_PER: Record<string, number> = { crore: 1, lakh: 0.01, lac: 0.01, million: 0.1, thousand: 0.0001 };
const UNIT = /(?:₹|rs\.?|inr|rupees|amount|`)[^\n]{0,20}?\b(crore|lakh|lac|million|thousand)s?\b/gi;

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

/**
 * The text layer splits a number after its leading digits: "3 18.45" for 318.45, "9 ,681.22" for 9,681.22. The second
 * form has one reading; the first may also be a note number before a figure, so both readings are kept.
 */
const SPLIT_LEAD = /(?<![\d.,])(\d{1,2}) (\d{1,2}\.\d{2}|\d{2,3}(?:,\d{2,3})*\.\d+)(?!\d)/g;
function readingsOf(rest: string): Array<Array<number | null>> {
  const tidy = rest.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/(\d) (?=,\d{2,3})/g, '$1');
  const plain = figuresOf(tidy);
  const joined = tidy.replace(SPLIT_LEAD, '$1$2');
  return joined === tidy ? [plain] : [plain, figuresOf(joined)];
}

/** The figures that fill `count` columns: a leading note number is the one extra a table row may carry. */
function fitting(readings: ReadonlyArray<Array<number | null>>, count: number): Array<Array<number | null>> {
  return readings.flatMap((f) =>
    f.length === count ? [f] : f.length === count + 1 && Number.isInteger(f[0]) ? [f.slice(1)] : []);
}

/** The filing's figure in crore is the page's, to the two decimals the page prints. */
const sameCrore = (figure: number, unit: number, crore: number): boolean => Math.abs(figure * unit - crore) <= 0.005 + 1e-9;

export interface PeriodFigure {
  periodEnd: string;
  crore: number;
}

/** The lines over the first row of figures: the page's title and column head. Years alone are not figures. */
function headOf(lines: readonly string[]): string {
  const first = lines.findIndex((l) => {
    const f = figuresOf(l);
    return f.length >= 2 && f.some((v) => v !== null && !(Number.isInteger(v) && v >= 0 && (v < 100 || (v >= 1990 && v < 2100))));
  });
  return (first < 0 ? lines : lines.slice(0, first)).join('\n');
}

/**
 * Does the head name the page's periods and no others? Years count only when written as years ("2026", "'26",
 * "30-Sep-26", or a wrapped line of short years), so a note number or a date elsewhere proves none.
 */
function headNames(head: string, ends: readonly string[]): boolean {
  // "FY 2025-26" is one year, the one it ends in.
  const text = head.replace(/\b20\d\d\s*[-–]\s*(\d\d)\b/g, '20$1');
  const years = new Set<number>([...text.matchAll(/\b20[12]\d\b/g)].map((m) => Number(m[0])));
  for (const m of text.matchAll(/(?:'|[A-Za-z]{3}-|\b\d\d[-./]\d\d[-./])([12]\d)\b/g)) years.add(2000 + Number(m[1]));
  for (const line of text.split('\n')) {
    if (/^(?:\s*[12]\d\b){2,}\s*$/.test(line)) for (const y of line.trim().split(/\s+/)) years.add(2000 + Number(y));
  }
  const named = new Set([...text.matchAll(new RegExp(MONTH.source, 'gi'))].map((m) => MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1));
  for (const m of text.matchAll(/\b\d\d?[-./](\d\d)[-./]\d\d(?:\d\d)?\b/g)) named.add(Number(m[1]));
  // A fiscal year ends in March without saying so.
  if (/\b(?:fiscals?|fy|financial\s+years?)\b/i.test(head)) named.add(3);
  const wanted = new Set(ends.map((e) => Number(e.slice(0, 4))));
  return (
    years.size === wanted.size && [...wanted].every((y) => years.has(y)) &&
    ends.every((e) => named.has(Number(e.slice(5, 7))))
  );
}

/**
 * A wrapped column head cannot be read back into columns. The row then proves itself: every period the page prints
 * stands on it, newest first, and the head names those years and no other. The row may carry only the part-year
 * columns the page leaves out: the year-earlier twin in second place, or both part-years before full years alone.
 */
function rowIsSeries(figures: Array<number | null>, unit: number, series: readonly PeriodFigure[], head: string): boolean {
  const newest = [...series].sort((a, b) => (a.periodEnd < b.periodEnd ? 1 : -1));
  if (newest.length < 3 || new Set(newest.map((s) => s.crore)).size !== newest.length) return false;
  if (!headNames(head, newest.map((s) => s.periodEnd))) return false;
  const partYear = !newest[0].periodEnd.slice(5).startsWith('03');
  const values =
    figures.length === newest.length ? figures
    : partYear && figures.length === newest.length + 1 ? [figures[0], ...figures.slice(2)]
    : !partYear && figures.length === newest.length + 2 ? figures.slice(2)
    : null;
  return !!values && values.every((v, i) => v !== null && sameCrore(v, unit, newest[i].crore));
}

const PROFIT_ROW = /^\s*(?:[ivx]+\.?\s+|\(?[a-z0-9]{1,3}[).]\s+|\d{1,2}\s+)?(?:restated\s+)?(?:net\s+)?(?:profit\s*(?:\/?\s*\(\s*loss\s*\)|\/\s*loss)?|\(loss\)\s*\/\s*profit)\s*(?:\/\s*)?(?:after\s+tax(?:es|ation)?|for\s+the\s+(?:period|year)s?(?:\s*\/\s*(?:period|year)s?)?)(?:\s*\((?![\d,]+\.\d)[^)]*\))?(?:\s+for\s+the\s+(?:period|year)(?:\s*\/\s*(?:period|year))?)?(?:\s*\((?![\d,]+\.\d)[^)]*\))?(?:\s*₹\s*(?:in\s+)?(?:million|lakhs?|crores?))?\s+/i;
/** The unrestated books, which a restatement note sets beside the restated profit. */
const NOT_RESTATED = /previous\s+(?:indian\s+)?gaap|as\s+per\s+(?:the\s+)?(?:audited|previous)|annuali[sz]ed/i;

/**
 * Only the issuer's restated profit and loss statement proves a profit: a subsidiary's or a peer's table elsewhere
 * in the filing has the same row name and other numbers.
 */
const STATEMENT_PAGE = /restated[\s\S]{0,80}?statement\s+of\s+profits?\s+(?:and|&)\s+loss(?:es)?/i;

/** Is `crore` the filing's profit after tax for the period ending `periodEnd`, everywhere the filing tables it? */
export function profitProven(
  pages: FilingPages,
  periodEnd: string,
  crore: number,
  series: readonly PeriodFigure[] = [],
): boolean {
  const inSeries = series.some((s) => s.periodEnd === periodEnd && s.crore === crore);
  let agreed = 0;
  for (const page of pages) {
    const lines = page.split('\n');
    // The title heads the page. Further down it is a note's table: an associate's or a subsidiary's figures.
    if (!STATEMENT_PAGE.test(lines.slice(0, TITLE_REACH).join('\n'))) continue;
    for (let at = 0; at < lines.length; at++) {
      const label = PROFIT_ROW.exec(lines[at]);
      // A part of the profit proves nothing: the total row must.
      if (!label || NOT_RESTATED.test(lines[at]) || /(?:dis)?continu(?:ing|ed)\s+operations?/i.test(lines[at])) continue;
      const readings = readingsOf(lines[at].slice(label[0].length));
      const unit = unitOf(page);
      if (unit === null || readings.every((f) => f.length < 2)) continue;
      const columns = columnsAbove(lines, at);
      const fits = columns ? fitting(readings, columns.length) : [];
      const i = columns ? columns.indexOf(periodEnd) : -1;
      // Two readings that both fill the columns and disagree on this one tell nothing.
      const value = i >= 0 && fits.length > 0 && fits.every((f) => f[i] === fits[0][i]) ? fits[0][i] : undefined;
      if (value === undefined) {
        if (!inSeries) continue;
        const head = headOf(lines);
        const rows = readings.flatMap((f) => (f.length > 1 && Number.isInteger(f[0]) ? [f, f.slice(1)] : [f]));
        if (rows.some((f) => rowIsSeries(f, unit, series, head))) agreed++;
        // A full profit row that says something else is a disagreement, not a row to pass over.
        else if (rows.some((f) => f.length >= series.length)) return false;
        continue;
      }
      if (value === null) continue;
      if (!sameCrore(value, unit, crore)) return false;
      agreed++;
    }
  }
  return agreed > 0;
}

const COUNT = '([\\d,]{5,})';
/** One row per share count: the words that name its row in the offer and capital structure tables. */
const SHARE_ROWS = {
  sharesPreIssue: /equity\s+shares\s+(?:of\s+[^\n]{0,60}?\s+)?outstanding\s+(?:prior(?:\s+to)?|before)(?:\s+the)?(?=\s+(?:issue|offer)\b|\s+\d[\d, ]{5,}|\s*$)/i,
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

/** A line that opens a row of the offer table: what follows it belongs to that row, not to the one above. */
const ANOTHER_ROW =
  /^\s*(?:(?:[a-z]|[ivx]+|\d)[).]\s*|\([a-z0-9]+\)\s*|[•●▪■*–-]\s*)?(?:(?:of\s+which|which\s+includes|and)\s*:?\s*)?(?:anchor|mutual\s+funds?|market\s+maker|net\s+(?:issue|offer|qib)|balance\s+qib|qib|non[- ]institutional|retail|individual|employee|shareholders?|fresh\s+(?:issue|offer)|offer\s+for\s+sale|(?:issue|offer)\s+of|equity\s+shares\s+(?:of\s+[^\n]{0,60}?\s+)?outstanding)\b/i;

/** How a label's own second line may open: the same category's words, not another row. */
const OWN_WRAP: Partial<Record<keyof typeof SHARE_ROWS, RegExp>> = {
  qibSharesOffered: /^\s*qib\b/i,
  niiSharesOffered: /^\s*non[- ]institutional\b/i,
  retailSharesOffered: /^\s*(?:retail|individual)\b/i,
  employeeSharesOffered: /^\s*employee\b/i,
  freshSharesAtCap: /^\s*(?:issue|offer)\s+of\b/i,
};

/**
 * The market maker's count is stated in prose ("1,50,400 Equity Shares ... reserved for subscription by the Market
 * Maker"), with the net offer named in the same breath, so no other count may stand between the number and the words.
 */
const MARKET_MAKER = [
  /([\d,]{5,})\s*equity\s+shares\s(?:(?!equity\s+shares)[^;]){0,260}?subscription\s+by\s+(?:the\s+)?(?:designated\s+)?market\s+maker/gi,
  /(?:^|\n)\s*market\s+maker\s+reservation\s+portion\s*[:\-–]?\s*(?:of\s+)?(?:up\s*to\s+)?([\d,]{5,})\s*equity\s+shares/gi,
];

/** Every number the filing gives on a row of that name. A "[●]" still to be priced gives none. */
export function filingShareCounts(pages: FilingPages, field: ShareCountField): number[] {
  if (field === 'marketMakerShares') {
    return pages.flatMap((page) => MARKET_MAKER.flatMap((form) => [...page.matchAll(form)].map((m) => Number(m[1].replace(/,/g, '')))));
  }
  const label = SHARE_ROWS[field];
  if (!label) return [];
  const given: number[] = [];
  for (const page of pages) {
    const lines = page.split('\n');
    for (let at = 0; at < lines.length; at++) {
      if (!label.test(lines[at])) continue;
      // The number sits on the row or wraps to the next line, unless that line opens another row.
      const next = lines[at + 1] ?? '';
      const opensAnother = ANOTHER_ROW.test(next) && !OWN_WRAP[field]?.test(next);
      const row = `${lines[at]} ${opensAnother ? '' : next}`.replace(/(?<![\d,])(\d{1,2}) (?=,\d{2,3})/g, '$1');
      const from = row.slice(row.search(label));
      const found = new RegExp(`${COUNT}\\s*[\\*\\^#]*\\s*equity\\s+shares`, 'i').exec(from);
      if (!found || from.slice(0, found.index).includes('[●]')) continue;
      given.push(Number(found[1].replace(/,/g, '')));
    }
  }
  return given;
}

/** The counts the offer sentence states in prose, as on the cover: "public issue of up to N equity shares". */
const OFFER_SENTENCE: Partial<Record<ShareCountField, RegExp>> = {
  totalSharesAtCap: /\b(?:initial public (?:offer(?:ing)?|issue)|public (?:issue|offer))\b(?:(?!fresh|sale)[^.;]){0,30}?\bof (?:up ?to )?([\d,]{5,})[*#^/-]* equity shares/gi,
  freshSharesAtCap: /\bfresh (?:issue|offer) of (?:up ?to )?([\d,]{5,})[*#^/-]* equity shares/gi,
  ofsShares: /\boffer for sale of (?:up ?to )?([\d,]{5,})[*#^/-]* equity shares/gi,
};

export function offerSentenceCounts(pages: FilingPages, field: ShareCountField): number[] {
  const form = OFFER_SENTENCE[field];
  if (!form) return [];
  return pages.flatMap((page) => [...page.replace(/\s+/g, ' ').matchAll(form)].map((m) => Number(m[1].replace(/,/g, ''))));
}

/** Is `count` the number every row of that name in the filing gives (and at least one does)? */
export function shareCountProven(pages: FilingPages, field: ShareCountField, count: number): boolean {
  const given = filingShareCounts(pages, field);
  return given.length > 0 && given.every((n) => n === count);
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
  /^\s*(?:details\s+of|initial\s+public|public\s+(?:issue|offer)|total\s+(?:issue|offer)|issue\s+of|offer\s+of|offer\s+details|price\s+band|type\b|our\s+company|the\s+(?:issue|offer)\b)/i;

/** A pincode or a place followed by a comma: the other column of a two-column cover, after the last name. */
const ADDRESS = /\b\d{6}\b|\b(?:mumbai|delhi|pune|kolkata|ahmedabad|chennai|bengaluru|maharashtra|gujarat|india)\b\s*,/i;
/** The list has reached its last name: "A, B and C". */
const CLOSED_LIST = /,[^,]*(?:\band\b|&)[^,]*[a-z]\s*$/i;

/** The text the cover gives as its promoter list, or null when it has none or the list cannot be read whole. */
function coverPromoterList(pages: FilingPages): string | null {
  for (const page of pages.slice(0, 5)) {
    const lines = page.split('\n');
    const at = lines.findIndex((l) => PROMOTER_HEAD.test(l));
    if (at < 0) continue;
    const list = [lines[at].replace(PROMOTER_HEAD, '')];
    let next = at + 1;
    while (next < lines.length && next <= at + 6 && !PROMOTER_END.test(lines[next])) {
      if (ADDRESS.test(lines[next]) && CLOSED_LIST.test(list.join(' '))) {
        // More names after the address mean the list was not closed.
        return lines.slice(next + 1, at + 7).some((l) => /^\s*(?:and\b|&)/i.test(l)) ? null : list.join(' ');
      }
      list.push(lines[next++]);
    }
    return next < lines.length && PROMOTER_END.test(lines[next]) ? list.join(' ') : null;
  }
  return null;
}

/** A name as words, its "&" spelled out. */
const words = (name: string): string => personKey(name.replace(/&/g, ' and '));

/** What may stand between the names of a list: "and" and honorifics. A lone initial or half a name may not. */
const BETWEEN = /^(?: |\b(?:and|mr|mrs|ms|miss|dr|shri|smt)\b)*$/;

/**
 * Every page name is on the filing's cover, spelled the same, and the cover names no one more: taking the page's
 * names out of the cover's list leaves nothing but what joins names. A name may hold "and" or "&" itself, and may
 * be spaced differently ("Jaswant Singh", "Jaswantsingh"), but it starts and ends on whole words.
 */
export function promotersProven(pages: FilingPages, names: readonly string[]): boolean {
  const list = coverPromoterList(pages);
  if (list === null || names.length === 0) return false;
  let rest = list.replace(/\((?:[ivx]+|\d)\)/gi, ',').split(',').map(words).join('|');
  const wanted = [...new Set(names.map((n) => words(n).replace(/ /g, '')))].sort((a, b) => b.length - a.length);
  for (const name of wanted) {
    const found = name ? new RegExp(`\\b${[...name].join(' ?')}\\b`).exec(rest) : null;
    if (!found) return false;
    rest = `${rest.slice(0, found.index)}|${rest.slice(found.index + found[0].length)}`;
  }
  return rest.split('|').every((piece) => BETWEEN.test(piece));
}
