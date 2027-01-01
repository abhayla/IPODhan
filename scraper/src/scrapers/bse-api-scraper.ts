/**
 * BSE IPO scraper — JSON API edition.
 *
 * BSE migrated publicissue.html and the IPO detail pages to a JS SPA, breaking
 * the Puppeteer list scraper and the `td.TTRow_left` HTML detail parser. This
 * module sources data from BSE's JSON API instead (the SPA's own backend):
 *   - list:   GET /BseIndiaAPI/api/IPO_HomePageDetail/w   (current board)
 *   - detail: GET /BseIndiaAPI/api/GetMkt_ISSUE_BBS_IPO/w?IPO_NO=<n>  (core fields)
 *
 * Discovered from the SPA bundle: `type=='IPO' → GetMkt_ISSUE_BBS_IPO/w?IPO_NO=`.
 * Headers MUST include Origin/Referer https://www.bseindia.com or BSE 403s.
 */

import { validateFieldRules } from '@ipodhan/shared/write-path';
import { normalizeSourceKeyValue } from '@ipodhan/shared/repositories';
import { foldCompanyIdentity } from '@ipodhan/shared/utils/company-identity-fold';
import { isNothingRead } from '@ipodhan/shared/utils/subscription-book';
import logger from '../utils/logger.js';
import { retryWithExponentialBackoff } from '../utils/scraper-utils.js';
import { parseBseParties } from '../services/bse-party-parser.js';
import type { ScrapedIPO, ScrapedSubscription } from '../utils/validators.js';
import { istDateIso } from '../scheduler/due-step-cycle.js';
import { parseDdMmmYyyy, parseIsoDatePrefix, parseIstMdyToUtcIso } from '../utils/date-string-parsing.js';
import { reportUnreadBseNotice } from '../services/unread-pull-notice.js';
import { bseFetch } from './nse-host-guard.js';

const BSE_API_BASE = 'https://api.bseindia.com/BseIndiaAPI/api/';
const BSE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Origin: 'https://www.bseindia.com',
  Referer: 'https://www.bseindia.com/',
  Accept: 'application/json',
};

export interface BSEListRow {
  Scrip_name: string;
  Start_Dt: string; // "2026-06-11T00:00:00"
  End_Dt: string;
  Status: string; // L / etc.
  IR_flag: string; // "IPO" for genuine IPOs (others are corporate actions, PR #23)
  IR_FLAG_FULL: string; // "Book Building"
  IPO_NO: number;
  Scrip_cd: number;
}

export interface BSEDetailRow {
  IPO_NO: string;
  ScripCode: string;
  ScripName: string;
  Symbol: string;
  Issue_Period: string;
  Issue_Size_No_of_shares: string;
  Price_Band: string; // "120.00-127.00"
  Face_Value: string; // "10.00"
  Market_Lot: string; // "1000"
  Minimum_Bid_Quantity?: string;
  Registrar?: string;
  Book_Running_Lead_Manager?: string;
  Co_Book_Running_Lead_Manager?: string;
  // I4 / W-41: BSE's only free-text channel for "this issue was pulled". All
  // three are empty on a healthy issue (verified live 2026-09-02, IPO_NO 7922).
  Notes?: string;
  Remarks?: string;
  Public_Notices?: string;
  [k: string]: unknown;
}

/** A category row from Pubissues_GetBkbldgCatdem_ng/w (bid demand by category). */
export interface BSESubscriptionRow {
  SRNo: string; // "1" QIB / "2" NII / "3" Retail / "4" Employee / "" Total / "Sr.No." header
  col2: string; // category label
  col5: string; // "No. of times of total meant for the category" (subscription multiple)
  Scripname?: string;
  Maxdt?: string; // "6/15/2026 4:59:06 PM"
  [k: string]: unknown;
}

export interface BSEApiScrapeResult {
  ipos: ScrapedIPO[];
  subscriptions: ScrapedSubscription[];
  errors: string[];
}

/**
 * "120.00-127.00" -> {min:120,max:127}; "95.00" -> {} (T-308: a lone price is
 * NOT a real book-built band -- writing it into both min and max silently
 * collapses a previously-published band once BSE's API stops returning the
 * range at close/listing) unless the caller says the issue is FIXED-PRICE, in
 * which case min = max = that price; ""/"-" -> {}.
 *
 * A band printed high-to-low is refused with its reason, never turned round
 * (requirement 4.3): the shared field rules judge it, not a second rule here.
 * A thousands comma (western or Indian grouping) never cuts a number.
 */
