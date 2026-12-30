// The once-a-day identity work: the BSE number and ISIN fill, the proof lookup (OD-248, OD-249, requirement 3.4) and the
// early-row recorder (OD-255). The fill and, behind its switch, the lookup write ipos columns, into blanks only.
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { IPORepository, FieldSourcesRepository } from '@ipodhan/shared';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { strictIdentityCompanyName } from '@ipodhan/shared/utils/identity-decoration';
import { DEFAULT_IDENTITY_RULES, decideEarlyJoin, judgeEarlyPage, nameSimilarity, proveKeys, type EarlyJoin, type EarlyRow, type IdentityRules, type JoinRow, type ProofReading } from '@ipodhan/shared/write-path';
import { indexBseScrips, type BseScripMaster, type BseScripRow } from '../scrapers/bse-scrip-master.js';
import { fetchBseTrustUnits } from '../scrapers/bse-trust-units.js';
import type { NseMasterRow } from '../scrapers/nse-equity-master.js';
import { isTrustUnits } from './listing-existence-match.js';
import type { ReportPage } from './chittorgarh-page-link-plan.js';
import { pageIdOfLink } from './chittorgarh-page-link-plan.js';
import { loadPageLinkRows } from './chittorgarh-page-link.js';
import { planLinkedPageChecks } from './linked-page-check.js';
import { foldListIdentity } from './list-name-fold.js';
import { ownListIsin } from './page-link-judge.js';
import { saveObservation, sqlRows, type IdentityDb } from './identity-db.js';
import { exchangeKeyFillWriteOptions } from './write-source-claims.js';

export const BSE_FILL_TOOL = 'identity-bse-key-fill';
/** An exchange or cover name proves a key only when it is the same name. */
const SAME_NAME = 0.97;
/** The kinds whose BSE code and ISIN are filled, and among which one code or ISIN belongs to one row. */
const KEY_FILL_TYPES_SQL = "('IPO', 'REITS', 'INVITS')";
/** An SM REIT is "<trust> - <scheme>" on the offer and only the scheme on BSE. */
const SCHEME_OF_TRUST = /\btrust\s*[-–—]\s*(.+)$/i;
const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as never;

export interface KeyRowLite {
  id: string; slug: string; name: string; status: string; isin: string | null; bseScripCode: string | null; cin: string | null;
  bseIpoNo: number | null; verifierUrl: string | null; isinTaken?: boolean; blocked?: boolean; offeringType?: string; closeDate?: string | null;
}

/** One exchange's own record of a security. An NSE-only issue has no BSE scrip code (OD-283). */
export type KeyScrip = Pick<BseScripRow, 'scripCode' | 'name' | 'isin' | 'sourceUrl'> & { exchange?: 'NSE'; od?: string };

const NSE_LIST_URL = {
  MAIN: 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv',
  SME: 'https://nsearchives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv',
  TRUST: undefined,
} as const;
export const nseListUrl = (board: NseMasterRow['board']): string | undefined => NSE_LIST_URL[board];

/** NSE's listed security with the list page's ISIN. Never by name: the ISIN is what the two readings share. */
export function nseScripFor(rows: readonly NseMasterRow[], listIsin: string | null): KeyScrip | null {
  if (!listIsin) return null;
  const hits = rows.filter((r) => r.isin === listIsin.toUpperCase());
  return hits.length === 1 ? { scripCode: '', name: hits[0].name, isin: hits[0].isin, sourceUrl: NSE_LIST_URL[hits[0].board], exchange: 'NSE' } : null;
}

/** The one active scrip that is this IPO's company: by the row's ISIN (else the list page's), else one near-exact name. */
export function scripFor(row: Pick<KeyRowLite, 'name' | 'isin'>, master: BseScripMaster, listIsin: string | null = null): BseScripRow | null {
  const isin = row.isin ?? listIsin;
  if (isin) return master.byIsin.get(isin.toUpperCase()) ?? null;
  const first = row.name.trim().slice(0, 2).toLowerCase();
  const hits = master.rows.filter((s) => s.name.trim().toLowerCase().startsWith(first) && nameSimilarity(row.name, s.name) >= SAME_NAME);
  return hits.length === 1 ? hits[0] : null;
}

