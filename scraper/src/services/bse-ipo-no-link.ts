/**
 * E-bse-ipo-no-gap, live path (OD-187): give a stored IPO row that holds no BSE_IPO_NO source key its key (and so
 * `ipos.bse_ipo_no`), read from BSE's own detail records. The closed-row reconcile calls this once a day with a
 * narrow window; `scripts/link-bse-ipo-no.ts` calls the same pass over all older rows in one run (the repair).
 *
 * Why the existing paths leave a gap: the key is created only while the BSE scraper reads an issue or while document
 * discovery resolves it through the mainboard board (LIVE and FORTHCOMING issues only). A row that closed or listed
 * before that, and an SME issue the board never carried, is never resolved again.
 *
 * Writes identity only: the BSE_IPO_NO key (`recordSourceKeys`, OD-85) and `ipos.bse_ipo_no` through
 * `recordBseDiscoveryMetadata` (never a direct column write), one transaction per row. The decision is the pure
 * `planBseKeyLinks`; this file reads, calls it, re-checks the bind (`recheckKeyBind`, OD-85) and writes.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared';
import { recheckKeyBind, recordSourceKeys, SourceKeyDuplicateError, SourceKeyHeldError } from '@ipodhan/shared/repositories';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { parseIssuePeriod, parsePriceBand, type BSEDetailRow } from '../scrapers/bse-api-scraper.js';
import { recordBseDiscoveryMetadata } from './data-persister.js';
import { BSE_KEY_TOOL, inJudgedWindow, numbersToRead, planBseKeyLinks, type BseDetail, type KeyDecision, type KeyRow } from './bse-ipo-no-link-plan.js';

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);

/**
 * Reads per run. Must cover the whole live read (about 250 unread numbers), else the pass links nothing.
 * The reconcile retries up to 8 times a day when its other steps fail, so the daily worst case is 8 x the window.
 */
export const LIVE_READ_CAP = 400;
/** The live pass judges rows not yet closed or closed within this many days; older rows are the repair tool's. */
export const LIVE_CLOSED_WITHIN_DAYS = 45;
/** The number window is anchored on rows opened within this many days. */
export const ANCHOR_OPEN_WITHIN_DAYS = 60;
/**
 * How far back the read goes, in open date. The lowest number already bound cannot be the floor: the rows that need a
 * number are the ones holding none, and they sit below it (24 Dec 2026: floor 8079, Black Opal at 8017).
 */
export const LIVE_COVERS_DAYS = 120;
export const REPAIR_COVERS_DAYS = 400;
/**
 * The downward read stops after this many records in a row that opened more than FLOOR_MARGIN_DAYS before the oldest
 * row judged. BSE numbers follow open dates closely but not strictly (BSE's records 7500..8100, read 24 Dec 2026: a
 * run of 20 already never cut off a later record).
 */
const FLOOR_RUN = 50;
const FLOOR_MARGIN_DAYS = 30;
/** Above the highest bound number the read goes on until this many numbers in a row hold no record. */
const TOP_EMPTY_RUN = 30;
/** More than this share of failed reads stops the pass. */
const MAX_FAILED_SHARE = 0.5;
const PACE_MS = 1000;

const NO_CACHE = {
  get: async () => null,
  set: async () => 'OK',
  setex: async () => 'OK',
  del: async () => 0,
  keys: async (): Promise<string[]> => [],
} as never;

export interface BseKeyChange {
  table: string;
  rowKey: string;
  field: string;
  before: string | null;
  after: string | null;
}

/**
 * BSE states no Price_Band on a fixed-price issue (Meta Tech Ventures, IPO_NO 8144). Its detail record still reads as
 * a new issue when it offers equity in a real market lot with a lead manager: a rights issue has lot 1 and no lead
 * manager, an offer for sale is Security_Type "OFS", debt is not "Equity".
 */
function isUnpricedEquityIssue(raw: BSEDetailRow, lot: number): boolean {
  return String(raw.Security_Type ?? '').trim() === 'Equity' && lot > 1 && !!String(raw.Book_Running_Lead_Manager ?? '').trim();
}

