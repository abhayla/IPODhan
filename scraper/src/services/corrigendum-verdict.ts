/**
 * What one correction notice (corrigendum) changes (OD-339, amending OD-90).
 *
 * Pure: page text in, verdict out. Two rules keep it safe on scanned newspaper pages, where the text
 * recognition mixes neighbouring columns and drops characters:
 *  - a VALUE is taken only when arithmetic proves it (parts add to the total, shares x price gives the
 *    printed amount) or the notice prints it as an "old -> new" pair;
 *  - a TOPIC is "touched" when a correction sentence sits near its words. A touched topic holds NEW
 *    writes from the older filing; it never blanks a stored figure without a proven conflict.
 */

export type CorrectionTopic =
  | 'offer_shares'
  | 'market_maker'
  | 'reservation_counts'
  | 'bid_rules'
  | 'price'
  | 'dates'
  | 'net_worth'
  | 'holding';

/** Held when a notice cannot be read at all: the figures of the offer, not the company's accounts. */
export const OFFER_TOPICS: readonly CorrectionTopic[] = [
  'offer_shares',
  'market_maker',
  'reservation_counts',
  'price',
  'dates',
];

export interface CorrectedValues {
  totalShares?: number;
  freshSharesFloor?: number;
  freshSharesCap?: number;
  ofsShares?: number;
  totalSharesFloor?: number;
  totalSharesCap?: number;
  marketMakerShares?: number;
  qibShares?: number;
  /** As printed, in the notice's own unit; the caller matches the old figure to find the unit. */
  netWorth?: { fiscalYear: number; old: number; new: number };
  promoterHoldingPost?: { old: number; new: number };
}

export interface NoticeVerdict {
  readable: boolean;
  topics: Set<CorrectionTopic>;
  values: CorrectedValues;
  /** The notice prints the shares (or market capitalisation) after the offer. */
  namesPostShares?: boolean;
}

const CUE =
  /(?:shall|should)\s*(?:now\s*)?be\s*read(?!\s*(?:in\s*conjunction|together|along))|read\s*as\s*follows|is\s*being\s*substituted|are\s*being\s*substituted|instead\s*of|stands?\s*(?:revised|corrected|modified|amended)/gi;

const TOPIC_WORDS: Record<CorrectionTopic, RegExp> = {
  offer_shares: /total\s*issue|fresh\s*issue|total\s*offer\s*size|issue\s*structure\s*and\s*post|initial\s*public\s*offer(?:ing)?\s*of\s*\d/i,
  market_maker: /market\s*maker\s*reservation/i,
  reservation_counts: /QIB\s*(?:portion|applicants)|(?<!market\s*maker\s*)reservation\s*portion|allocation\s*of\s*(?:the\s*)?equity\s*shares|percentage\s*of\s*issue\s*size/i,
  bid_rules: /(?:maximum|minimum)\s*bid/i,
  price: /price\s*band\s*(?:shall|should)|(?:floor|cap)\s*price\s*(?:shall|should)/i,
  dates: /(?:issue|bid|offer)[\s/]*(?:issue\s*)?(?:opens?|closes?)\s*(?:on\s*)?(?:date\s*)?(?:shall|should|is|has)|(?:date\s*of\s*(?:allotment|listing))/i,
  net_worth: /net\s*worth/i,
  holding: /promoters?[\s\S]{0,40}share\s*holding|share\s*holding[\s\S]{0,40}promoters?/i,
};

const WINDOW_BEFORE = 500;
const WINDOW_AFTER = 700;

/** "1 ,26.400", "25.07,200", "61 063.501" -> a share count. Grouping marks are noise in OCR. */
const COUNT = String.raw`((?:\d ?){1,3}(?: ?[ ,.] ?\d{2,3})*? ?[ ,.] ?\d{3}|\d{5,10})(?![\d])`;

function toCount(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.replace(/\D/g, ''));
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function allCounts(text: string, label: string, gap = 12): number[] {
  const re = new RegExp(`${label}[^0-9]{0,${gap}}?${COUNT}`, 'gi');
  return [...text.matchAll(re)].map((m) => toCount(m[1])).filter((n): n is number => n !== undefined);
}

function readTable(text: string, v: CorrectedValues): void {
  const marketMaker = allCounts(text, String.raw`Market\s*Maker\s*Reservation\s*Portion`);
  const net = allCounts(text, String.raw`Net\s*I?ssue\s*to\s*(?:the\s*)?Public`);
  const total = allCounts(text, String.raw`Total\s*I?ssue(?!\s*(?:Size\s*)?\d*%)`);
  for (const t of total) {
    for (const m of marketMaker) {
      const n = net.find((x) => m + x === t);
      if (n === undefined) continue;
      v.totalShares = t;
      v.marketMakerShares = m;
      const qib = allCounts(text, String.raw`QIB\s*Portion`).find((q) => q >= n * 0.4 && q <= n * 0.5);
      if (qib !== undefined) v.qibShares = qib;
      return;
    }
  }
}