export function parsePriceBand(
  band: string,
  opts: { fixedPrice?: boolean } = {},
): { min?: number; max?: number; refused?: string } {
  if (!band) return {};
  const parts = band
    .replace(/(?<=\d),(?=(?:\d\d,)*\d{3}(?!\d))/g, '')
    .split('-')
    .map((p) => parseFloat(p.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  // A FIXED-PRICE issue (BSE board `IR_FLAG_FULL` = "Fixed Price") has no band:
  // its one price is min = max. The flag is BSE's own label, not inferred from
  // the shape of the price, so T-308 (book-built lone price) stays closed.
  if (opts.fixedPrice && parts.length === 1) return { min: parts[0], max: parts[0] };
  if (parts.length !== 2) return {};
  const [min, max] = parts;
  const fault = validateFieldRules({ priceMin: min, priceMax: max }, { segment: null, limits: [], today: istDateIso(new Date()) })
    .find((i) => i.code === 'BAND_MAX_BELOW_MIN');
  return fault ? { refused: `${fault.code}: ${fault.message}` } : { min, max };
}

/** Every path that uses a BSE record's band reads it here, so no refusal is dropped without a log line. */
export function readBsePriceBand(
  detail: BSEDetailRow,
  job: 'scrape' | 'live-dates' | 'pull-notice',
  companyName: string,
  opts: { fixedPrice?: boolean } = {},
): ReturnType<typeof parsePriceBand> {
  const band = parsePriceBand(detail.Price_Band || '', opts);
  if (band.refused) {
    logger.warn({ job, ipoNo: detail.IPO_NO, companyName, priceBand: detail.Price_Band, reason: band.refused }, 'BSE price band refused, not saved');
  }
  return band;
}

/** "2026-06-11T00:00:00" → "2026-06-11"; blank, unreadable or impossible → null, never another day. */
export function parseBSEDate(s: string): string | null {
  return s ? parseIsoDatePrefix(s) : null;
}

/**
 * Registrar NAME only, capped to the column width.
 *
 * T-403 RC1: the packed-entity format (`Name^address|...|email|contact`, with a
 * literal `#` between MULTIPLE parties) is now parsed in ONE place --
 * `services/bse-party-parser.ts`. The local `cleanBSEEntityName` this used to
 * call split on `^`/`|` but never on `#`, so any field carrying more than one
 * party silently lost every party after the first.
 */
export function parseBSERegistrar(raw?: string): string | null {
  if (!raw) return null;
  const name = parseBseParties({ Registrar: raw }).registrar;
  if (!name) return null;
  return name.length > 100 ? name.slice(0, 100).trim() : name;
}

/**
 * Every lead manager: the BRLM followed by ALL co-BRLMs, in payload order.
 *
 * T-403 RC1 (matrix F17). BSE packs co-managers as
 * `A^...|a@x.com#B^...|b@x.com` -- `#`-separated. The previous implementation
 * stripped the `^` tail FIRST and then split the remainder on `,;/`, so the `#`
 * and everything after it stayed inside the discarded tail: Skyways' three
 * managers (Holani + Shannon + Dolat Finserv) came back as two. Delegating to
 * `parseBseParties` splits on `#` before `^`, fixing every consumer at once.
 */
export function parseLeadManagers(brlm?: string, co?: string): string[] {
  // T2: the legacy secondary split on `,;/` is GONE. `#` is the separator BSE
  // actually uses (verified live on the Skyways payload), and splitting again on
  // punctuation fragments legitimate names — 'Nuvama Wealth Management, Limited'
  // or a firm with a slash in its style would become two managers, silently
  // inflating the count the nightly m_brlm_count check compares against.
  return parseBseParties({
    Book_Running_Lead_Manager: brlm ?? null,
    Co_Book_Running_Lead_Manager: co ?? null,
  }).leadManagers;
}

/**
 * Issue size in RUPEES = shares x floor-of-band price; 0 if either missing.
 *
 * W-109 (round-8, Glass Wall Systems): the exchange's published share count
 * is the count AT THE FLOOR price ("up to N shares"), so multiplying that
 * count by the CAP price produces a total that appears nowhere in the
 * filing (Glass Wall: 23,702,094 sh x Rs182 cap = Rs431.38 Cr — never
 * published; the real floor total is 23,702,094 x Rs172 = Rs407.68 Cr,
 * matching the issue ad). Callers pass the band's minimum here.
 */
export function computeBSEIssueSize(shares: number, priceFloor?: number): number {
  if (!shares || !priceFloor || !Number.isFinite(shares) || !Number.isFinite(priceFloor)) return 0;
  const v = shares * priceFloor;
  return Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

/**
 * I4 / W-41 — the terminal statuses. A pulled issue is NOT a date problem: its
 * window keeps passing, so a purely date-derived ladder marches it to CLOSED
 * and then LISTED, and the document cycle keeps fetching for a company that
 * will never list.
 */
export type BSEDerivedStatus = 'UPCOMING' | 'OPEN' | 'CLOSED' | 'WITHDRAWN' | 'POSTPONED';

/**
 * BSE `Status` codes observed on the live board (2026-09-02, 24 rows):
 *   L — currently on the board (open or just-closed issues)
 *   F — forthcoming
 * Neither carries withdrawal information, so a code alone NEVER produces a
 * terminal status. Any other code is unknown: the date-derived status stands
 * and the code is logged once (per process) so a new code is discovered from
 * production logs instead of being silently mapped to a guess.
 */
const KNOWN_BSE_STATUS_CODES = new Set(['L', 'F']);
const loggedUnknownBSEStatusCodes = new Set<string>();

/**
 * The same words, but for two neighbouring letters swapped in ONE word of 5 or more. BSE's record 7794 is named
 * "Dhanwel Hybird Seeds" while its own note says "Hybrid". A changed, added or dropped letter is NOT accepted:
 * "Rajesh"/"Ramesh" and "II"/"III" are different companies.
 */
function isSameNameWithOneSwap(a: string, b: string): boolean {
  const words = (s: string) => s.split(/\s+/).map((w) => foldCompanyIdentity(w)).filter(Boolean);
  const x = words(a);
  const y = words(b);
  if (x.length !== y.length) return false;
  const differing = x.map((w, i) => [w, y[i]]).filter(([w, v]) => w !== v);
  if (differing.length !== 1) return false;
  const [w, v] = differing[0];
  if (w.length < 5 || w.length !== v.length) return false;
  let i = 0;
  while (w[i] === v[i]) i++;
  return w[i] === v[i + 1] && w[i + 1] === v[i] && w.slice(i + 2) === v.slice(i + 2);
}

/**
 * Requirement 1.9, whole-note rule (coordinator ruling on row E-notice-wording-missed): BSE's `Notes` / `Remarks` /
 * `Public_Notices` state a pull only when the WHOLE note is one of the sentences below. Any other wording, a condition
 * included, changes no status; `unread-pull-notice.ts` shows it to the admin. Add a sentence here only as a whole one.
 */
const LEAD_IN = String.raw`(?:(?:kindly|please) note that,? |due to market conditions, )?`;
const NAME = String.raw`(?<name>.{1,120}? (?:ltd\.?|limited))`;
const VERB = String.raw`(?<verb>withdrawn|postponed)`;
const IS = String.raw`(?:has been|is|stands)`;
const BY_COMPANY = String.raw`(?: by the company)?`;
const LISTED_SENTENCES: RegExp[] = [
  // BSE's own wording, recorded 29 Dec 2026 (IPO_NO 7698, 7794, 7799).
  String.raw`as informed by company the issues? has been ${VERB}`,
  String.raw`as informed by company (?:mentioned )?issue of ${NAME} has been ${VERB}`,
  // Plain statements.
  String.raw`the (?:public )?(?:issue|ipo) ${IS} ${VERB}${BY_COMPANY}`,
  String.raw`the (?:issue|ipo) of ${NAME} ${IS} ${VERB}${BY_COMPANY}`,
].map((sentence) => new RegExp(`^${LEAD_IN}${sentence}$`));

/** Letter case, double spaces and a final full stop are not part of a note's wording. Nothing else is trimmed. */
export function normalizeNoticeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().replace(/\.$/, '').toLowerCase();
}

/** True when `named` is one of this record's own company names. */
export function isRecordName(named: string, recordNames: readonly (string | null | undefined)[]): boolean {
  const folded = foldCompanyIdentity(named);
  return recordNames.some((n) => !!n && (foldCompanyIdentity(n) === folded || isSameNameWithOneSwap(n, named)));
}

export function classifyWithdrawalText(
  text: string | null | undefined,
  recordNames: readonly (string | null | undefined)[] = [],
): 'WITHDRAWN' | 'POSTPONED' | null {
  if (!text) return null;
  const note = normalizeNoticeText(text);
  for (const sentence of LISTED_SENTENCES) {
    const groups = sentence.exec(note)?.groups;
    if (!groups) continue;
    if (groups.name !== undefined && !isRecordName(groups.name, recordNames)) continue;
    return groups.verb === 'withdrawn' ? 'WITHDRAWN' : 'POSTPONED';
  }
  return null;
}

/**
 * Withdrawn wins across a record's three note fields: an issue that is both postponed and later withdrawn is dead.
 */
export function classifyRecordNotes(
  notes: readonly (string | null | undefined)[],
  recordNames: readonly (string | null | undefined)[],
): 'WITHDRAWN' | 'POSTPONED' | null {
  const stated = notes.map((n) => classifyWithdrawalText(n, recordNames));
  return stated.includes('WITHDRAWN') ? 'WITHDRAWN' : stated.includes('POSTPONED') ? 'POSTPONED' : null;
}

/**
 * Derive IPO status from the open/close window, overridden by an explicit
 * withdrawal/postponement signal when BSE publishes one. `today`/`open`/`close`
 * are 'YYYY-MM-DD' strings (lexicographic compare is correct for that format).
 * LISTED needs a listing date this endpoint doesn't carry, so it is left to
 * other sources / the time-based priority matrix to set.
 */
export function deriveBSEStatus(
  open: string | null,
  close: string | null,
  today: string,
  signal?: {
    statusCode?: string | null;
    notes?: (string | null | undefined)[];
    /** This record's own company name(s); a note naming "the issue of <company>" fires only for these. */
    companyNames?: (string | null | undefined)[];
  },
): BSEDerivedStatus {
  if (signal) {
    const terminal = classifyRecordNotes(signal.notes ?? [], signal.companyNames ?? []);
    if (terminal) return terminal;
    const code = (signal.statusCode || '').trim().toUpperCase();
    if (code && !KNOWN_BSE_STATUS_CODES.has(code) && !loggedUnknownBSEStatusCodes.has(code)) {
      loggedUnknownBSEStatusCodes.add(code);
      logger.warn(
        { statusCode: code },
        'bse_unknown_status_code: keeping date-derived status (add to KNOWN_BSE_STATUS_CODES once its meaning is confirmed)',
      );
    }
  }
  if (!open || !close) return 'UPCOMING';
  if (today < open) return 'UPCOMING';
  if (today > close) return 'CLOSED';
  return 'OPEN';
}

/**
 * Parse BSE's `Issue_Period` ("01 Jun 2026 to 03 Jun 2026") into open/close
 * 'YYYY-MM-DD' strings. A trailing "|extension note" (rights issues carry one)
 * is dropped first. This is the date source for the detail-only (historical)
 * path, where there is no list row to supply Start_Dt/End_Dt.
 */
export function parseIssuePeriod(period: string): { open: string | null; close: string | null } {
  const toIso = (d: string): string | null => {
    const m = d.trim().match(/^(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{4})$/);
    return m ? parseDdMmmYyyy(`${m[1]} ${m[2]} ${m[3]}`) : null;
  };
  if (!period) return { open: null, close: null };
  const cleaned = period.split('|')[0];
  const parts = cleaned.split(/\s+to\s+/i);
  if (parts.length !== 2) return { open: null, close: null };
  return { open: toIso(parts[0]), close: toIso(parts[1]) };
}

/** Shared field extraction for both the list+detail and detail-only mappers. */
function buildScrapedIPO(
  detail: BSEDetailRow,
  companyName: string,
  openDate: string | null,
  closeDate: string | null,
  listStatusCode?: string | null,
  fixedPrice = false,
): ScrapedIPO {
  const band = readBsePriceBand(detail, 'scrape', companyName, { fixedPrice });
  const shares = parseInt(String(detail.Issue_Size_No_of_shares || '0').replace(/[,\s]/g, ''), 10);
  const lot = parseInt(String(detail.Market_Lot || '0').replace(/[,\s]/g, ''), 10);
  const face = Math.round(parseFloat(String(detail.Face_Value || '0')));
  const registrar = parseBSERegistrar(detail.Registrar);
  const leads = parseLeadManagers(detail.Book_Running_Lead_Manager, detail.Co_Book_Running_Lead_Manager);
  const today = istDateIso(new Date());
  const notes = [detail.Notes, detail.Remarks, detail.Public_Notices];
  const companyNames = [companyName, detail.ScripName];
  const derived = deriveBSEStatus(openDate, closeDate, today, { statusCode: listStatusCode ?? null, notes, companyNames });
  // Without both dates the record says nothing about status unless BSE states a pull: send none.
  const status = (openDate && closeDate) || classifyRecordNotes(notes, companyNames) ? derived : undefined;

  const ipo = {
    companyName,
    // Item 14 (#728): the sentinel 0 stops HERE. `computeBSEIssueSize` returns
    // 0 when its inputs are missing or unparseable, which is "BSE did not say",
    // not "BSE said zero" — and the two are different claims downstream: a 0
    // passes `z.number().nonnegative()`, outranks nothing, and reads as a
    // known-tiny issue rather than an absent one. Measured on staging
    // 2026-09-20: every zero-valued `ipos.issue_size` in the table, 20 of 20,
    // is BSE-sourced; no other source has ever written one. `issueSize` is
    // already `.optional()`, so undefined needs no schema change.
    issueSize: computeBSEIssueSize(shares, band.min) || undefined,
    priceRangeMin: band.min,
    priceRangeMax: band.max,
    openDate: openDate ?? undefined,
    closeDate: closeDate ?? undefined,
    listingExchange: 'BSE',
    ...(status ? { status } : {}),
    // BSE's JSON API exposes no segment field (the old HTML scraper read a
    // `platform` column that no longer exists). The IR_flag=IPO board carries
    // both SME and mainboard IPOs, so asserting a segment here mislabels them
    // (e.g. an SME IPO -> MAINBOARD). Leave segment undefined: a source that
    // can't determine a field must not overwrite it (data-persister drops it).
    segment: undefined,
    offeringType: 'IPO',
    lotSize: lot > 0 ? lot : undefined,
    faceValue: face > 0 ? face : undefined,
    registrar,
    leadManagers: leads.length ? leads : null,
    symbol: detail.Symbol?.trim() || null,
    sourceKeys: bseSourceKeys(detail, shares, band, openDate, closeDate, today, listStatusCode, companyName),
  };
  // Only BSE's validator accepts the missing status (validateBSEIPOData).
  return ipo as ScrapedIPO;
}

/**
 * OD-85: BSE's own record number for this offering (IPO_NO), with what the record said — the
 * share count, band and BSE's own "postponed" note are what OD-83's supersede test and OD-86's
 * merge exception read later. ScripCode rides in attrs (it is an issue-stage code, F-133, not a key).
 */
export function bseSourceKeys(
  detail: BSEDetailRow,
  shares: number,
  band: { min?: number; max?: number; refused?: string },
  openDate: string | null,
  closeDate: string | null,
  today: string,
  listStatusCode?: string | null,
  companyName?: string | null,
): NonNullable<ScrapedIPO['sourceKeys']> {
  const ipoNo = normalizeSourceKeyValue(detail.IPO_NO);
  if (!ipoNo || !/^\d+$/.test(ipoNo)) return [];
  const status = deriveBSEStatus(openDate, closeDate, today, {
    statusCode: listStatusCode ?? null,
    notes: [detail.Notes, detail.Remarks, detail.Public_Notices],
    companyNames: [companyName, detail.ScripName],
  });
  return [{
    source: 'BSE',
    keyType: 'BSE_IPO_NO',
    keyValue: ipoNo,
    attrs: {
      shares: Number.isFinite(shares) && shares > 0 ? shares : null,
      priceMin: band.min ?? null,
      priceMax: band.max ?? null,
      // Carried to the save step, which keeps it as BSE's refused answer.
      ...(band.refused ? { priceBandRefused: { printed: detail.Price_Band, reason: band.refused } } : {}),
      postponed: status === 'POSTPONED',
      scripCode: normalizeSourceKeyValue(detail.ScripCode),
      issuePeriod: detail.Issue_Period ?? null,
    },
    recordOpenDate: openDate,
  }];
}

/** Map a BSE list row + its detail row into a ScrapedIPO (current-board path). */
export function mapBSEToScrapedIPO(list: BSEListRow, detail: BSEDetailRow): ScrapedIPO {
  return buildScrapedIPO(
    detail,
    (list.Scrip_name || detail.ScripName || '').trim(),
    parseBSEDate(list.Start_Dt),
    parseBSEDate(list.End_Dt),
    list.Status,
    /^fixed\s*price$/i.test((list.IR_FLAG_FULL || '').trim()),
  );
}

/**
 * Map a detail row alone (no list row) into a ScrapedIPO — the historical
 * backfill path (enumerate IPO_NO → detail). Returns null for archive rows that
 * are NOT book-built equity IPOs (empty `Price_Band` → NCD / rights / OFS) or
 * whose `Issue_Period` can't be parsed, so the backfill never imports non-IPOs.
 */
export function mapBSEDetailToScrapedIPO(detail: BSEDetailRow): ScrapedIPO | null {
  const band = parsePriceBand(detail.Price_Band || '');
  if (band.max === undefined && !band.refused) return null; // no price band → not a book-built IPO
  const { open, close } = parseIssuePeriod(detail.Issue_Period || '');
  if (!open || !close) return null;
  const companyName = (detail.ScripName || '').trim();
  if (!companyName) return null;
  return buildScrapedIPO(detail, companyName, open, close);
}

export interface BSEApiSummary {
  ipos: ScrapedIPO[];
  subscriptions: ScrapedSubscription[];
  smeCount: number;
  mainboardCount: number;
}

/**
 * Reduce an API scrape result into the orchestrator's ScrapedData shape plus
 * segment counts. Item 2 slice 3a: a null/blank segment (BSE's JSON API
 * carries no segment field — see the `segment: undefined` comment above)
 * counts in NEITHER bucket now — it used to be silently folded into
 * mainboardCount, hiding how many rows have no known board at all. The
 * logged `mainboard + sme` will legitimately be less than `ipos.length`;
 * that gap IS the signal.
 */
export function summarizeBSEApiResult(result: BSEApiScrapeResult): BSEApiSummary {
  let smeCount = 0;
  let mainboardCount = 0;
  for (const ipo of result.ipos) {
    if (ipo.segment === 'SME') smeCount++;
    else if (ipo.segment === 'MAINBOARD') mainboardCount++;
  }
  return { ipos: result.ipos, subscriptions: result.subscriptions, smeCount, mainboardCount };
}

/** Subscription multiple from BSE's `col5`; 0 for blank / non-numeric / negative. */
export function parseSubTimes(v?: string): number {
  const n = parseFloat(String(v ?? '').replace(/[,\s]/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** BSE `col2`-`col5` cell as a number; undefined when the exchange printed nothing. */
function parseSubCell(v: unknown): number | undefined {
  const text = String(v ?? '').replace(/[,\s]/g, '');
  if (text === '') return undefined;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Top-level `SRNo` -> the snapshot fields that row fills. 2.1 is bids above Rs 10 lakh, 2.2 is Rs 2-10 lakh. */
const BSE_CATEGORY_FIELDS = {
  '1': ['qibSubscription', 'qibSharesOffered', 'qibSharesBid'],
  '2': ['niiSubscription', 'niiSharesOffered', 'niiSharesBid'],
  '2.1': ['bNIISubscription', 'bNiiSharesOffered', 'bNiiSharesBid'],
  '2.2': ['sNIISubscription', 'sNiiSharesOffered', 'sNiiSharesBid'],
  '3': ['retailSubscription', 'retailSharesOffered', 'retailSharesBid'],
  '4': ['employeeSubscription', 'employeeSharesOffered', 'employeeSharesBid'],
} as const;

/** What a row's `col2` must say for its `SRNo` to be believed, in the SME table (other layouts exist there). */
const BSE_CATEGORY_LABELS: Record<keyof typeof BSE_CATEGORY_FIELDS, RegExp> = {
  '1': /^qualified institutional/i,
  '2': /^non[- ]?institutional/i,
  '2.1': /^non[- ]?institutional/i,
  '2.2': /^non[- ]?institutional/i,
  '3': /^(retail|individual)/i,
  '4': /^employee/i,
};

/**
 * The SME market maker's reserved shares from the IPO's own BSE detail: the issue's shares less the
 * largest bid a QIB may place, which is the net offer (Dove Soft 66,00,000 - 62,70,000 = 3,30,000,
 * Pind 91,200, Shivchem 1,14,000). Employee shares are reserved too and come off. Anything outside
 * 4.5%-10.5% of the issue is not a market maker portion. Only an SME writer uses it.
 */
export function bseMarketMakerShares(
  detail: Pick<BSEDetailRow, 'Issue_Size_No_of_shares'> & Record<string, unknown>,
  reading: { employeeSharesOffered?: number }
): number | undefined {
  const issue = parseSubCell(detail.Issue_Size_No_of_shares);
  const net = parseSubCell(detail.Maximum_Bid_Quantity_For_Qualified_Institutional_Investors);
  if (!issue || !net) return undefined;
  const reserved = issue - net - (reading.employeeSharesOffered ?? 0);
  const share = reserved / issue;
  return share >= 0.045 && share <= 0.105 ? reserved : undefined;
}

/** One SME demand table prints its time day first with dashes ("24-12-2026"); every other one month first. */
function monthFirst(maxdt: string): string {
  return maxdt.replace(/^(\d{1,2})-(\d{1,2})-(\d{4})/, '$2/$1/$3');
}

/**
 * Map BSE bid-demand category rows (Pubissues_GetBkbldgCatdem_ng/w `table2`)
 * into a ScrapedSubscription: `col3` = shares offered, `col4` = shares bid,
 * `col5` = multiple, `Maxdt` = the exchange's time. A blank cell stays absent,
 * never 0. Returns null without a `Total` multiple.
 */
export function mapBSESubscription(
  rows: BSESubscriptionRow[],
  companyName: string,
  opts: { checkLabels?: boolean } = {}
): ScrapedSubscription | null {
  const figures: Partial<ScrapedSubscription> = {};
  let total: number | undefined;
  let maxdt = '';

  for (const r of rows) {
    const sr = String(r.SRNo ?? '').trim();
    const cat = String(r.col2 ?? '').trim();
    if (cat === 'Category' || sr === 'Sr.No.') continue; // header row
    if (r.Maxdt) maxdt = monthFirst(String(r.Maxdt));
    const times = parseSubCell(r.col5);
    const offered = parseSubCell(r.col3);
    const bid = parseSubCell(r.col4);
    if (cat === 'Total') {
      total = times;
      if (offered) figures.sharesOffered = offered;
      if (bid !== undefined) figures.totalSharesBid = bid;
      continue;
    }
    const keys = BSE_CATEGORY_FIELDS[sr as keyof typeof BSE_CATEGORY_FIELDS];
    if (keys && opts.checkLabels && !BSE_CATEGORY_LABELS[sr as keyof typeof BSE_CATEGORY_FIELDS].test(cat)) continue;
    // No multiple = the category is not reserved in this issue (e.g. "Employee Reserved" with a bare 0 bid).
    if (!keys || times === undefined) continue;
    const [timesKey, offeredKey, bidKey] = keys;
    figures[timesKey] = times;
    if (offered) figures[offeredKey] = offered;
    if (bid !== undefined) figures[bidKey] = bid;
  }
  if (total === undefined) return null;

  const exchangeTimed = Boolean(maxdt && parseIstMdyToUtcIso(maxdt));
  const timestamp = (maxdt && parseIstMdyToUtcIso(maxdt)) || new Date().toISOString();

  return {
    ...figures,
    ipoCompanyName: companyName,
    totalSubscription: total,
    timestamp,
    ...(exchangeTimed ? { exchangeTimed: true } : {}),
  };
}

/**
 * One BSE API answer, from BSE's own address only. Every endpoint we read answers with a list, empty
 * when BSE has nothing, so an answer without one is a failed read: `asArray` would turn it into [].
 */
export async function fetchBSEJson<T>(path: string): Promise<T> {
  const res = await bseFetch(BSE_API_BASE + path, { headers: BSE_HEADERS });
  if (!res.ok) throw new Error(`BSE API HTTP ${res.status} for ${path}`);
  let json: unknown;
  try {
    json = await res.json();
  } catch (error) {
    throw new Error(`BSE API answered ${path} with no JSON`, { cause: error });
  }
  const hasList = Array.isArray(json) || (!!json && typeof json === 'object' && Object.values(json).some(Array.isArray));
  if (!hasList) throw new Error(`BSE API answered ${path} with no list`);
  return json as T;
}

export function asArray<T>(j: unknown): T[] {
  if (Array.isArray(j)) return j as T[];
  if (j && typeof j === 'object') {
    const arr = Object.values(j as Record<string, unknown>).find((v) => Array.isArray(v));
    if (arr) return arr as T[];
  }
  return [];
}

/**
 * True for a genuine public-issue row on the BSE board. Book-built IPOs carry
 * `IR_flag` "IPO"; fixed-price issues (mostly SME) carry `IR_flag` "FPO" with
 * `IR_FLAG_FULL` "Fixed Price" (real board capture 2026-09-30: SJP ULTRASONICS,
 * SOLLFEGE SMART ELECTRONICS). Keeping only "IPO" dropped every fixed-price
 * issue, so it never got a BSE scrip code or symbol. "FPO" is accepted ONLY
 * together with "Fixed Price"; OTB, BuyBack, RI, DPI, CMN and other flags stay out.
 */
export function isBseIpoBoardRow(r: Pick<BSEListRow, 'IR_flag' | 'IR_FLAG_FULL'>): boolean {
  const flag = (r.IR_flag || '').trim().toUpperCase();
  if (flag === 'IPO') return true;
  return flag === 'FPO' && (r.IR_FLAG_FULL || '').trim().toLowerCase() === 'fixed price';
}

/**
 * The current BSE IPO board (`IPO_HomePageDetail/w`), filtered to genuine
 * IPO rows and retried like every other BSE call. Exported for the
 * field-plan walk's BSE fetcher (item 6, rank 2) — the SAME headers/backoff
 * as `scrapeBSEViaAPI`, so the walk is never a second, divergent HTTP client
 * against BSE (ruling 33: a whole-source fetch, at most once per cycle,
 * memoised by the caller — this function itself is stateless and safe to
 * call more than once, the caller's memo is what enforces "once per cycle").
 */
export async function fetchBSEBoard(): Promise<BSEListRow[]> {
  const listJson = await retryWithExponentialBackoff(
    () => fetchBSEJson<unknown>('IPO_HomePageDetail/w'),
    3,
    1000
  );
  return asArray<BSEListRow>(listJson).filter(isBseIpoBoardRow);
}

/**
 * One IPO's BSE detail row (`GetMkt_ISSUE_BBS_IPO/w?IPO_NO=`), or `null` when
 * BSE has nothing for that IPO number. Exported for the same reason as
 * `fetchBSEBoard` — the field-plan walk's per-IPO detail fetch, memoised by
 * IPO number by the caller so a re-ask within the same cycle for a second
 * field of the same IPO does not refetch.
 */
export async function fetchBSEDetail(ipoNo: number): Promise<BSEDetailRow | null> {
  const detailJson = await retryWithExponentialBackoff(
    () => fetchBSEJson<unknown>(`GetMkt_ISSUE_BBS_IPO/w?IPO_NO=${ipoNo}`),
    3,
    1000
  );
  return asArray<BSEDetailRow>(detailJson)[0] ?? null;
}

async function fetchBSEDemand(endpoint: string, ipoNo: number): Promise<Record<string, unknown>> {
  return retryWithExponentialBackoff(
    () => fetchBSEJson<Record<string, unknown>>(`${endpoint}/w?IPO_NO=${ipoNo}`),
    3,
    1000
  );
}

/**
 * BSE has two SME demand tables; its page picks one by the issue's `ISFormat`. Both have the same
 * columns (`table1`, like the book-built `table2`), so the newer is asked first, then the older.
 */
const BSE_SME_DEMAND_TABLES = [
  'Pubissues_GetBkbldgCatdem_PAR_bbnew_ng',
  'Pubissues_GetBkbldgCatdem_PAR_ng',
] as const;

/** A range means a book-built issue, whose share count may hold an anchor part nobody can bid for. */
function isPriceRange(priceBand: unknown): boolean {
  return new Set(String(priceBand ?? '').match(/\d+(?:\.\d+)?/g)?.map(Number)).size > 1;
}

/**
 * The total for an SME whose demand table prints bids but no shares offered and no times (BSE IPO
 * 8167): all shares bid over all shares of the issue, the market maker's part in both. Null, so the
 * figure stays blank, unless every part of that basis can be seen. No category figures.
 */
export function bseSmeTotalFromBids(
  rows: BSESubscriptionRow[],
  detail: BSEDetailRow,
  companyName: string
): ScrapedSubscription | null {
  const data = rows.filter((r) => String(r.SRNo ?? '').trim() !== 'Sr.No.');
  const totalRow = data.find((r) => String(r.col2 ?? '').trim() === 'Total');
  if (!totalRow || data.some((r) => parseSubCell(r.col3) || String(r.col5 ?? '').trim() !== '')) return null;

  const issue = parseSubCell(detail.Issue_Size_No_of_shares);
  const marketMaker = bseMarketMakerShares(detail, {});
  const bid = parseSubCell(totalRow.col4);
  if (!issue || !marketMaker || !bid || isPriceRange(detail.Price_Band)) return null;

  const sr = (r: BSESubscriptionRow) => String(r.SRNo ?? '').trim();
  const marketMakerBidSeen = data.some(
    (r) => sr(r).startsWith('2') && parseSubCell(r.col4) === marketMaker && parseSubCell(r.col8) === 1
  );
  const categorySum = data.filter((r) => /^[1-9]$/.test(sr(r))).reduce((sum, r) => sum + (parseSubCell(r.col4) ?? 0), 0);
  if (!marketMakerBidSeen || categorySum !== bid) return null;

  // A figure of ours carries the exchange's own time or is not made at all.
  const asOn = parseIstMdyToUtcIso(monthFirst(String(totalRow.Maxdt ?? '')));
  if (!asOn) return null;
  return {
    ipoCompanyName: companyName,
    totalSubscription: Math.round((bid / issue) * 100) / 100,
    sharesOffered: issue,
    totalSharesBid: bid,
    computedFromBids: true,
    exchangeTimed: true,
    timestamp: asOn, // app-clock-ok: parsed from the time BSE prints on the row, never the app clock
  };
}

/**
 * The SME demand table. BSE's own demand-schedule page reads an issue whose
 * `is_green_shoe` flag is S or BS from there, not from the book-built table.
 * A printed total wins; only when neither table prints one is it computed from the bids.
 */
async function fetchBSESmeSubscription(
  ipoNo: number,
  companyName: string,
  detail: () => Promise<BSEDetailRow | null>
): Promise<ScrapedSubscription | null> {
  const schedule = await fetchBSEDemand('Pubissues_BSEDemSchd_GrShoe_ng', ipoNo);
  const flag = String(asArray<{ is_green_shoe?: unknown }>(schedule?.table)[0]?.is_green_shoe ?? '').trim();
  if (flag !== 'S' && flag !== 'BS') return null;
  const unprinted: BSESubscriptionRow[][] = [];
  for (const table of BSE_SME_DEMAND_TABLES) {
    const json = await fetchBSEDemand(table, ipoNo);
    const rows = asArray<BSESubscriptionRow>(json?.table1);
    const reading = mapBSESubscription(rows, companyName, { checkLabels: true });
    logger.info(
      { ipoNo, flag, table, rows: rows.length, total: reading?.totalSubscription, sharesBid: reading?.totalSharesBid },
      'BSE SME demand table read (book-built table had nothing)'
    );
    if (reading && !isNothingRead(reading)) return reading;
    if (!reading && rows.length > 0) unprinted.push(rows);
  }
  if (unprinted.length === 0) return null;
  const own = await detail();
  for (const rows of unprinted) {
    const computed = own ? bseSmeTotalFromBids(rows, own, companyName) : null;
    if (computed) {
      logger.info(
        { ipoNo, total: computed.totalSubscription, sharesBid: computed.totalSharesBid, sharesOffered: computed.sharesOffered },
        'BSE SME demand table read: total computed from BSE bids, BSE prints none'
      );
      return computed;
    }
  }
  logger.warn({ ipoNo }, 'BSE SME demand table has no printed total and the bids cannot be turned into one');
  return null;
}

/** Fetch + map the bid-demand subscription for one IPO; null if unavailable. */
export async function fetchBSESubscription(
  ipoNo: number,
  companyName: string,
  knownDetail?: BSEDetailRow
): Promise<ScrapedSubscription | null> {
  const subJson = await fetchBSEDemand('Pubissues_GetBkbldgCatdem_ng', ipoNo);
  let reading = mapBSESubscription(asArray<BSESubscriptionRow>(subJson), companyName);
  // A failed detail read only leaves the reserved count unknown (an SME's NII then stays blank).
  let detailRead: Promise<BSEDetailRow | null> | undefined = knownDetail && Promise.resolve(knownDetail);
  const readDetail = () => (detailRead ??= fetchBSEDetail(ipoNo).catch(() => null));
  if (!reading || isNothingRead(reading)) {
    // A failed read here leaves the first answer: nothing is stored from a zero one.
    const sme = await fetchBSESmeSubscription(ipoNo, companyName, readDetail).catch((err) => {
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : undefined;
      logger.warn({ ipoNo, error: err instanceof Error ? err.message : String(err), cause }, 'BSE SME demand table read failed');
      return null;
    });
    reading = sme ?? reading;
  }
  if (!reading) return null;
  const detail = await readDetail();
  const marketMakerShares = detail ? bseMarketMakerShares(detail, reading) : undefined;
  return marketMakerShares ? { ...reading, marketMakerShares } : reading;
}

/**
 * Scrape the current BSE IPO board + per-IPO detail + subscription via the JSON API.
 * A failed board read throws, so the run is recorded as failed and never as a day with no IPOs.
 */
export async function scrapeBSEViaAPI(): Promise<BSEApiScrapeResult> {
  const result: BSEApiScrapeResult = { ipos: [], subscriptions: [], errors: [] };
  const listJson = await retryWithExponentialBackoff(
    () => fetchBSEJson<unknown>('IPO_HomePageDetail/w'),
    3,
    1000,
  );
  const rows = asArray<BSEListRow>(listJson).filter(isBseIpoBoardRow);
  logger.info({ total: asArray<BSEListRow>(listJson).length, ipoRows: rows.length }, 'BSE list fetched (JSON API)');

  for (const row of rows) {
    try {
      const detailJson = await retryWithExponentialBackoff(
        () => fetchBSEJson<unknown>(`GetMkt_ISSUE_BBS_IPO/w?IPO_NO=${row.IPO_NO}`),
        3,
        1000,
      );
      const detail = asArray<BSEDetailRow>(detailJson)[0];
      if (!detail) {
        logger.warn({ ipoNo: row.IPO_NO, name: row.Scrip_name }, 'BSE detail empty — skipping');
        // An error, so a board that lists issues is never taken for a quiet day.
        result.errors.push(`IPO_NO=${row.IPO_NO} ${row.Scrip_name}: BSE detail is empty`);
        continue;
      }
      const ipo = mapBSEToScrapedIPO(row, detail);
      result.ipos.push(ipo);
      await reportUnreadBseNotice(ipo, detail);

      // Stage C: best-effort subscription capture (a failure must not drop the IPO).
      try {
        const sub = await fetchBSESubscription(row.IPO_NO, ipo.companyName, detail);
        if (sub) result.subscriptions.push(sub);
      } catch (subErr) {
        const msg = subErr instanceof Error ? subErr.message : String(subErr);
        logger.warn({ ipoNo: row.IPO_NO, error: msg }, 'BSE subscription fetch failed');
        result.errors.push(`subscription ${row.IPO_NO}: ${msg}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn({ ipoNo: row.IPO_NO, error: msg }, 'BSE detail fetch failed');
      result.errors.push(`detail ${row.IPO_NO}: ${msg}`);
    }
  }
  logger.info(
    { mapped: result.ipos.length, subscriptions: result.subscriptions.length, errors: result.errors.length },
    'BSE API scrape completed',
  );
  return result;
}
