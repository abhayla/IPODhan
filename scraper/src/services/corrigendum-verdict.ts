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

interface Reading {
  values: CorrectedValues;
  unread: Set<CountField>;
}

function take(r: Reading, field: CountField, value: number | undefined): void {
  if (value === undefined) r.unread.add(field);
  else r.values[field] = value;
}

const MARKET_MAKER = String.raw`Market\s*Maker\s*Reservation\s*Portion`;

/*
 * A table is read only in a layout seen in a real notice, row by row: label, number and unit together,
 * then proved by a second figure of the same notice. Any other layout changes nothing and is logged. A
 * new layout is added from a real notice, with that text as its test.
 */

/** Apar, Financial Express 16 Dec 2026: the sentence, the column heading, then one count per row. */
const APAR_CUE = /allocation\s*of\s*Equity\s*Shares\s*shall\s*be\s*read\s*as\s*follows\s*:/gi;
const APAR_HEADER = /No\.?\s*of\s*Equity\s*Shares\s*Percentage/i;
const PERCENT = String.raw`(\d{1,2}\.\d{1,2})\s*%\s*f?of`;
const APAR_ROWS = {
  marketMaker: { label: MARKET_MAKER, row: `${MARKET_MAKER}\\s*${COUNT}\\s*${PERCENT}\\s*the\\s*Total\\s*issue` },
  net: { label: String.raw`Net\s*I?ssue\s*to\s*Public`, row: String.raw`Net\s*I?ssue\s*to\s*Public\s*` + `${COUNT}\\s*${PERCENT}\\s*the\\s*post` },
  total: { label: String.raw`Total\s*I?ssue`, row: String.raw`Total\s*I?ssue\s*` + `${COUNT}(?!\\s*[.,]?\\s*\\d)` },
};

/** The one match of a row, or null. Every "label then number" in the table must be that whole row. */
function wholeRow(segment: string, { label, row }: { label: string; row: string }): { count: number; percent: number } | null {
  const labelled = [...segment.matchAll(new RegExp(`${label}\\s*(?=\\d)`, 'gi'))].length;
  const rows = [...segment.matchAll(new RegExp(row, 'gi'))];
  if (rows.length !== 1 || labelled !== 1) return null;
  const count = toCount(rows[0][1]);
  return count === undefined ? null : { count, percent: Number(rows[0][2] ?? 0) };
}

function readCountTable(segment: string, r: Reading): boolean {
  if (!APAR_HEADER.test(segment)) return false;
  const marketMaker = wholeRow(segment, APAR_ROWS.marketMaker);
  const net = wholeRow(segment, APAR_ROWS.net);
  const total = wholeRow(segment, APAR_ROWS.total);
  if (!marketMaker || !net || !total) return false;
  // Second proof: the parts add up, and the printed percentage of the issue ties.
  if (marketMaker.count + net.count !== total.count) return false;
  if (Math.abs((marketMaker.count / total.count) * 100 - marketMaker.percent) > 0.006) return false;
  take(r, 'totalSharesFloor', total.count);
  take(r, 'totalSharesCap', total.count);
  take(r, 'marketMakerShares', marketMaker.count);
  // Named in the table with nothing in it to prove a count, so a corrected one is awaited.
  if (/Post[\s-]*(?:I?ssue|Offer)\s*Number\s*of\s*(?:Equity\s*)?Shares/i.test(segment)) r.unread.add('sharesPostIssue');
  return true;
}

/** "The Market Maker Reservation Portion shall be read as" with no count readable after it (Harit). */
function readRedefinition(text: string, r: Reading): void {
  const re = new RegExp(`${MARKET_MAKER}\\W{0,3}sha[l1i]{2}\\s*(?:now\\s*)?be\\s*read\\s*as[\\s\\S]{0,40}?reserved\\s*portion\\s*\\w?of\\s*up\\s*to`, 'i');
  if (re.test(text) && r.values.marketMakerShares === undefined) r.unread.add('marketMakerShares');
}

function amountAfter(segment: string): number | undefined {
  const m = segment.match(/^[^0-9]{0,6}(\d[\d ,.]{0,10}?[.,] ?\d\d)(?!\d)/);
  if (!m) return undefined;
  const digits = m[1].replace(/\D/g, '');
  return digits.length > 2 ? Number(digits) / 100 : undefined;
}