function amountAfter(segment: string): number | undefined {
  const m = segment.match(/^[^0-9]{0,6}(\d[\d ,.]{0,10}?[.,]\d\d)(?!\d)/);
  if (!m) return undefined;
  const digits = m[1].replace(/\D/g, '');
  return digits.length > 2 ? Number(digits) / 100 : undefined;
}

/** The "Fresh issue / Offer for sale at floor and cap" table of a main-board notice. */
function readFloorCapTable(text: string, floor: number | null, cap: number | null, v: CorrectedValues): void {
  if (!floor || !cap) return;
  // A row ends where the next one starts, so a cell of the next row can never stand in for a misread one.
  const row = (label: string, ends: string): Array<{ shares: number; after: string }> => {
    const found = text.match(new RegExp(label, 'i'));
    if (!found) return [];
    const rest = text.slice((found.index ?? 0) + found[0].length, (found.index ?? 0) + 160);
    const end = rest.search(new RegExp(ends, 'i'));
    const segment = end < 0 ? rest : rest.slice(0, end);
    const re = /(\d{1,3} ?[ ,.]? ?\d{3} ?[ ,.] ?\d{3}|\d{7,10})/g;
    return [...segment.matchAll(re)].map((m) => ({
      shares: toCount(m[1]) as number,
      after: segment.slice((m.index ?? 0) + m[0].length),
    }));
  };
  // shares x price must give the printed amount in millions; an employee discount moves it by < 0.5%.
  const proven = (cells: Array<{ shares: number; after: string }>, price: number) =>
    cells.find((c) => {
      const millions = amountAfter(c.after);
      return millions !== undefined && Math.abs((c.shares * price) / 1e6 - millions) <= millions * 0.005;
    })?.shares;

  const fresh = row(String.raw`Fresh\s*Issue(?=\s*\d)`, String.raw`Offer\s*For\s*Sale|Total`);
  const sale = row(String.raw`Offer\s*For\s*Sale(?=\s*\d)`, 'Total');
  const total = row(String.raw`Total\s*(?:Offer|Issue)\s*Size(?=\s*\d)`, 'Post');
  const freshFloor = proven(fresh, floor);
  const freshCap = proven(fresh, cap);
  const saleFloor = proven(sale, floor);
  const saleCap = proven(sale, cap);
  const ofs = saleFloor ?? saleCap;
  if (freshFloor === undefined || freshCap === undefined || ofs === undefined) return;
  // The offer for sale is one count, and a total the text kept must be the sum.
  if (saleFloor !== undefined && saleCap !== undefined && saleFloor !== saleCap) return;
  const totals: Array<[number | undefined, number]> = [
    [proven(total, floor), freshFloor + ofs],
    [proven(total, cap), freshCap + ofs],
  ];
  if (totals.some(([printed, sum]) => printed !== undefined && printed !== sum)) return;
  v.freshSharesFloor = freshFloor;
  v.freshSharesCap = freshCap;
  v.ofsShares = ofs;
  v.totalSharesFloor = freshFloor + ofs;
  v.totalSharesCap = freshCap + ofs;
}

function decimal(raw: string): number {
  // "1 .642.29" -> 1642.29: the last group of two digits is the paise part.
  const digits = raw.replace(/\D/g, '');
  return Number(digits) / 100;
}

function readPairs(text: string, v: CorrectedValues): void {
  const nw = text.match(
    /Net\s*Worth[\s\S]{0,80}?31\s*(?:st)?\s*March\s*,?\s*(20\d\d)\s*is\s*(\d[\d ,.]*\.\d\d)\s*shall\s*be\s*read\s*as\s*(\d[\d ,.]*\.\d\d)/i
  );
  if (nw) v.netWorth = { fiscalYear: Number(nw[1]), old: decimal(nw[2]), new: decimal(nw[3]) };
  const holding = text.match(
    /Promoters\s*shall\s*be\s*read\s*as\s*(\d{1,2}\.\d\d)\s*%\s*instead\s*of\s*(\d{1,2}\.\d\d)/i
  );
  if (holding) v.promoterHoldingPost = { new: Number(holding[1]), old: Number(holding[2]) };
}

