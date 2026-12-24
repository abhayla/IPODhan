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
  | 'reservation_split'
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
  'reservation_split',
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
  /** The reservation limits, only when the notice prints all three. */
  allocationPct?: AllocationPct;
  /** Limits the notice says are replaced, for the categories it prints as old and new. */
  supersededPct?: Partial<AllocationPct>;
  /** As printed, in the notice's own unit; the caller matches the old figure to find the unit. */
  netWorth?: { fiscalYear: number; old: number; new: number };
  promoterHoldingPost?: { old: number; new: number };
}

export interface AllocationPct {
  qib: number;
  nii: number;
  retail: number;
}

const PCT = String.raw`(\d{1,3}(?:\.\d{1,2})?)\s*%`;
const CATEGORY: ReadonlyArray<[key: keyof AllocationPct, label: string]> = [
  ['qib', String.raw`QIB\s*(?:Portion|Category)`],
  ['nii', String.raw`Non[\s-]*Institutional\s*(?:Bidders?|Investors?)?\s*Portion`],
  ['retail', String.raw`(?:Individual|Retail)\s*(?:Individual\s*)?(?:Bidders?|Investors?)?\s*Portion`],
];
const LIMIT = String.raw`Not\s*(?:more|less)\s*than\s*`;
/** "it should be read as: not more than 50% ... QIBs, not less than 15% ... and not less than 35% ... Individual" */
const READ_AS_SPLIT = new RegExp(
  String.raw`read\s*as\s*:?\s*not\s*more\s*than\s*${PCT}[^%]{0,60}?QIBs?[^%]{0,20}?not\s*less\s*than\s*${PCT}[^%]{0,60}?Non[\s-]*Institutional[^%]{0,30}?not\s*less\s*than\s*${PCT}[^%]{0,60}?(?:Individual|Retail)`,
  'i'
);

/** SEBI's two shapes (Reg 6(1) and 6(2)); a set inside neither was misread. */
const possibleSplit = ({ qib, nii, retail }: AllocationPct): boolean =>
  (qib <= 50 && nii >= 15 && retail >= 35) || (qib >= 75 && nii <= 15 && retail <= 10);

/** Every dash as "-", every space run as one space, no invisible hyphens: notices print all kinds. */
const plain = (text: string): string =>
  text.replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ');