/** The row and the scrip name the same issue. Only a trust unit may be named by its scheme alone, near-exactly. */
function sameIssue(rowName: string, scrip: KeyScrip & { group?: string }): boolean {
  // "Pine Labs (Pine Labs One)": a bracketed alias is not part of the company's name on the exchange.
  const names = [rowName, rowName.replace(/\([^)]*\)/g, ' ').trim()];
  if (names.some((n) => nameSimilarity(n, scrip.name) >= DEFAULT_IDENTITY_RULES['link.name_min'])) return true;
  const scheme = scrip.group === 'IF' ? SCHEME_OF_TRUST.exec(rowName)?.[1] : undefined;
  return !!scheme && nameSimilarity(scheme, scrip.name) >= SAME_NAME;
}

/**
 * Pure: the blanks this scrip may fill. A name alone never joins two records (OD-69): the scrip's ISIN must also be
 * the row's stored ISIN or the linked list page's, and the two names must be the same company.
 */
export function planKeyFill(row: KeyRowLite, scrip: (KeyScrip & { group?: string }) | null, listIsin: string | null): { bseScripCode?: string; isin?: string } {
  if (!scrip || !scrip.isin || (!scrip.scripCode && scrip.exchange !== 'NSE')) return {};
  if (![row.isin, listIsin].some((i) => i?.toUpperCase() === scrip.isin)) return {};
  if (!sameIssue(row.name, scrip)) return {};
  if (listIsin && listIsin.toUpperCase() !== scrip.isin) return {};
  if (row.isin && row.isin.toUpperCase() !== scrip.isin) return {};
  return {
    ...(row.bseScripCode || !scrip.scripCode ? {} : { bseScripCode: scrip.scripCode }),
    ...(row.isin ? {} : { isin: scrip.isin }),
  };
}

/** OD-283: recent rows, and any listed row that still has no identity at all. */
function keyFillWindow(rules: IdentityRules) {
  return sql`(COALESCE(i.listing_date, i.open_date) >= current_date - ${Math.ceil(rules['fill.recent_days'])}::int
    OR (COALESCE(i.isin, '') = '' AND COALESCE(i.bse_scrip_code, '') = ''
        AND COALESCE(i.listing_date, i.open_date) >= current_date - ${Math.ceil(rules['fill.unidentified_days'])}::int))`;
}

/** A floor on the list read-back, so January to March still reads the previous calendar year. */
const MIN_REPORT_LOOKBACK_DAYS = 120;

/** How far back the list report must be read to hold the page of every listed row still missing its ISIN. */
export async function keyFillReportLookbackDays(db: IdentityDb, rules: IdentityRules, today: string): Promise<number> {
  const [row] = sqlRows<{ oldest: string | null }>(await db.execute(sql`
    SELECT min(COALESCE(i.open_date, i.listing_date))::text AS oldest FROM ipos i
     WHERE i.offering_type IN ${sql.raw(KEY_FILL_TYPES_SQL)} AND i.hidden_at IS NULL AND i.status = 'LISTED'
       AND COALESCE(i.isin, '') = '' AND ${keyFillWindow(rules)}`));
  const age = row?.oldest ? Math.ceil((Date.parse(today) - Date.parse(row.oldest)) / 86_400_000) + 1 : 0;
  return Math.max(MIN_REPORT_LOOKBACK_DAYS, age);
}

