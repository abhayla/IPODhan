/**
 * What one correction notice (corrigendum) changes (OD-339, amending OD-90).
 *
 * Pure: page text in, verdict out. Scanned newspaper pages come out with neighbouring columns mixed and
 * characters dropped, so a figure is taken only when the notice itself prints it for a field it names:
 *  1. an old and a new value ("73.65% instead of 73.71%"), applied only over the old one;
 *  2. one new value under the field's own words or table heading. Arithmetic only CHECKS such a reading
 *     (parts add to the total, shares x price gives the printed amount); no figure is worked out;
 *  3. a field the notice plainly corrects whose new value cannot be read is `unread`: shown as awaited.
 * A TOPIC is "touched" when a correction sentence sits near its words. A touched topic holds NEW writes
 * from the older filing; on its own it changes no stored figure.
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

export interface ValuePair {
  old: number;
  new: number;
}

/** Share counts a notice can correct. `sharesPostIssue` is the count at the cap price. */
export const COUNT_FIELDS = [
  'totalSharesFloor',
  'totalSharesCap',
  'freshSharesFloor',
  'freshSharesCap',
  'ofsShares',
  'marketMakerShares',
  'sharesPostIssue',
] as const;
export type CountField = (typeof COUNT_FIELDS)[number];

export interface CorrectedValues extends Partial<Record<CountField, number>> {
  /** As printed, in the notice's own unit; the caller matches the old figure to find the unit. */
  netWorth?: ValuePair & { fiscalYear: number };
  promoterHoldingPost?: ValuePair;
}