export function readNotice(
  pageTexts: readonly string[],
  price: { floor: number | null; cap: number | null } = { floor: null, cap: null }
): NoticeVerdict {
  const text = pageTexts.join('\n').replace(/\s+/g, ' ');
  const topics = new Set<CorrectionTopic>();
  const values: CorrectedValues = {};
  const cues = [...text.matchAll(CUE)];
  if (cues.length === 0) return { readable: false, topics: new Set(OFFER_TOPICS), values };

  for (const cue of cues) {
    const at = cue.index ?? 0;
    const around = text.slice(Math.max(0, at - WINDOW_BEFORE), at + WINDOW_AFTER);
    for (const [topic, words] of Object.entries(TOPIC_WORDS) as Array<[CorrectionTopic, RegExp]>) {
      if (words.test(around)) topics.add(topic);
    }
  }
  // "The number of Equity Shares ... remains as disclosed": only percentages changed (Eco Fuel).
  if (/number\s*of\s*equity\s*shares[^.]{0,80}remains?\s*(?:as\s*disclosed|unchanged)/i.test(text)) {
    topics.delete('offer_shares');
    topics.delete('market_maker');
    topics.delete('reservation_counts');
    return { readable: true, topics, values };
  }

  readTable(text, values);
  readFloorCapTable(text, price.floor, price.cap, values);
  readPairs(text, values);
  if (values.totalShares !== undefined || values.totalSharesCap !== undefined) topics.add('offer_shares');
  if (values.netWorth) topics.add('net_worth');
  if (values.promoterHoldingPost) topics.add('holding');
  const namesPostShares = /post[\s-]*(?:offer|issue)\s*(?:number\s*of\s*shares|market\s*capitali)/i.test(text);
  return { readable: true, topics, values, ...(namesPostShares && { namesPostShares }) };
}

/** The values a topic owns: a later notice touching it replaces or cancels them. */
const TOPIC_VALUES: Partial<Record<CorrectionTopic, ReadonlyArray<keyof CorrectedValues>>> = {
  offer_shares: [
    'totalShares',
    'freshSharesFloor',
    'freshSharesCap',
    'ofsShares',
    'totalSharesFloor',
    'totalSharesCap',
  ],
  market_maker: ['marketMakerShares'],
  reservation_counts: ['qibShares'],
  net_worth: ['netWorth'],
  holding: ['promoterHoldingPost'],
};

/** Values read together stand or fall together: two readings of one table are never mixed. */
const VALUE_UNITS: ReadonlyArray<ReadonlyArray<keyof CorrectedValues>> = [
  ['freshSharesFloor', 'freshSharesCap', 'ofsShares', 'totalSharesFloor', 'totalSharesCap'],
  ['totalShares', 'marketMakerShares', 'qibShares'],
  ['netWorth'],
  ['promoterHoldingPost'],
];

/** The proven values of notices of one date: a unit is taken only when every reading of it agrees. */
function agreedValues(sameDate: readonly NoticeVerdict[]): CorrectedValues {
  const out: CorrectedValues = {};
  for (const unit of VALUE_UNITS) {
    const readings = sameDate
      .filter((v) => unit.some((key) => v.values[key] !== undefined))
      .map((v) => Object.fromEntries(unit.flatMap((key) => (v.values[key] === undefined ? [] : [[key, v.values[key]]]))));
    if (new Set(readings.map((r) => JSON.stringify(r))).size === 1) Object.assign(out, readings[0]);
  }
  return out;
}

/**
 * Several notices on one IPO, oldest first: a later date wins field by field. Notices of one date (several
 * newspapers, or the pages of one) have no order among themselves, so the order they are read in changes
 * nothing: a reading that proves its values beats one that proves none, and two that disagree give none.
 */
export function combineVerdicts(
  oldestFirst: readonly NoticeVerdict[],
  dates?: ReadonlyArray<string | null>
): NoticeVerdict {
  const out: NoticeVerdict = { readable: true, topics: new Set(), values: {} };
  const groups = new Map<string | number | null, NoticeVerdict[]>();
  oldestFirst.forEach((v, i) => {
    const key = dates ? dates[i] : i;
    groups.set(key, [...(groups.get(key) ?? []), v]);
  });
  for (const group of groups.values()) {
    for (const v of group) {
      out.readable = out.readable && v.readable;
      for (const t of v.topics) {
        out.topics.add(t);
        // An earlier proven figure is superseded even when the later notice's own cannot be read.
        for (const key of TOPIC_VALUES[t] ?? []) delete out.values[key];
      }
      if (v.namesPostShares) out.namesPostShares = true;
    }
    Object.assign(out.values, agreedValues(group));
  }
  return out;
}