async function recentKeyRows(db: IdentityDb, rules: IdentityRules, extraWhere = sql`TRUE`, types = "('IPO')", window = sql`COALESCE(i.listing_date, i.open_date) >= current_date - ${Math.ceil(rules['fill.recent_days'])}::int`): Promise<KeyRowLite[]> {
  return sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.company_name AS name, i.status::text AS status, i.isin, i.bse_scrip_code AS "bseScripCode",
           i.cin, i.close_date::text AS "closeDate", i.bse_ipo_no AS "bseIpoNo", i.verifier_url AS "verifierUrl", i.offering_type::text AS "offeringType", ${scraperWriteBlockSqlColumns()}
      FROM ipos i
     WHERE i.offering_type IN ${sql.raw(types)} AND i.hidden_at IS NULL
       AND (COALESCE(i.isin, '') = '' OR COALESCE(i.bse_scrip_code, '') = '' OR COALESCE(i.cin, '') = '')
       AND ${window}
       AND ${extraWhere}
     ORDER BY COALESCE(i.listing_date, i.open_date) DESC`)).map((r) => ({
    id: String(r.id), slug: String(r.slug), name: String(r.name), status: String(r.status), isin: (r.isin as string) || null,
    bseScripCode: (r.bseScripCode as string) || null, cin: (r.cin as string) || null,
    bseIpoNo: r.bseIpoNo == null ? null : Number(r.bseIpoNo), verifierUrl: (r.verifierUrl as string) ?? null,
    blocked: scraperWriteBlockedRaw(r as never).blocked, offeringType: String(r.offeringType), closeDate: (r.closeDate as string) ?? null,
  }));
}

/** Row id to the ISIN its linked list page prints, only for links that are the row's own (OD-252). */
async function ownListIsins(db: IdentityDb, rules: IdentityRules, pages: readonly ReportPage[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const byId = new Map(pages.filter((p) => p.isin).map((p) => [p.pageId, p]));
  if (byId.size === 0) return out;
  // Trust rows are checked for a shared or relaunched page exactly as IPO rows are.
  const rows = (await loadPageLinkRows(db)).map((r) => (r.trustRow ? { ...r, inScope: true } : r));
  const verdicts = new Map(planLinkedPageChecks(rows, pages, foldListIdentity).map((c) => [c.row.id, c.verdict]));
  for (const row of rows) {
    const pageId = pageIdOfLink(row.verifierUrl);
    const page = pageId ? byId.get(pageId) : undefined;
    const isin = page ? ownListIsin(row, page, verdicts.get(row.id), rules) : null;
    if (isin) out.set(row.id, isin);
  }
  return out;
}

export interface KeyFillResult {
  candidates: number; filled: Array<{ slug: string; fields: string[] }>; failed: string[]; refused: string[]; unproven: string[];
  /** A source read that failed: the cycle reports it and does not mark the day done. */
  sourceError?: string;
}

/** P2.5: BSE scrip code and ISIN of listed IPOs from BSE's scrip master, else the ISIN from NSE's equity list (OD-283). Fills blanks only; admin holds win. */
export async function runBseKeyFill(
  db: IdentityDb, redis: Redis | null, rules: IdentityRules, master: BseScripMaster, pages: readonly ReportPage[], today: string,
  fetchTrustUnits: typeof fetchBseTrustUnits = fetchBseTrustUnits,
  nseRows: readonly NseMasterRow[] = []
): Promise<KeyFillResult> {
  const listIsins = await ownListIsins(db, rules, pages);
  const rows = (await recentKeyRows(db, rules, sql`i.status = 'LISTED' AND (COALESCE(i.isin, '') = '' OR COALESCE(i.bse_scrip_code, '') = '')`, KEY_FILL_TYPES_SQL, keyFillWindow(rules))).filter((r) => !r.blocked);
  const out: KeyFillResult = { candidates: rows.length, filled: [], failed: [], refused: [], unproven: [] };
  const recorded = new Set(sqlRows<{ key: string }>(await db.execute(sql`SELECT claim_key AS key FROM identity_observations WHERE kind = 'KEY_UNPROVEN'`)).map((r) => r.key));
  // app-clock-ok: read time of the scrip master for the gate's provenance, never ordered against a database time
  const readAt = new Date();
  // BSE's scrip master has no trust units; they are read only when a trust row has an ISIN to look for.
  const isTrust = (r: KeyRowLite) => isTrustUnits({ company_name: r.name, offering_type: r.offeringType ?? 'IPO' });
  const wanted = new Set(rows.filter(isTrust).map((r) => (r.isin ?? listIsins.get(r.id))?.toUpperCase()).filter((i): i is string => !!i && !master.byIsin.has(i)));
  let trustMaster = master;
  if (wanted.size > 0) {
    try {
      const read = await fetchTrustUnits(today, wanted);
      trustMaster = indexBseScrips([...master.rows, ...read.units]);
      if (read.problem) out.sourceError = read.problem;
    } catch (error) {
      out.sourceError = error instanceof Error ? error.message : String(error);
    }
  }
  for (const row of rows) {
    const listIsin = listIsins.get(row.id) ?? null;
    const scrip: (KeyScrip & { group?: string }) | null = scripFor(row, isTrust(row) ? trustMaster : master, listIsin)
      ?? (isTrust(row) ? null : nseScripFor(nseRows, listIsin));
    const patch = planKeyFill(row, scrip, listIsin);
    if (Object.keys(patch).length === 0) {
      // A scrip that looks like this IPO but has no second reading is held and recorded once, never written.
      // An NSE-only issue with its ISIN is complete: there is no BSE code to prove.
      if (scrip && (!row.bseScripCode || !row.isin) && !(scrip.exchange === 'NSE' && row.isin)) {
        out.unproven.push(row.slug);
        if (!recorded.has(row.id)) await saveObservation(db, { kind: 'KEY_UNPROVEN', claimKey: row.id, ipoId: row.id, observedOn: today, payload: { slug: row.slug, scrip, listIsin } });
      }
      continue;
    }
    await writeExchangeKeys(db, redis, row, scrip!, patch, readAt, out);
  }
  return out;
}

/** Writes the blank keys one exchange record proves, with provenance, under the row lock; admin holds win. */
export async function writeExchangeKeys(
  db: IdentityDb, redis: Redis | null, row: KeyRowLite, scrip: KeyScrip,
  patch: { bseScripCode?: string; isin?: string }, readAt: Date, out: KeyFillResult
): Promise<void> {
  try {
    const written = await db.transaction(async (tx) => {
      // Blank means blank at write time, and one ISIN or scrip code belongs to one IPO row.
      const cur = sqlRows<{ isin: string | null; code: string | null; taken: boolean }>(await tx.execute(sql`
        SELECT isin, bse_scrip_code AS code,
               EXISTS (SELECT 1 FROM ipos o WHERE o.id <> ${row.id} AND o.offering_type IN ${sql.raw(KEY_FILL_TYPES_SQL)} AND (o.isin = ${scrip.isin || null} OR o.bse_scrip_code = ${scrip.scripCode || null})) AS taken
          FROM ipos WHERE id = ${row.id} FOR NO KEY UPDATE`))[0];
      if (!cur) return [];
      if (cur.taken) { out.refused.push(row.slug); return []; }
      const blank: Record<string, string> = {};
      if (patch.bseScripCode && !cur.code) blank.bseScripCode = patch.bseScripCode;
      if (patch.isin && !cur.isin) blank.isin = patch.isin;
      if (Object.keys(blank).length === 0) return [];
      const exchange = scrip.exchange ?? 'BSE';
      const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(row.id, blank as never, exchangeKeyFillWriteOptions(BSE_FILL_TOOL, exchange, scrip.sourceUrl, readAt));
      const stored = Object.keys(blank).filter((f) => !dropped.includes(f));
      for (const fieldName of stored) {
        const stamped = await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
          ipoId: row.id, tableName: 'ipos', fieldName, source: exchange, confidence: 95, previousValue: null, incomingValue: blank[fieldName],
          dataLineage: { tool: BSE_FILL_TOOL, method: exchange === 'NSE' ? 'NSE_EQUITY_LIST' : scrip.sourceUrl ? 'BSE_BHAVCOPY' : 'BSE_SCRIP_MASTER', scripName: scrip.name, od: scrip.od ?? (exchange === 'NSE' ? 'OD-283' : 'OD-248') }, updatedBy: BSE_FILL_TOOL,
        });
        if (!stamped) throw new Error(`provenance row of ${row.slug} ${fieldName} was not written; nothing written`);
      }
      return stored;
    });
    if (written.length === 0) return;
    out.filled.push({ slug: row.slug, fields: written });
    if (redis) {
      await new IPORepository(db, redis).invalidateIpoCache(row.id, row.slug);
      await redis.del(`ipo:detail:${row.slug}`).catch(() => undefined);
    }
  } catch (error) {
    out.failed.push(`${row.slug}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The stored offer document's cover, with the document it was read from. */
export type CoverReading = ProofReading & { documentType?: string; sourceUrl?: string | null };

export interface LookupReaders {
  master: BseScripMaster;
  /** NSE's equity lists, the exchange reading of an NSE-only listed issue. */
  nseRows?: readonly NseMasterRow[];
  /** The issue name on BSE's own issue page, for a row not yet listed. */
  readBseIssueName?: (bseIpoNo: number) => Promise<string | null>;
  /** The name and CIN the stored offer document's cover prints; null when there is none or it is unreadable. */
  readCover: (ipoId: string, companyName: string) => Promise<CoverReading | null>;
}

export interface LookupResult { looked: number; verdicts: Record<string, number>; filed: Array<{ slug: string; fields: string[] }>; failed: string[] }

const PROOF_TOOL = 'identity-proof-lookup';

/** Requirement 3.4 covers upcoming, open and closed-within-7-days IPOs (D177); `today` is the IST day. */
function isCurrent(row: KeyRowLite, today: string): boolean {
  if (row.status === 'WITHDRAWN') return false;
  if (row.status === 'UPCOMING' || row.status === 'OPEN') return true;
  const weekAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  return !!row.closeDate && row.closeDate >= weekAgo;
}

/**
 * OD-248 / OD-249: what the proof lookup answers for each recent row with a missing key. Without `filing` it only
 * records the answer. With it (requirement 3.4) a proven claim of a current IPO is written into the blank keys, and
 * one the readings disagree on without a majority is held for the admin.
 */
export async function runKeyLookup(
  db: IdentityDb, rules: IdentityRules, today: string, readers: LookupReaders, pages: readonly ReportPage[], filing?: { redis: Redis | null }
): Promise<LookupResult> {
  const cap = rules['lookup.daily_cap_per_claim'];
  const done = new Map(sqlRows<{ key: string; n: number }>(await db.execute(sql`
    SELECT claim_key AS key, count(*)::int AS n FROM identity_observations WHERE kind = 'KEY_PROOF' AND observed_on = ${today} GROUP BY 1`)).map((r) => [r.key, r.n]));
  const listIsins = await ownListIsins(db, rules, pages);
  const rows = (await recentKeyRows(db, rules)).filter((r) => (done.get(r.id) ?? 0) < cap).slice(0, rules['lookup.claims_per_run']);
  const out: LookupResult = { looked: 0, verdicts: {}, filed: [], failed: [] };
  for (const row of rows) {
    const listIsin = listIsins.get(row.id) ?? null;
    const scrip: KeyScrip | null = scripFor(row, readers.master) ?? nseScripFor(readers.nseRows ?? [], listIsin);
    let exchange: ProofReading | null = scrip ? { name: scrip.name, isin: scrip.isin || null, scripCode: scrip.scripCode || null } : null;
    let cover: CoverReading | null = null;
    const errors: string[] = [];
    try {
      if (!exchange && row.bseIpoNo && readers.readBseIssueName) {
        const name = await readers.readBseIssueName(row.bseIpoNo);
        exchange = name ? { name } : null;
      }
      cover = await readers.readCover(row.id, row.name);
    } catch (error) {
      // A source that could not be read is "not found", never a guess; its cause is kept.
      errors.push(error instanceof Error ? error.message : String(error));
    }
    const proof = proveKeys(row.name, exchange, cover, listIsin ? { isin: listIsin } : null);
    const label = proof.verdict === 'BIND' ? (proof.odd ? `BIND_ODD_${proof.odd.toUpperCase()}` : 'BIND') : proof.reason;
    out.verdicts[label] = (out.verdicts[label] ?? 0) + 1;
    out.looked++;
    let filed: string[] | undefined;
    if (filing && !row.blocked && isCurrent(row, today)) {
      try {
        if (proof.verdict === 'BIND') {
          const written = await fileProvenKeys(db, filing.redis, row, proof.keys, { exchange, cover, odd: proof.odd }, scrip);
          if ('takenBy' in written) {
            // 3.2: a code on two IPOs is held for the admin, never written.
            await holdProofClaim(db, row, `proof lookup: the proven ISIN ${proof.keys.isin ?? '-'} or BSE code ${proof.keys.scripCode ?? '-'} is already on ${written.takenBy}; nothing filed.`);
          } else {
            filed = written.fields;
            if (filed.length) out.filed.push({ slug: row.slug, fields: filed });
            await closeProofHold(db, row.id);
          }
        } else if (proof.reason === 'NO_MAJORITY' && (!row.isin || !row.cin)) {
          await holdProofClaim(db, row, `proof lookup NO_MAJORITY: exchange reads "${exchange?.name}", offer-document cover ${cover?.name ? `reads "${cover.name}"` : 'does not name the company'}; no third reading decides.`);
        }
      } catch (error) {
        const message = `${row.slug}: ${error instanceof Error ? error.message : String(error)}`;
        out.failed.push(message);
        errors.push(message);
      }
    }
    await saveObservation(db, { kind: 'KEY_PROOF', claimKey: row.id, ipoId: row.id, observedOn: today, payload: { slug: row.slug, exchange, cover, third: listIsin, proof, errors, ...(filed ? { filed } : {}) } });
  }
  return out;
}

/**
 * Writes the blank keys a proof gives, each with its source and both readings. A stored value is never replaced.
 * Writes nothing and names the other row when the proven ISIN or BSE code is already on another IPO.
 */
async function fileProvenKeys(
  db: IdentityDb, redis: Redis | null, row: KeyRowLite, keys: { isin: string | null; cin: string | null; scripCode: string | null },
  proofs: { exchange: ProofReading | null; cover: CoverReading | null; odd: 'exchange' | 'cover' | null }, scrip: KeyScrip | null
): Promise<{ fields: string[] } | { takenBy: string }> {
  // app-clock-ok: read time of the two proofs for the gate's provenance, never ordered against a database time
  const readAt = new Date();
  const exchange = scrip?.exchange ?? 'BSE';
  let takenBy: string | null = null;
  const stored = await db.transaction(async (tx) => {
    const cur = sqlRows<{ isin: string | null; code: string | null; cin: string | null; takenBy: string | null }>(await tx.execute(sql`
      SELECT isin, bse_scrip_code AS code, cin,
             (SELECT o.slug FROM ipos o WHERE o.id <> ${row.id} AND o.offering_type IN ${sql.raw(KEY_FILL_TYPES_SQL)} AND (o.isin = ${keys.isin} OR o.bse_scrip_code = ${keys.scripCode}) ORDER BY o.slug LIMIT 1) AS "takenBy"
        FROM ipos WHERE id = ${row.id} FOR NO KEY UPDATE`))[0];
    if (!cur) return [];
    if (cur.takenBy) { takenBy = cur.takenBy; return []; }
    const fields = [
      // Two IPOs of one company share its CIN, so the CIN has no "taken" test.
      { name: 'cin', value: keys.cin, blank: !cur.cin, source: 'DRHP', url: proofs.cover?.sourceUrl, winnerSource: proofs.cover?.documentType },
      // The cover's ISIN is filed only when it won two against one; it is then the document's value, not the exchange's.
      keys.isin === proofs.exchange?.isin?.toUpperCase()
        ? { name: 'isin', value: keys.isin, blank: !cur.isin, source: exchange, url: scrip?.sourceUrl, winnerSource: undefined }
        : { name: 'isin', value: keys.isin, blank: !cur.isin, source: 'DRHP', url: proofs.cover?.sourceUrl, winnerSource: proofs.cover?.documentType },
      { name: 'bseScripCode', value: keys.scripCode, blank: !cur.code, source: 'BSE', url: scrip?.sourceUrl, winnerSource: undefined },
    ].filter((f) => f.value && f.blank);
    const written: string[] = [];
    for (const source of new Set(fields.map((f) => f.source))) {
      const own = fields.filter((f) => f.source === source);
      const options = exchangeKeyFillWriteOptions(PROOF_TOOL, source === 'NSE' ? 'NSE' : 'BSE', own[0].url ?? undefined, readAt);
      const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(row.id, Object.fromEntries(own.map((f) => [f.name, f.value])) as never, {
        ...options, claim: { ...options.claim, source, winnerSource: own[0].winnerSource },
      });
      for (const f of own.filter((x) => !dropped.includes(x.name))) {
        const stamped = await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
          ipoId: row.id, tableName: 'ipos', fieldName: f.name, source: f.source as 'BSE', confidence: 95, previousValue: null, incomingValue: f.value!,
          dataLineage: { tool: PROOF_TOOL, method: 'PROOF_LOOKUP', od: 'OD-248', documentType: proofs.cover?.documentType, documentUrl: proofs.cover?.sourceUrl, proofs }, updatedBy: PROOF_TOOL,
        });
        if (!stamped) throw new Error(`provenance row of ${row.slug} ${f.name} was not written; nothing written`);
        written.push(f.name);
      }
    }
    return written;
  });
  if (stored.length && redis) {
    await new IPORepository(db, redis).invalidateIpoCache(row.id, row.slug);
    await redis.del(`ipo:detail:${row.slug}`).catch(() => undefined);
  }
  return takenBy ? { takenBy } : { fields: stored };
}

