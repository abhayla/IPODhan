// D36 rules 4 and 5: dates are IST calendar dates. Accepted: 2026-12-17, 17 Dec 2026,
// December 17, 2026, 17-12-2026 (day first). Two-digit years or a missing year are ambiguous
// and are refused, never guessed.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Each month's own spellings only, then a word end: 'decided', 'marked' and 'junior' are not months.
const MONTH_WORD =
  '\\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])\\.?';

export function toIsoDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

const monthNo = (word: string) => MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;

// Every complete date found in free text (a quote), as ISO strings.
export function findDates(text: string): string[] {
  const found: string[] = [];
  const push = (iso: string | null) => iso && found.push(iso);
  const t = text.toLowerCase();
  for (const m of t.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) push(toIsoDate(+m[1], +m[2], +m[3]));
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?!\d)/g)) push(toIsoDate(+m[3], +m[2], +m[1]));
  for (const m of t.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-/.]*${MONTH_WORD}[\\s\\-/.,]*(\\d{4})(?!\\d)`, 'g'))) {
    push(toIsoDate(+m[3], monthNo(m[2]), +m[1]));
  }
  for (const m of t.matchAll(new RegExp(`${MONTH_WORD}\\s*(\\d{1,2})(?:st|nd|rd|th)?,?\\s*(\\d{4})(?!\\d)`, 'g'))) {
    push(toIsoDate(+m[3], monthNo(m[1]), +m[2]));
  }
  return found;
}

export type DateParse = { ok: true; iso: string } | { ok: false; code: 'DATE_FORMAT_AMBIGUOUS' | 'DATE_INVALID' };

export function parseIstDate(text: string): DateParse {
  const trimmed = text.trim();
  const dates = findDates(trimmed);
  if (dates.length === 1 && trimmed.length <= 40) return { ok: true, iso: dates[0] };
  const shapedLikeFull = /(?<!\d)\d{1,2}[-/.]\d{1,2}[-/.]\d{4}(?!\d)|(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/.test(trimmed);
  return { ok: false, code: shapedLikeFull && dates.length === 0 ? 'DATE_INVALID' : 'DATE_FORMAT_AMBIGUOUS' };
}

// D36 rule 3 for dates: the quote must print the same calendar day, in any accepted form.
export function quoteContainsDate(iso: string, quote: string): boolean {
  return findDates(quote).includes(iso);
}

export function addWeekdays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) left--;
  }
  return d.toISOString().slice(0, 10);
}

// Weekdays from `from` to `to`, both counted. Public holidays are not known here, so this is an
// upper bound of working days: fewer weekdays than a minimum is certain, more than a maximum is not.
export function weekdaysInclusive(from: string, to: string): number {
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  let n = 0;
  for (; d <= end; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) n++;
  return n;
}