/** BSE's detail record reduced to what the plan compares. Null when it is not an IPO with a readable issue period. */
export function detailOf(ipoNo: number, raw: BSEDetailRow): BseDetail | null {
  const period = String(raw.Issue_Period ?? '');
  const { open, close } = parseIssuePeriod(period);
  const name = String(raw.ScripName ?? '').trim();
  if (!open || !name) return null;
  const band = parsePriceBand(String(raw.Price_Band ?? ''), {
    fixedPrice: true,
  });
  const lot = Number(String(raw.Market_Lot ?? '').replace(/[,\s]/g, '')) || 0;
  if (band.max === undefined && !band.refused && !isUnpricedEquityIssue(raw, lot)) return null;
  return {
    ipoNo,
    name,
    open,
    close,
    extended: period.includes('|'),
    priceMax: band.max ?? null,
    lot: lot > 0 ? lot : null,
  };
}

export async function loadKeyRows(db: Db): Promise<KeyRow[]> {
  const raw = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT i.id::text AS id, i.slug, i.company_name AS "companyName", i.status::text AS status,
             i.open_date::text AS "openDate", i.close_date::text AS "closeDate", i.price_range_max::text AS "priceMax", i.lot_size AS "lotSize",
             (i.offering_type = 'IPO' AND i.hidden_at IS NULL) AS "inScope",
             ${scraperWriteBlockSqlColumns()},
             EXISTS (SELECT 1 FROM ipo_source_keys k WHERE k.ipo_id = i.id AND k.source = 'BSE' AND k.key_type = 'BSE_IPO_NO') AS "hasBseKey",
             EXISTS (SELECT 1 FROM ipo_source_keys k WHERE k.ipo_id = i.id AND k.source = 'BSE' AND k.key_type = 'BSE_IPO_NO'
                      AND k.state IN ('DISPUTED', 'RELEASED')) AS "needsPerson",
             i.bse_ipo_no AS "bseIpoNo",
             (SELECT k.key_value FROM ipo_source_keys k WHERE k.ipo_id = i.id AND k.source = 'BSE' AND k.key_type = 'BSE_IPO_NO'
                      AND k.state = 'ACTIVE' LIMIT 1) AS "activeKeyNo",
             (SELECT string_agg(k.key_value || ' ' || k.state::text, ', ') FROM ipo_source_keys k
                      WHERE k.ipo_id = i.id AND k.source = 'BSE' AND k.key_type = 'BSE_IPO_NO') AS "keys"
        FROM ipos i
       ORDER BY i.open_date DESC NULLS LAST, i.slug`)
  );
  return raw.map((r) => ({
    id: String(r.id),
    slug: String(r.slug),
    companyName: String(r.companyName ?? ''),
    status: String(r.status),
    openDate: r.openDate ? String(r.openDate).slice(0, 10) : null,
    closeDate: r.closeDate ? String(r.closeDate).slice(0, 10) : null,
    priceMax: r.priceMax != null && Number.isFinite(Number(r.priceMax)) && Number(r.priceMax) > 0 ? Number(r.priceMax) : null,
    lotSize: r.lotSize != null && Number(r.lotSize) > 0 ? Number(r.lotSize) : null,
    inScope: Boolean(r.inScope),
    held: scraperWriteBlockedRaw(r as never).blocked,
    hasBseKey: Boolean(r.hasBseKey),
    bseKeyNeedsPerson: Boolean(r.needsPerson),
    bseIpoNo: r.bseIpoNo != null && Number(r.bseIpoNo) > 0 ? Number(r.bseIpoNo) : null,
    activeKeyNo: Number(r.activeKeyNo) > 0 ? Number(r.activeKeyNo) : null,
    keySummary: r.keys ? String(r.keys) : null,
  }));
}

/** Every BSE_IPO_NO any row holds in any state, and those of rows opened recently (the number window's anchor). */
export async function loadBoundNumbers(db: Db, recentSinceIso: string): Promise<{ all: Set<number>; recent: number[] }> {
  const res = rowsOf<{ value: string; openDate: string | null }>(
    await db.execute(sql`SELECT k.key_value AS value, i.open_date::text AS "openDate"
      FROM ipo_source_keys k JOIN ipos i ON i.id = k.ipo_id
      WHERE k.source = 'BSE' AND k.key_type = 'BSE_IPO_NO'`)
  );
  const all = new Set<number>();
  const recent: number[] = [];
  for (const r of res) {
    const n = Number(r.value);
    if (!Number.isInteger(n) || n <= 0) continue;
    all.add(n);
    if (r.openDate && r.openDate.slice(0, 10) >= recentSinceIso) recent.push(n);
  }
  return { all, recent };
}

class NotApplied extends Error {}

/** One row, one transaction: re-read under lock, re-check the bind (OD-85), write the key, then the column from the key. */
export async function applyBseKey(db: Db, decision: KeyDecision, boundBy: string): Promise<BseKeyChange[] | null> {
  const { row, detail } = decision;
  if (!detail) return null;
  return db.transaction(async (tx) => {
    const cur = rowsOf<{
      openDate: string | null;
      status: string;
      live: boolean;
      offeringType: string;
      segment: string | null;
      priceMin: string | null;
      cin: string | null;
      isin: string | null;
      hasKey: boolean;
    }>(
      await tx.execute(sql`SELECT open_date::text AS "openDate", status::text AS status, (offering_type = 'IPO' AND hidden_at IS NULL) AS live,
          offering_type::text AS "offeringType", segment::text AS segment, price_range_min::text AS "priceMin", cin, isin,
          EXISTS (SELECT 1 FROM ipo_source_keys k WHERE k.ipo_id = ipos.id AND k.source = 'BSE' AND k.key_type = 'BSE_IPO_NO') AS "hasKey"
          FROM ipos WHERE id = ${row.id} FOR UPDATE`)
    )[0];
    if (!cur || !cur.live || cur.hasKey || cur.status !== row.status || (cur.openDate ?? '').slice(0, 10) !== row.openDate) return null;
    const check = recheckKeyBind(
      {
        offeringType: 'IPO',
        segment: null,
        openDate: detail.open,
        priceRangeMin: null,
        cin: null,
        isin: null,
      },
      {
        offeringType: cur.offeringType,
        segment: cur.segment,
        openDate: cur.openDate,
        priceRangeMin: cur.priceMin,
        cin: cur.cin,
        isin: cur.isin,
      }
    );
    if (!check.ok)
      throw Object.assign(new NotApplied(check.reason ?? 'recheck failed'), {
        recheck: true,
      });
    const keys = await recordSourceKeys(
      tx as never,
      row.id,
      [
        {
          source: 'BSE',
          keyType: 'BSE_IPO_NO',
          keyValue: String(detail.ipoNo),
          recordOpenDate: detail.open,
        },
      ],
      { boundVia: 'NAME', boundBy }
    );
    // The repository is built over the OPEN transaction so the column write sees the key just written.
    await recordBseDiscoveryMetadata(new IPORepository(tx, NO_CACHE), row.id, { bseIpoNo: detail.ipoNo });
    return keys.insertedIds.map((id) => ({
      table: 'ipo_source_keys',
      rowKey: id,
      field: '(row)',
      before: null,
      after: `BSE BSE_IPO_NO ${detail.ipoNo}`,
    }));
  });
}

/** A row whose ACTIVE key never reached `ipos.bse_ipo_no` (a key bound by the scraper): copy it, from the key (OD-85). */
export async function fillBseColumn(db: Db, row: KeyRow): Promise<BseKeyChange[] | null> {
  const keyNo = row.activeKeyNo;
  if (keyNo == null) return null;
  return db.transaction(async (tx) => {
    const read = async () =>
      rowsOf<{ no: number | null; live: boolean }>(
        await tx.execute(sql`SELECT bse_ipo_no AS no, (offering_type = 'IPO' AND hidden_at IS NULL) AS live FROM ipos WHERE id = ${row.id} FOR UPDATE`)
      )[0];
    const before = await read();
    if (!before || !before.live || before.no != null) return null;
    await recordBseDiscoveryMetadata(new IPORepository(tx, NO_CACHE), row.id, { bseIpoNo: keyNo });
    const after = await read();
    // Null when the key moved under us, or the write door refused: nothing to report as written.
    if (after?.no == null) return null;
    return [{ table: 'ipos', rowKey: row.id, field: 'bse_ipo_no', before: null, after: String(after.no) }];
  });
}

export interface BseKeyPassDeps {
  db: Db;
  /** IST calendar day yyyy-mm-dd. */
  today: string;
  /** False = decide and report only. */
  apply: boolean;
  boundBy?: string;
  /** Live: closedWithinDays = 45 and the number window; repair: closedWithinDays null and `numbers` given. */
  mode: 'live' | 'repair';
  /** Repair only: the IPO_NOs read at the least (`repairNumberRange`); the pass reads on below and above them. */
  numbers?: readonly number[];
  readCap?: number;
  /** BSE detail by number; null = nothing there. Injected so tests make no network call. */
  fetchDetail: (ipoNo: number) => Promise<BSEDetailRow | null>;
  paceMs?: number;
  /** Restricts DECISIONS to these rows. */
  onlySlugs?: ReadonlySet<string>;
  onDecision?: (d: KeyDecision) => void;
  onSkip?: (row: KeyRow, reason: string) => void;
}

export interface BseKeyPassResult {
  read: number;
  readFailed: number;
  fetchAborted: boolean;
  /** IPO records read that BSE gave for a non-IPO or an unreadable period (skipped). */
  skippedRecords: number;
  decisions: KeyDecision[];
  counts: Record<string, number>;
  linked: number;
  linkedSlugs: string[];
  /** Rows given the number of the key they already held. */
  filledSlugs: string[];
  failed: number;
  failedSlugs: string[];
  /** The OD-85 bind re-check, a key held by another row, or a held key refused the write: nothing written, listed for review. */
  refusedSlugs: string[];
  changedSinceRead: number;
  changes: BseKeyChange[];
  /** The numbers the pass tried to read. */
  numbersPlanned: number;
  /** Why the range was not fully read (then nothing is linked); null when it was. */
  incomplete: string | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const addDays = (iso: string, days: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

interface RangeRead {
  details: BseDetail[];
  planned: number;
  read: number;
  readFailed: number;
  fetchAborted: boolean;
  skippedRecords: number;
  incomplete: string | null;
}

/**
 * Reads the starting range, then downward until the records are older than the oldest row judged (`oldestOpen`), then
 * upward while BSE still has records. Anything that stops it short makes the read incomplete: a second record of an
 * issue may be among the unread ones, so nothing is linked.
 */
async function readBseRange(deps: BseKeyPassDeps, start: readonly number[], bound: ReadonlySet<number>, oldestOpen: string | null): Promise<RangeRead> {
  const cap = deps.readCap ?? LIVE_READ_CAP;
  const out: RangeRead = { details: [], planned: 0, read: 0, readFailed: 0, fetchAborted: false, skippedRecords: 0, incomplete: null };
  if (start.length === 0) return out;
  const olderThan = oldestOpen ? addDays(oldestOpen, -FLOOR_MARGIN_DAYS) : null;
  const lowest = start[start.length - 1];
  let olderRun = 0;
  let capped = false;

  /** One number: 'record', 'empty', 'failed', or 'stop' when the cap or the failure share ends the read. */
  const readOne = async (n: number): Promise<'record' | 'empty' | 'failed' | 'stop'> => {
    if (out.fetchAborted) return 'stop';
    if (out.planned >= cap) {
      capped = true;
      return 'stop';
    }
    out.planned++;
    let raw: BSEDetailRow | null = null;
    try {
      raw = await deps.fetchDetail(n);
    } catch {
      out.readFailed++;
      if (out.planned >= 10 && out.readFailed / out.planned > MAX_FAILED_SHARE) out.fetchAborted = true;
      await sleep(deps.paceMs ?? PACE_MS);
      return 'failed';
    }
    out.read++;
    if (raw) {
      const d = detailOf(n, raw);
      if (d) out.details.push(d);
      else out.skippedRecords++;
      const { open } = parseIssuePeriod(String(raw.Issue_Period ?? ''));
      if (open && olderThan) olderRun = open < olderThan ? olderRun + 1 : 0;
    }
    await sleep(deps.paceMs ?? PACE_MS);
    return raw ? 'record' : 'empty';
  };

  let emptyAtTop = 0;
  let seenRecord = false;
  const track = (r: string) => {
    if (r === 'record') seenRecord = true;
    else if (r === 'empty' && !seenRecord) emptyAtTop++;
  };
  let stopped = false;
  for (const n of start) {
    const r = await readOne(n);
    if (r === 'stop') {
      stopped = true;
      break;
    }
    track(r);
  }
  for (let n = lowest - 1; !stopped && olderThan && olderRun < FLOOR_RUN && n > 0; n--) {
    if (bound.has(n)) continue;
    stopped = (await readOne(n)) === 'stop';
  }
  let empty = emptyAtTop;
  for (let n = start[0] + 1; !stopped && empty < TOP_EMPTY_RUN; n++) {
    if (bound.has(n)) continue;
    const r = await readOne(n);
    if (r === 'stop') stopped = true;
    else if (r === 'record') empty = 0;
    else empty++;
  }

  if (capped || out.fetchAborted || out.readFailed > 0) {
    out.incomplete = `the BSE records back to ${oldestOpen ?? 'the start of the range'} were not all read (${out.read} read, cap ${cap}, failed reads ${out.readFailed})`;
  }
  return out;
}

export async function runBseKeyPass(deps: BseKeyPassDeps): Promise<BseKeyPassResult> {
  const rows = await loadKeyRows(deps.db);
  const bound = await loadBoundNumbers(deps.db, addDays(deps.today, -ANCHOR_OPEN_WITHIN_DAYS));
  const start = deps.mode === 'live' ? numbersToRead(bound.recent, bound.all, Number.MAX_SAFE_INTEGER) : [...(deps.numbers ?? [])].filter((n) => !bound.all.has(n));
  const closedWithinDays = deps.mode === 'live' ? LIVE_CLOSED_WITHIN_DAYS : null;
  const coveredSince = addDays(deps.today, -(deps.mode === 'live' ? LIVE_COVERS_DAYS : REPAIR_COVERS_DAYS));
  const oldestOpen =
    rows
      .filter((r) => r.inScope && !r.held && !r.hasBseKey && r.openDate && r.openDate >= coveredSince && inJudgedWindow(r, { today: deps.today, closedWithinDays }))
      .map((r) => r.openDate as string)
      .sort()[0] ?? null;
  const range = await readBseRange(deps, start, bound.all, oldestOpen);
  const out: BseKeyPassResult = {
    read: range.read,
    readFailed: range.readFailed,
    fetchAborted: range.fetchAborted,
    skippedRecords: range.skippedRecords,
    decisions: [],
    counts: {},
    linked: 0,
    linkedSlugs: [],
    filledSlugs: [],
    failed: 0,
    failedSlugs: [],
    refusedSlugs: [],
    changedSinceRead: 0,
    changes: [],
    numbersPlanned: range.planned,
    incomplete: range.incomplete,
  };
  const { details } = range;

  const wantedRow = (slug: string) => !deps.onlySlugs || deps.onlySlugs.size === 0 || deps.onlySlugs.has(slug);
  const decisions = planBseKeyLinks(rows, details, bound.all, {
    today: deps.today,
    closedWithinDays,
    coveredSince,
    incomplete: out.incomplete,
    onSkip: (row, reason) => {
      if (wantedRow(row.slug)) deps.onSkip?.(row, reason);
    },
  }).filter((d) => wantedRow(d.row.slug));
  out.decisions = decisions;
  for (const d of decisions) {
    out.counts[d.verdict] = (out.counts[d.verdict] ?? 0) + 1;
    deps.onDecision?.(d);
    const fill = d.verdict === 'COLUMN_FILL';
    if (!fill && (d.verdict !== 'LINK' || !d.detail)) continue;
    if (!deps.apply) continue;
    try {
      const done = fill ? await fillBseColumn(deps.db, d.row) : await applyBseKey(deps.db, d, deps.boundBy ?? BSE_KEY_TOOL);
      if (!done) {
        out.changedSinceRead++;
        continue;
      }
      out.changes.push(...done);
      if (fill) out.filledSlugs.push(d.row.slug);
      else {
        out.linked++;
        out.linkedSlugs.push(d.row.slug);
      }
    } catch (e) {
      if ((e as { recheck?: boolean }).recheck || e instanceof SourceKeyDuplicateError || e instanceof SourceKeyHeldError) {
        out.refusedSlugs.push(d.row.slug);
        continue;
      }
      out.failed++;
      out.failedSlugs.push(d.row.slug);
    }
  }
  return out;
}