const proofHoldKey = (ipoId: string) => `proof:${ipoId}`;

/** One held claim per IPO, in the same list as every other hold: the holds step announces it (OD-256). */
async function holdProofClaim(db: IdentityDb, row: KeyRowLite, reason: string): Promise<void> {
  const key = proofHoldKey(row.id);
  await db.execute(sql`
    INSERT INTO identity_holds (claim_key, ipo_id, incoming_slug, claim, reason, candidates, first_seen_at, last_seen_at)
    SELECT ${key}, ${row.id}, ${row.slug}, ${JSON.stringify({ companyName: row.name })}::jsonb, ${reason}, ${JSON.stringify([{ id: row.id, slug: row.slug }])}::jsonb, now(), now()
     WHERE NOT EXISTS (SELECT 1 FROM identity_holds h WHERE h.claim_key = ${key} AND h.state = 'DECIDED')
    ON CONFLICT (claim_key) WHERE state = 'OPEN' DO UPDATE SET last_seen_at = excluded.last_seen_at, reason = excluded.reason`);
}

async function closeProofHold(db: IdentityDb, ipoId: string): Promise<void> {
  await db.execute(sql`UPDATE identity_holds SET state = 'RESOLVED', closed_at = now() WHERE claim_key = ${proofHoldKey(ipoId)} AND state = 'OPEN'`);
}