export interface NoticeVerdict {
  readable: boolean;
  topics: Set<CorrectionTopic>;
  values: CorrectedValues;
  unread: Set<CountField>;
  /** A table was left alone because it may belong to another company on the same page. */
  unclearTable?: boolean;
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

/** What may stand between two cells of one row: punctuation, "Equity Shares" and a percentage. */
const NEXT_CELL = String.raw`^[^0-9A-Za-z]{0,8}(?:(?:Equity\s*)?Shares[^0-9A-Za-z]{0,8})?(?:\d{1,2}\.\d{1,2}\s*%[^0-9A-Za-z]{0,8})?`;

/** Every count of every row carrying this label, so a second column (old beside new) is seen. */
function allCounts(text: string, label: string, gap = 12): number[] {
  const first = new RegExp(`${label}[^0-9]{0,${gap}}?${COUNT}`, 'gi');
  const next = new RegExp(`${NEXT_CELL}${COUNT}`, 'i');
  return [...text.matchAll(first)].flatMap((m) => {
    const cells = [m[1]];
    let rest = text.slice((m.index ?? 0) + m[0].length);
    for (let cell = next.exec(rest); cell; cell = next.exec(rest)) {
      cells.push(cell[1]);
      rest = rest.slice(cell[0].length);
    }
    return cells.map(toCount).filter((n): n is number => n !== undefined);
  });
}

interface Reading {
  values: CorrectedValues;
  unread: Set<CountField>;
}

function take(r: Reading, field: CountField, value: number | undefined): void {
  if (value === undefined) r.unread.add(field);
  else r.values[field] = value;
}

const MARKET_MAKER = String.raw`Market\s*Maker\s*Reservation\s*Portion`;
const TOTAL_ROW = String.raw`Total\s*I?ssue(?!\s*(?:Size\s*)?\d*%)`;

/** A one-column corrected table: "Market Maker Reservation Portion 1,26,400 ... Total Issue 25,07,200". */
function readTable(text: string, r: Reading): void {
  const marketMaker = [...new Set(allCounts(text, MARKET_MAKER))];
  const net = allCounts(text, String.raw`Net\s*I?ssue\s*to\s*(?:the\s*)?Public`);
  const total = [...new Set(allCounts(text, TOTAL_ROW))];
  if (marketMaker.length === 0 || total.length === 0) return;
  // One count per row (old beside new is not told apart), and the rows must add up.
  const found =
    marketMaker.length === 1 && total.length === 1 && net.includes(total[0] - marketMaker[0])
      ? { t: total[0], m: marketMaker[0] }
      : undefined;
  take(r, 'totalSharesFloor', found?.t);
  take(r, 'totalSharesCap', found?.t);
  take(r, 'marketMakerShares', found?.m);
  // The count after the offer has no exact check inside such a table (a misread digit passes a printed
  // percentage), so a corrected one is awaited.
  if (/Post[\s-]*(?:I?ssue|Offer)\s*Number\s*of\s*(?:Equity\s*)?Shares/i.test(text)) r.unread.add('sharesPostIssue');
}

/** "The Market Maker Reservation Portion shall be read as" with no count readable after it (Harit). */
function readRedefinition(text: string, r: Reading): void {
  const re = new RegExp(`${MARKET_MAKER}\\W{0,3}sha[l1i]{2}\\s*(?:now\\s*)?be\\s*read\\s*as`, 'i');
  if (re.test(text) && r.values.marketMakerShares === undefined) r.unread.add('marketMakerShares');
}

function amountAfter(segment: string): number | undefined {
  const m = segment.match(/^[^0-9]{0,6}(\d[\d ,.]{0,10}?[.,] ?\d\d)(?!\d)/);
  if (!m) return undefined;
  const digits = m[1].replace(/\D/g, '');
  return digits.length > 2 ? Number(digits) / 100 : undefined;
}

/** The "Fresh issue / Offer for sale at floor and cap" table of a main-board notice. */
function readFloorCapTable(text: string, floor: number | null, cap: number | null, r: Reading): void {
  // A row ends where the next one starts, so a cell of the next row can never stand in for a misread one.
  const row = (label: string, ends: string): Array<{ shares: number; after: string }> | null => {
    const occurrences = [...text.matchAll(new RegExp(label, 'gi'))];
    if (occurrences.length === 0) return null;
    return occurrences.flatMap((found) => {
      const rest = text.slice((found.index ?? 0) + found[0].length, (found.index ?? 0) + 160);
      const end = rest.search(new RegExp(ends, 'i'));
      const segment = end < 0 ? rest : rest.slice(0, end);
      const re = /(?<![\d.,])(\d{1,3} ?[ ,.]? ?\d{3} ?[ ,.]? ?\d{3}|\d{7,10})/g;
      return [...segment.matchAll(re)].map((m) => ({
        shares: toCount(m[1]) as number,
        after: segment.slice((m.index ?? 0) + m[0].length),
      }));
    });
  };
  // shares x price must give the printed amount in millions; an employee discount moves it by < 0.5%.
  // Two different counts that both pass (an old and a revised cell) are not told apart: neither is taken.
  const proven = (cells: Array<{ shares: number; after: string }> | null, price: number | null) => {
    const passing = new Set(
      (cells ?? []).flatMap((c) => {
        const millions = amountAfter(c.after);
        const ok = price !== null && millions !== undefined && Math.abs((c.shares * price) / 1e6 - millions) <= millions * 0.005;
        return ok ? [c.shares] : [];
      })
    );
    return passing.size === 1 ? [...passing][0] : undefined;
  };

  const fresh = row(String.raw`Fresh\s*Issue(?=\s*\d)`, String.raw`Offer\s*For\s*Sale|Total`);
  const sale = row(String.raw`Offer\s*For\s*Sale(?=\s*\d)`, 'Total');
  const total = row(String.raw`Total\s*(?:Offer|Issue)\s*Size(?=\s*\d)`, 'Post');
  const post = row(String.raw`Post[\s-]*(?:Offer|Issue)\s*market\s*capitali[sz]ation(?:\s*of\s*the\s*Company)?(?=\s*\d)`, String.raw`Consider|BID`);
  if (!fresh || !sale) return;
  const freshFloor = proven(fresh, floor);
  const freshCap = proven(fresh, cap);
  const saleFloor = proven(sale, floor);
  const saleCap = proven(sale, cap);
  const totalFloor = proven(total, floor);
  const totalCap = proven(total, cap);
  const postFloor = proven(post, floor);
  const postCap = proven(post, cap);
  const ofs = saleFloor ?? saleCap;

  // The amount check lets a one-digit misread through (0.5%, for the employee discount), so a count of the
  // floor or cap column is certain only when an EXACT relation of the table holds for it too.
  const differs = (...all: Array<number | undefined>): boolean => new Set(all.filter((n) => n !== undefined)).size > 1;
  const sum = (a?: number, b?: number): number | undefined => (a === undefined || b === undefined ? undefined : a + b);
  const less = (a?: number, b?: number): number | undefined => (a === undefined || b === undefined ? undefined : a - b);
  const heldFloor = less(postFloor, freshFloor);
  const heldCap = less(postCap, freshCap);
  const broken =
    differs(saleFloor, saleCap) ||
    differs(totalFloor, sum(freshFloor, ofs)) ||
    differs(totalCap, sum(freshCap, ofs)) ||
    // Shares held before the offer are one number at either price.
    differs(heldFloor, heldCap);
  const heldAgrees = !broken && heldFloor !== undefined && heldFloor === heldCap;
  const atFloor = !broken && (heldAgrees || (totalFloor !== undefined && totalFloor === sum(freshFloor, ofs)));
  const atCap = !broken && (heldAgrees || (totalCap !== undefined && totalCap === sum(freshCap, ofs)));
  take(r, 'freshSharesFloor', atFloor ? freshFloor : undefined);
  take(r, 'freshSharesCap', atCap ? freshCap : undefined);
  // One offer-for-sale count printed in both columns is its own check.
  take(r, 'ofsShares', !broken && (atFloor || atCap || saleFloor === saleCap) ? ofs : undefined);
  if (total) {
    take(r, 'totalSharesFloor', atFloor ? totalFloor : undefined);
    take(r, 'totalSharesCap', atCap ? totalCap : undefined);
  }
  if (post) take(r, 'sharesPostIssue', heldAgrees ? postCap : undefined);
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

/** What a correction sentence must be about for the table after it to be the corrected offer table. */
const TABLE_SUBJECT =
  /allocation\s*of\s*(?:the\s*)?Equity\s*Shares|Fresh\s*(?:Offer|Issue)|Offer\s*for\s*Sale|Total\s*(?:Offer|Issue)\s*Size|Market\s*Maker\s*Reservation/i;
const SUBJECT_BEFORE = 220;
const TABLE_AFTER = 1500;

/** What we hold for the company a notice is about. */
export interface NoticeCompany {
  name: string;
  counts: Partial<Record<CountField, number>>;
}

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z]/g, '');
const GENERIC_WORDS = new Set(['limited', 'private', 'india', 'indian', 'industries', 'holdings', 'technologies', 'services', 'and', 'the']);
/** A corrected count stays close to the one filed; a neighbouring advertisement's does not. */
const NEAR = 0.1;

