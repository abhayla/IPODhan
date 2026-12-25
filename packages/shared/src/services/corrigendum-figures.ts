/**
 * OD-339: the figures a correction notice prints for our share fields, listed for a person to check.
 * Nothing here writes or blanks a figure. Notices are each worded differently and a scanned page mixes
 * in other companies' columns, so this only points at rows; the admin reads the page and decides.
 */

export interface NoticeFigure {
  tableName: 'ipo_details' | 'ipo_valuation' | 'financial_data';
  /** ipo_valuation only: which price slot of the row. */
  slot?: 'Floor' | 'Cap';
  fieldName: string;
  /** The one figure the row prints for this field, or null when it cannot be told. */
  printed: string | null;
  /** The old figure, where the notice prints both. */
  statedOld: string | null;
  quote: string;
  page: number;
  /** total = its parts, when the notice prints them; null when a part is missing. */
  partsAddUp: boolean | null;
}

/** A share count of five figures or more, grouped ("1 ,26.400", "25.07,200") or not. */
const COUNT = /(?<![\d.,])(?<!\d )(?:\d{1,3}(?: ?[,.] ?\d{2,3}){0,3}(?: ?[,.] ?\d{3})|\d{5,10})(?![\d.,]?\d)/g;
/** Money ("7,500.00") and percentages, which are not counts. */
const NOT_A_COUNT = /\d[\d,.]*\.\d\d(?!\d)\s*%?|\d+\s*%/g;

const ROWS = {
  marketMaker: /Market\s*Maker\s*Reservation\s*Portion/gi,
  total: /Total\s*(?:I?ssue|Offer)(?:\s*Size)?/gi,
  fresh: /Fresh\s*(?:I?ssue|Offer)/gi,
  sale: /Offer\s*For\s*Sale/gi,
  net: /Net\s*I?ssue\s*to\s*(?:the\s*)?Public/gi,
  post: /Post[\s-]*(?:I?ssue|Offer)\s*(?:Number\s*of\s*(?:Equity\s*)?Shares|market\s*capitali[sz]ation(?:\s*of\s*the\s*Company)?)/gi,
} as const;
type RowName = keyof typeof ROWS;

/** The counts printed right after a row label (at most floor and cap). */
function rowCounts(text: string, label: RegExp): { counts: number[]; quote: string } | null {
  for (const found of text.matchAll(label)) {
    const rest = text.slice((found.index ?? 0) + found[0].length, (found.index ?? 0) + found[0].length + 110);
    if (!/^[^A-Za-z]{0,6}\d/.test(rest)) continue;
    const end = rest.search(/[A-Za-z]{4,}/);
    const segment = end < 0 ? rest : rest.slice(0, end);
    const matched: string[] = segment.match(COUNT) ?? [];
    const counts = matched.map((m) => Number(m.replace(/\D/g, ''))).filter((n) => n >= 10_000);
    // Any digit left over means a figure was split or a column mixed in: then no figure is taken.
    const left = matched.reduce((rest_, m) => rest_.replace(m, ' '), segment).replace(NOT_A_COUNT, ' ');
    return { counts: /\d/.test(left) ? [] : counts, quote: `${found[0]}${segment}`.trim() };
  }
  return null;
}

const amount = (raw: string): number => Number(raw.replace(/\D/g, '')) / 100;
const CORRECTION = /should\s*(?:now\s*)?be\s*read|shall\s*(?:now\s*)?be\s*read|read\s*as\s*follows|instead\s*of|substituted|stands?\s*(?:revised|corrected|modified|amended)/i;

export function noticeFigures(pages: ReadonlyArray<{ page: number; text: string }>): NoticeFigure[] {
  const out: NoticeFigure[] = [];
  for (const { page, text: raw } of pages) {
    const text = (raw ?? '').replace(/\s+/g, ' ');
    if (!CORRECTION.test(text)) continue;
    const rows = Object.fromEntries(
      (Object.keys(ROWS) as RowName[]).map((name) => [name, rowCounts(text, ROWS[name])])
    ) as Record<RowName, { counts: number[]; quote: string } | null>;
    /** Column 0 is the floor and column 1 the cap; one count serves both. */
    const at = (name: RowName, column: number): number | undefined => {
      const counts = rows[name]?.counts;
      return !counts || counts.length === 0 || counts.length > 2 ? undefined : counts[Math.min(column, counts.length - 1)];
    };
    const addsUp = (column: number): boolean | null => {
      const total = at('total', column);
      const parts = [at('fresh', column), at('sale', column)];
      const split = [at('net', column), at('marketMaker', column)];
      const [a, b] = parts.every((n) => n !== undefined) ? parts : split;
      return total === undefined || a === undefined || b === undefined ? null : total === a + b;
    };
    const push = (name: RowName, f: Pick<NoticeFigure, 'tableName' | 'fieldName' | 'slot'>, column: number) => {
      const row = rows[name];
      if (!row) return;
      const printed = at(name, column);
      out.push({ ...f, printed: printed === undefined ? null : String(printed), statedOld: null, quote: row.quote, page, partsAddUp: addsUp(column) });
    };
    push('marketMaker', { tableName: 'ipo_details', fieldName: 'marketMakerShares' }, 0);
    push('post', { tableName: 'ipo_details', fieldName: 'sharesPostIssue' }, 1);
    for (const [column, slot] of (['Floor', 'Cap'] as const).entries()) {
      push('total', { tableName: 'ipo_valuation', slot, fieldName: `totalSharesAt${slot}` }, column);
      push('fresh', { tableName: 'ipo_valuation', slot, fieldName: `freshSharesAt${slot}` }, column);
    }
    // Old and new printed in one sentence.
    const worth = text.match(/Net\s*Worth[\s\S]{0,80}?is\s*(\d[\d ,.]{0,12}?\. ?\d\d)\s*shall\s*be\s*read\s*as\s*(\d[\d ,.]{0,12}?\. ?\d\d)/i);
    if (worth) {
      out.push({ tableName: 'financial_data', fieldName: 'netWorth', printed: String(amount(worth[2])), statedOld: String(amount(worth[1])), quote: worth[0], page, partsAddUp: null });
    }
    const holding = text.match(/Promoters\s*shall\s*be\s*read\s*as\s*(\d{1,2}\.\d\d)\s*%\s*instead\s*of\s*(\d{1,2}\.\d\d)/i);
    if (holding) {
      out.push({ tableName: 'financial_data', fieldName: 'promoterHoldingPostIssue', printed: holding[1], statedOld: holding[2], quote: holding[0], page, partsAddUp: null });
    }
  }
  return out;
}