/**
 * Did the join reach this page's own company? A likeness proves nothing: null (unproven) unless the record's row
 * holds the page link or prints the same name. A join to any other page, a hold or a second page is not right.
 */
function rightJoin(join: EarlyJoin, record: Record<string, unknown>, page: EarlyRow): boolean | null {
  const own = pageIdOfLink(record.verifierUrl as string | null) === page.id
    || strictIdentityCompanyName(String(record.name)) === strictIdentityCompanyName(page.name);
  if (join.verdict !== 'BIND' || join.id !== page.id) return false;
  return own ? true : null;
}

const earlyFacts = (r: Record<string, unknown>): Omit<EarlyRow, 'id'> => ({
  name: String(r.name), segment: (r.segment as string | null) ?? null, openDate: (r.openDate as string | null) ?? null,
  closeDate: (r.closeDate as string | null) ?? null, priceMin: (r.priceMin as number | null) ?? null, priceMax: (r.priceMax as number | null) ?? null, status: (r.status as string | null) ?? null,
});

/** The requirement whose rule a stored verdict was judged by. */
const EARLY_RULE = '1.18';

export interface EarlyRecorderResult { recorded: string[]; binds: Array<{ pageId: string; slug: string; verdict: string; correct: boolean | null; twins: number }> }

/**
 * P2.9 recorder (OD-255 is not approved to run): the next N new list pages, and what the early-row bind would do
 * when the exchange record of each arrives. Writes observations only.
 */