/**
 * Is this table plainly this company's? The page names the company, and the table's counts are near the
 * ones we hold. OCR mixes the columns of a newspaper page, so names between the rows prove nothing.
 */
function isOwnTable(page: string, segment: string, read: Reading, company: NoticeCompany): boolean {
  const words = company.name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2);
  const distinct = words.filter((w) => !GENERIC_WORDS.has(w));
  const ours = distinct.length > 0 ? distinct : words;
  if (!ours.some((w) => squash(page).includes(w))) return false;
  const near = (n: number, held: number): boolean => Math.abs(n - held) <= held * NEAR;
  const rows: Array<[string, number | undefined]> = [
    [MARKET_MAKER, company.counts.marketMakerShares],
    [TOTAL_ROW, company.counts.totalSharesCap],
  ];
  const rowsAgree = rows.every(([label, held]) => {
    const found = held === undefined ? [] : allCounts(segment, label);
    return found.length === 0 || found.some((n) => near(n, held!));
  });
  return (
    rowsAgree &&
    COUNT_FIELDS.every((field) => {
      const n = read.values[field];
      const held = company.counts[field];
      return n === undefined || held === undefined || near(n, held);
    })
  );
}

/**
 * A scanned newspaper page also carries other companies' advertisements and repeats of unchanged tables,
 * so a table is read only where this page's own correction sentence introduces it. Tables introduced
 * twice with different counts are unread.
 */
function readTables(
  pages: readonly string[],
  price: { floor: number | null; cap: number | null },
  r: Reading,
  company?: NoticeCompany
): boolean {
  let unclear = false;
  const readings: Reading[] = [];
  for (const page of pages) {
    const text = page.replace(/\s+/g, ' ');
    for (const cue of text.matchAll(CUE)) {
      // "NEW table instead of OLD table": what follows these words is the old one.
      if (/^instead/i.test(cue[0])) continue;
      const at = cue.index ?? 0;
      const end = at + cue[0].length;
      if (!TABLE_SUBJECT.test(text.slice(Math.max(0, at - SUBJECT_BEFORE), end))) continue;
      const segment = text.slice(end, end + TABLE_AFTER);
      const one: Reading = { values: {}, unread: new Set() };
      readTable(segment, one);
      readFloorCapTable(segment, price.floor, price.cap, one);
      const found = Object.keys(one.values).length > 0 || one.unread.size > 0;
      if (found && company && !isOwnTable(text, segment, one, company)) {
        unclear = true;
        continue;
      }
      readings.push(one);
    }
  }
  for (const field of COUNT_FIELDS) {
    const seen = new Set(readings.flatMap((x) => (x.values[field] === undefined ? [] : [x.values[field]!])));
    if (seen.size === 1) r.values[field] = [...seen][0];
    else if (seen.size > 1 || readings.some((x) => x.unread.has(field))) r.unread.add(field);
  }
  return unclear;
}