/** InCred, Financial Express 9 Dec 2026: "At Floor Price / At Cap Price", a count and an amount for each. */
const FLOOR_CAP_HEADER = /At\s*Floor\s*Price[\s\S]{0,80}?At\s*Cap\s*Price/i;
const SHARE_UNIT = /No\.?\s*of\s*Equity\s*Shares/i;
function readFloorCapTable(text: string, floor: number | null, cap: number | null, r: Reading): boolean {
  if (!FLOOR_CAP_HEADER.test(text) || !SHARE_UNIT.test(text)) return false;
  // Words inside a row, or more cells than floor and cap, make it another layout.
  let otherLayout = false;
  // A row ends where the next one starts, so a cell of the next row can never stand in for a misread one.
  const row = (label: string, ends: string): Array<{ shares: number; after: string }> | null => {
    const occurrences = [...text.matchAll(new RegExp(label, 'gi'))];
    if (occurrences.length === 0) return null;
    return occurrences.flatMap((found) => {
      const rest = text.slice((found.index ?? 0) + found[0].length, (found.index ?? 0) + 160);
      const end = rest.search(new RegExp(ends, 'i'));
      const segment = end < 0 ? rest : rest.slice(0, end);
      const re = /(?<![\d.,])(\d{1,3} ?[ ,.]? ?\d{3} ?[ ,.]? ?\d{3}|\d{7,10})/g;
      const cells = [...segment.matchAll(re)];
      if (/[A-Za-z]/.test(segment) || cells.length > 2) otherLayout = true;
      return cells.map((m) => ({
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
  if (!fresh || !sale || otherLayout) return false;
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
  return true;
}

function decimal(raw: string): number {
  // "1 .642.29" -> 1642.29: the last group of two digits is the paise part.
  const digits = raw.replace(/\D/g, '');
  return Number(digits) / 100;
}

/** One printed figure with its grouping and a two-digit decimal part: "1 .642.29", "1 ,636.55". */
const FIGURE = String.raw`\d{1,3}(?: ?[ ,.] ?\d{2,3})*? ?\. ?\d\d`;
/** A figure from a neighbouring column right after it makes the pair unreadable. */
const NOTHING_GLUED = String.raw`(?!\d)(?!\s*[,.]?\s*\d)(?!\s*and\s*\d)`;

function readPairs(text: string, v: CorrectedValues): void {
  const nw = text.match(
    new RegExp(
      String.raw`Net\s*Worth[\s\S]{0,80}?31\s*(?:st)?\s*March\s*,?\s*(20\d\d)\s*is\s*(${FIGURE})\s*shall\s*be\s*read\s*as\s*(${FIGURE})` +
        NOTHING_GLUED,
      'i'
    )
  );
  if (nw) {
    const [old, next] = [decimal(nw[2]), decimal(nw[3])];
    if (Math.abs(next - old) <= old * NEAR) v.netWorth = { fiscalYear: Number(nw[1]), old, new: next };
  }
  const holding = text.match(
    /Promoters\s*shall\s*be\s*read\s*as\s*(\d{1,2}\.\d\d)\s*%\s*instead\s*of\s*(\d{1,2}\.\d\d)/i
  );
  if (holding) v.promoterHoldingPost = { new: Number(holding[1]), old: Number(holding[2]) };
}

/** The company a notice is about, with the share counts its older filing printed. */
export interface NoticeCompany {
  name: string;
  counts: Partial<Record<CountField, number>>;
}

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z]/g, '');
const GENERIC_WORDS = new Set(['limited', 'private', 'india', 'indian', 'industries', 'holdings', 'technologies', 'services', 'and', 'the']);
/** A corrected count stays close to the one filed; a neighbouring advertisement's does not. */
const NEAR = 0.1;

function namesCompany(page: string, name: string): boolean {
  const words = name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2);
  const distinct = words.filter((w) => !GENERIC_WORDS.has(w));
  return (distinct.length > 0 ? distinct : words).some((w) => squash(page).includes(w));
}

/** The page names the company, and every count that can be compared is near the filed one. None: no. */
function isOwnTable(page: string, read: Reading, company: NoticeCompany): boolean {
  if (!namesCompany(page, company.name)) return false;
  const compared = COUNT_FIELDS.flatMap((field) => {
    const n = read.values[field];
    const filed = company.counts[field];
    return n === undefined || filed === undefined ? [] : [Math.abs(n - filed) <= filed * NEAR];
  });
  return compared.length > 0 && compared.every(Boolean);
}

const TABLE_AFTER = 1500;

/**
 * A scanned newspaper page also carries other companies' advertisements, so a table is read only right
 * after a correction sentence, in a known layout. Tables read twice with different counts are unread.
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
    const layouts = [
      { cue: APAR_CUE, read: readCountTable },
      { cue: CUE, read: (segment: string, one: Reading) => readFloorCapTable(segment, price.floor, price.cap, one) },
    ];
    let known = false;
    for (const layout of layouts) {
      for (const cue of text.matchAll(layout.cue)) {
        const end = (cue.index ?? 0) + cue[0].length;
        const one: Reading = { values: {}, unread: new Set() };
        if (!layout.read(text.slice(end, end + TABLE_AFTER), one)) continue;
        known = true;
        if (company && !isOwnTable(text, one, company)) {
          unclear = true;
          continue;
        }
        readings.push(one);
      }
    }
    // A share table in a layout we do not know is left for a person to check.
    if (!known && /(?:Market\s*Maker\s*Reservation\s*Portion|Fresh\s*Issue)\s*\d/i.test(text)) unclear = true;
  }
  // A table never writes a new share count (coordinator, 26 Dec 2026): four reviews each found text that
  // slipped a wrong number through. A count the table changes is awaited; the filed one, repeated, stands.
  for (const field of COUNT_FIELDS) {
    const seen = new Set(readings.flatMap((x) => (x.values[field] === undefined ? [] : [x.values[field]!])));
    const named = readings.some((x) => x.unread.has(field));
    if (seen.size === 1 && !named && seen.has(company?.counts[field] as number)) r.values[field] = [...seen][0];
    else if (seen.size > 0 || named) r.unread.add(field);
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
  // Awaiting a cell is a write too: only for a page that names the company and a figure the filing printed.
  const namesUs = (page: string) => !company || (company.counts.marketMakerShares !== undefined && namesCompany(page, company.name));
  readRedefinition(pageTexts.filter(namesUs).join(' ').replace(/\s+/g, ' '), r);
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
  // A figure one notice repeats and another changes is awaited.
  const set = (key: keyof CorrectedValues, readings: Set<string>, changed: boolean) => {
    if (readings.size === 1 && !changed) {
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
      set(key, readings, names(group, key));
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
      set(key, readings, names(group, key));
      continue;
    }
    const dated = out.values[key] === undefined ? undefined : JSON.stringify(out.values[key]);
    if (dated === undefined || names(group, key) || (readings.size > 0 && !(readings.size === 1 && readings.has(dated)))) {
      delete out.values[key];
      out.unread.add(key as CountField);
    }
  }
  return out;
}