export async function runEarlyRowRecorder(db: IdentityDb, rules: IdentityRules, today: string, pages: readonly ReportPage[]): Promise<EarlyRecorderResult> {
  const seen = sqlRows<{ key: string; payload: Record<string, unknown> }>(await db.execute(sql`SELECT claim_key AS key, payload FROM identity_observations WHERE kind = 'EARLY_ROW'`));
  const out: EarlyRecorderResult = { recorded: [], binds: [] };
  const rows = sqlRows<Record<string, unknown>>(await db.execute(sql`
    SELECT i.id::text AS id, i.slug, i.company_name AS name, i.segment::text AS segment, i.open_date::text AS "openDate",
           i.close_date::text AS "closeDate", i.price_range_min::float8 AS "priceMin", i.price_range_max::float8 AS "priceMax", i.status::text AS status,
           i.verifier_url AS "verifierUrl", (COALESCE(i.symbol, '') <> '' OR i.bse_ipo_no IS NOT NULL) AS "fromExchange"
      FROM ipos i WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND (i.open_date IS NULL OR i.open_date >= current_date - ${Math.ceil(rules['early.window_days'])}::int)`));
  const known = new Set(seen.map((s) => s.key));
  const pageNamesOfRows = new Set(rows.map((r) => pageIdOfLink(r.verifierUrl as string | null)).filter(Boolean));
  for (const p of pages) {
    if (known.size >= rules['early.sample_size']) break;
    if (known.has(p.pageId) || !p.openDate || !p.closeDate || p.openDate < today) continue;
    const payload = { name: p.name, openDate: p.openDate, closeDate: p.closeDate, issueSize: p.issueSize ?? null, rowExisted: pageNamesOfRows.has(p.pageId) || rows.some((r) => nameSimilarity(String(r.name), p.name) >= SAME_NAME) };
    await saveObservation(db, { kind: 'EARLY_ROW', claimKey: p.pageId, ipoId: null, observedOn: today, payload });
    seen.push({ key: p.pageId, payload });
    known.add(p.pageId);
    out.recorded.push(`${p.pageId}:${p.name}:${p.openDate}`);
  }
  const judged = new Map(sqlRows<{ key: string; ipoId: string | null; verdict: string | null; rule: string | null; right: boolean | null }>(await db.execute(sql`
    SELECT claim_key AS key, ipo_id::text AS "ipoId", payload->>'verdict' AS verdict, payload->>'rule' AS rule, payload->'correct' = 'true'::jsonb AS right FROM identity_observations WHERE kind = 'EARLY_BIND'`)).map((r) => [r.key, r]));
  // The list prints no price band: a page's band and dates come from the row made from it, once there is one.
  const early: EarlyRow[] = seen.map((s) => {
    const own = rows.find((r) => r.fromExchange !== true && pageIdOfLink(r.verifierUrl as string | null) === s.key);
    const listed: Omit<EarlyRow, 'id'> = { name: String(s.payload.name), openDate: s.payload.openDate as string, closeDate: (s.payload.closeDate as string | null) ?? null };
    return { ...(own ? earlyFacts(own) : listed), name: listed.name, id: s.key };
  });
  for (const e of early) {
    // A verdict stored under an earlier rule says nothing about this one.
    const before = judged.get(e.id)?.rule === EARLY_RULE ? judged.get(e.id) : undefined;
    if (before?.right) continue;
    // The exchange record of this issue: the row holding the page, else one the rule does not call another company.
    const exchangeRows = rows.filter((r) => r.fromExchange === true);
    const alike = exchangeRows.map((row) => ({ row, ...judgeEarlyPage(earlyFacts(row), e, rules) })).filter((c) => c.verdict !== 'NO');
    const record = exchangeRows.find((r) => pageIdOfLink(r.verifierUrl as string | null) === e.id)
      ?? (alike.find((c) => c.relation === 'SAME') ?? alike[0])?.row;
    // A held page is judged again on every run; any other verdict not proven right when a different record appears.
    if (!record || (before?.ipoId === String(record.id) && !before.verdict?.startsWith('HOLD'))) continue;
    const pagesNow: JoinRow[] = early.map((p) => ({ ...p, early: true, unkeyed: true }));
    const sampled = new Set(early.map((p) => p.id));
    const others: JoinRow[] = rows.filter((r) => r.id !== record.id && !sampled.has(pageIdOfLink(r.verifierUrl as string | null) ?? ''))
      .map((r) => ({ ...earlyFacts(r), id: `row:${String(r.id)}`, early: false, unkeyed: r.fromExchange !== true }));
    const join = decideEarlyJoin(earlyFacts(record), [...pagesNow, ...others], rules);
    const twins = rows.filter((r) => r.id !== record.id && nameSimilarity(String(r.name), String(record.name)) >= SAME_NAME).length;
    if (judged.has(e.id)) await db.execute(sql`DELETE FROM identity_observations WHERE kind = 'EARLY_BIND' AND claim_key = ${e.id}`);
    const result = { pageId: e.id, slug: String(record.slug), verdict: join.verdict === 'BIND' ? `BIND ${join.id}` : join.verdict === 'HOLD' ? `HOLD ${join.reason}` : 'OWN_PAGE', correct: rightJoin(join, record, e), twins };
    await saveObservation(db, { kind: 'EARLY_BIND', claimKey: e.id, ipoId: String(record.id), observedOn: today, payload: { ...result, pageName: e.name, rule: EARLY_RULE } });
    out.binds.push(result);
  }
  return out;
}