export function readNotice(
  pageTexts: readonly string[],
  price: { floor: number | null; cap: number | null } = { floor: null, cap: null },
  company?: NoticeCompany
): NoticeVerdict {
  const text = pageTexts.join('\n').replace(/\s+/g, ' ');
  const topics = new Set<CorrectionTopic>();
  const r: Reading = { values: {}, unread: new Set() };
  const cues = [...text.matchAll(CUE)];
  if (cues.length === 0) return { readable: false, topics: new Set(OFFER_TOPICS), ...r };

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
    return { readable: true, topics, ...r };
  }

  const unclearTable = readTables(pageTexts, price, r, company);
  readRedefinition(text, r);
  readPairs(text, r.values);
  if (r.values.totalSharesCap !== undefined) topics.add('offer_shares');
  if (r.values.netWorth) topics.add('net_worth');
  if (r.values.promoterHoldingPost) topics.add('holding');
  return { readable: true, topics, ...r, ...(unclearTable && { unclearTable }) };
}

/** The values a topic owns: a later notice touching it replaces or cancels them. */
const TOPIC_VALUES: Partial<Record<CorrectionTopic, ReadonlyArray<keyof CorrectedValues>>> = {
  offer_shares: [
    'totalSharesFloor',
    'totalSharesCap',
    'freshSharesFloor',
    'freshSharesCap',
    'ofsShares',
    'sharesPostIssue',
  ],
  market_maker: ['marketMakerShares'],
  net_worth: ['netWorth'],
  holding: ['promoterHoldingPost'],
};

const VALUE_KEYS: ReadonlyArray<keyof CorrectedValues> = [...COUNT_FIELDS, 'netWorth', 'promoterHoldingPost'];

/**
 * Several notices on one IPO, oldest first: a later date wins field by field. Notices of one date (several
 * newspapers, or the pages of one) have no order among themselves, so the order they are read in changes
 * nothing: a clean reading beats a garbled one, and two that disagree leave the figure unread.
 */
/**
 * Dated notices apply in date order. A notice with no date of its own never outranks a dated one: it is
 * older when it was stored before that date, else the order is unknown and a different figure is awaited.
 */
export function combineVerdicts(
  oldestFirst: readonly NoticeVerdict[],
  dates?: ReadonlyArray<string | null>,
  storedOn?: ReadonlyArray<string | null>
): NoticeVerdict {
  const out: NoticeVerdict = { readable: true, topics: new Set(), values: {}, unread: new Set() };
  const groups = new Map<string | number, NoticeVerdict[]>();
  const undated: Array<{ v: NoticeVerdict; storedOn: string | null }> = [];
  oldestFirst.forEach((v, i) => {
    out.readable = out.readable && v.readable;
    if (v.unclearTable) out.unclearTable = true;
    const key = dates ? dates[i] : i;
    if (key === null) undated.push({ v, storedOn: storedOn?.[i] ?? null });
    else groups.set(key, [...(groups.get(key) ?? []), v]);
  });
  const setOn = new Map<keyof CorrectedValues, string | number>();
  const readingsOf = (group: readonly NoticeVerdict[], key: keyof CorrectedValues) =>
    new Set(group.flatMap((v) => (v.values[key] === undefined ? [] : [JSON.stringify(v.values[key])])));
  const names = (group: readonly NoticeVerdict[], key: keyof CorrectedValues) =>
    group.some((v) => v.unread.has(key as CountField));
  const set = (key: keyof CorrectedValues, readings: Set<string>) => {
    if (readings.size === 1) {
      Object.assign(out.values, { [key]: JSON.parse([...readings][0]) });
      out.unread.delete(key as CountField);
    } else {
      delete out.values[key];
      out.unread.add(key as CountField);
    }
  };
  const ordered = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [date, group] of ordered) {
    for (const v of group) {
      for (const t of v.topics) {
        out.topics.add(t);
        // An earlier figure is superseded even when the later notice's own cannot be read.
        for (const key of TOPIC_VALUES[t] ?? []) delete out.values[key];
      }
    }
    for (const key of VALUE_KEYS) {
      const readings = readingsOf(group, key);
      if (readings.size === 0 && !names(group, key)) continue;
      set(key, readings);
      setOn.set(key, date);
    }
  }
  for (const u of undated) for (const t of u.v.topics) out.topics.add(t);
  for (const key of VALUE_KEYS) {
    const since = setOn.get(key);
    // Stored before the dated notice that set this figure: certainly older, so it has no say.
    const group = undated
      .filter((u) => !(typeof since === 'string' && u.storedOn !== null && u.storedOn < since))
      .map((u) => u.v);
    const readings = readingsOf(group, key);
    if (readings.size === 0 && !names(group, key)) continue;
    if (since === undefined) {
      set(key, readings);
      continue;
    }
    const dated = out.values[key] === undefined ? undefined : JSON.stringify(out.values[key]);
    if (dated === undefined || (readings.size > 0 && !(readings.size === 1 && readings.has(dated)))) {
      delete out.values[key];
      out.unread.add(key as CountField);
    }
  }
  return out;
}