// The reader glues words ("QIBPortion"), so no pattern here needs a word boundary, and a plural matches
// its singular. Short forms stay case-sensitive: lower-case "nib" sits inside ordinary words.
const RESERVATION_WORDS = [
  /Q\.?I\.?B|NII|NIB|RII|RIB|HNI/g,
  /qualified\s*institution|non\s*-?\s*institution|retail|individual\s*-?\s*(?:investor|bidder|applicant|portion|category)|anchor|market\s*-?\s*maker|reg(?:ulation|\.)\s*(?:6|229|253)\s*\(/gi,
];
// A percentage, or a share count with or without the word "shares". A rupee amount and a bare year are neither.
const FIGURE =
  /%|per\s*cent|(?<!(?:\u20B9|Rs\.?|INR)\s?[\d,. ]*)(?<![\d,.])(?:\d{1,3}(?:[ ,.]{1,2}\d{2,3})*[ ,.]{1,2}\d{3}|(?!(?:19|20)\d\d(?!\d))\d{4,})(?!\d)/i;
const NEAR = 120;

/**
 * Is there a passage on the reservation: a category (or the regulation behind the split) beside a
 * percentage or share count, or named in a substitution block? Wording is not matched further: whether
 * such a passage changes the limits cannot be told from text alone, so it holds them (fail safe).
 */
export function reservationPassage(text: string): boolean {
  const flat = plain(text);
  return RESERVATION_WORDS.some((words) =>
    [...flat.matchAll(words)].some(
      (m) =>
        FIGURE.test(flat.slice(Math.max(0, m.index - NEAR), m.index + m[0].length + NEAR)) ||
        /substitut/i.test(flat.slice(Math.max(0, m.index - 300), m.index + 300))
    )
  );
}

/** The reservation limits the notice prints as changed. A new set is returned only when printed whole. */
export function readSplit(text: string): { changed: boolean; split?: AllocationPct; superseded: Partial<AllocationPct> } {
  const superseded: Partial<AllocationPct> = {};
  const next: Partial<AllocationPct> = {};
  for (const [key, label] of CATEGORY) {
    const pair = new RegExp(
      `${label}\\s*:?\\s*${LIMIT}${PCT}[^%]{0,160}?${label}\\s*:?\\s*${LIMIT}${PCT}`,
      'i'
    ).exec(text);
    if (pair && Number(pair[1]) !== Number(pair[2])) {
      superseded[key] = Number(pair[1]);
      next[key] = Number(pair[2]);
    }
  }
  const sentence = READ_AS_SPLIT.exec(text);
  if (Object.keys(superseded).length === 0 && !sentence) return { changed: false, superseded };
  const split = sentence
    ? { qib: Number(sentence[1]), nii: Number(sentence[2]), retail: Number(sentence[3]) }
    : next.qib !== undefined && next.nii !== undefined && next.retail !== undefined
      ? (next as AllocationPct)
      : undefined;
  // The sentence and the pairs must agree.
  const agrees = split && CATEGORY.every(([key]) => next[key] === undefined || next[key] === split[key]);
  return { changed: true, superseded, ...(split && agrees && possibleSplit(split) && { split }) };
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

const TOPIC_WORDS: Record<Exclude<CorrectionTopic, 'reservation_split'>, RegExp> = {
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
  const row = (label: string): Array<{ shares: number; after: string }> => {
    const at = text.search(new RegExp(label, 'i'));
    if (at < 0) return [];
    const segment = text.slice(at, at + 160).replace(new RegExp(label, 'i'), '');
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

  const fresh = row(String.raw`Fresh\s*Issue(?=\s*\d)`);
  const sale = row(String.raw`Offer\s*For\s*Sale(?=\s*\d)`);
  const freshFloor = proven(fresh, floor);
  const freshCap = proven(fresh, cap);
  const ofs = proven(sale, floor) ?? proven(sale, cap);
  if (freshFloor === undefined || freshCap === undefined || ofs === undefined) return;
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
  const text = plain(pageTexts.join('\n'));
  const topics = new Set<CorrectionTopic>();
  const values: CorrectedValues = {};
  const cues = [...text.matchAll(CUE)];
  const limits = readSplit(text);
  const holdsSplit = limits.changed || reservationPassage(text);
  if (holdsSplit) {
    values.supersededPct = limits.superseded;
    if (limits.split) values.allocationPct = limits.split;
  }
  if (cues.length === 0) return { readable: false, topics: new Set(OFFER_TOPICS), values };

  for (const cue of cues) {
    const at = cue.index ?? 0;
    const around = text.slice(Math.max(0, at - WINDOW_BEFORE), at + WINDOW_AFTER);
    for (const [topic, words] of Object.entries(TOPIC_WORDS) as Array<[CorrectionTopic, RegExp]>) {
      if (words.test(around)) topics.add(topic);
    }
  }
  if (holdsSplit) topics.add('reservation_split');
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
  // What an earlier notice replaced stays replaced, even if a later one cannot be read.
  reservation_split: ['allocationPct'],
  net_worth: ['netWorth'],
  holding: ['promoterHoldingPost'],
};

/** Several notices on one IPO: oldest first in, so the later one wins field by field. */
export function combineVerdicts(oldestFirst: readonly NoticeVerdict[]): NoticeVerdict {
  const out: NoticeVerdict = { readable: true, topics: new Set(), values: {} };
  for (const v of oldestFirst) {
    out.readable = out.readable && v.readable;
    for (const t of v.topics) {
      out.topics.add(t);
      // An earlier proven figure is superseded even when the later notice's own cannot be read.
      for (const key of TOPIC_VALUES[t] ?? []) delete out.values[key];
    }
    Object.assign(out.values, v.values);
    if (v.namesPostShares) out.namesPostShares = true;
  }
  return out;
}
