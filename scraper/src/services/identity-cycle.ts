// The identity step of a data-job wake (M-ID): held claims every time, the daily work once per IST day.
import { documentPath, getStoreDir } from './document-store.js';
import { extractCoverText } from './pdf-cover-text.js';
import { coverNameJudgeable, coverNamesCompany } from './document-download-verifier.js';
import { namesIssuerWhole } from './document-issuer-proof.js';
import { collectReportPagesFor, type IdentityCycleDeps } from './identity-cycle-types.js';
import { recheckHolds, syncHolds } from './identity-holds-job.js';
import { runListingDebutKeyFill } from './listing-debut-key.js';
import { keyFillReportLookbackDays, runBseKeyFill, runEarlyRowRecorder, runKeyLookup, type CoverReading } from './identity-daily.js';
import { loadIdentityRules, saveObservation, sqlRows, type IdentityDb } from './identity-db.js';
import type { BseScripMaster } from '../scrapers/bse-scrip-master.js';
import type { NseMasterRow } from '../scrapers/nse-equity-master.js';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import { FEATURE_FLAGS } from '../config/feature-flags.js';

const MAX_COVER_BYTES = 40 * 1024 * 1024;

/** A printed CIN; a cover may space it inside ("U12345 MH2015PLC123456"). */
const PRINTED_CIN = /(?<![A-Z0-9])[LU](?:[ \t\u00a0]*\d){5}(?:[ \t\u00a0]*[A-Z]){2}(?:[ \t\u00a0]*\d){4}(?:[ \t\u00a0]*[A-Z]){3}(?:[ \t\u00a0]*\d){6}(?![A-Z0-9])/g;
const CIN_LABEL = /(?:\bCIN|CORPORATE\s+IDENTI(?:TY|FICATION)\s+(?:NUMBER|NO\b))[\s.:#\u2013\u2014-]*$/;
/** Where a cover starts to speak of somebody else. "Registrar of Companies" is not the offer's registrar. */
const OTHER_PARTY = /LEAD\s+MANAGER|BOOK[\s-]+RUNNING|\bBRLM|REGISTRAR(?!\s+OF\b)|OUR\s+PROMOTERS?\b|PROMOTERS?\s+OF\b|PROMOTERS?\s*:|SELLING\s+SHAREHOLDER|MARKET\s+MAKER|UNDERWRITER|BANKER|AUDITOR|SUBSIDIAR|GROUP\s+COMPAN|HOLDING\s+COMPANY|SYNDICATE|MONITORING\s+AGENCY/;
const FORMER_NAME = /FORMERLY|ERSTWHILE|ORIGINALLY|PREVIOUSLY|EARLIER|KNOWN\s+AS|NAME\s+AND\s+STYLE|UNDER\s+THE\s+NAME|CHANGED\s+(?:FROM|TO)/;

/** Page numbers and footnote marks stick to the last word of a name ("LIMITED2"). */
const coverTextOf = (text: string) => text.replace(/\b(limited|ltd)\d+/gi, '$1');

/** The last company named before a number, former names aside, is this one. */
function standsUnderOwnName(before: string, after: string, companyName: string): boolean {
  const ends = [...before.matchAll(/\b(?:LIMITED|LTD)\b/g)].map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
  for (let i = ends.length - 1; i >= 0; i--) {
    const { start, end } = ends[i];
    // "a private limited company" names nobody.
    if (/(?:PRIVATE|PUBLIC)\s+$/.test(before.slice(0, start)) && /^\s+(?:COMPANY(?!\s+SECRETARY)|LIABILITY)/.test(before.slice(end))) continue;
    const own = before.slice(i === 0 ? 0 : ends[i - 1].end, end);
    if (namesIssuerWhole(own, companyName)) return true;
    if (!FORMER_NAME.test(own)) return false;
  }
  if (ends.length > 0) return true; // only former names above: the title is a logo
  // No company above the number (a cover header): the first one named under it must be this one.
  const named = /\b(?:LIMITED|LTD)\b/.exec(after);
  return !named || namesIssuerWhole(after.slice(0, named.index + named[0].length), companyName);
}

/**
 * The issuer's own CIN as its cover prints it, or null: never merely the first CIN on the page, which may be the
 * registrar's or a lead manager's. It must be labelled, stand before any other party, under this company's name,
 * on a page that prints that name whole, and be the only such number.
 */
export function issuerCinOnCover(coverText: string, companyName: string): string | null {
  const text = coverTextOf(coverText);
  if (!namesIssuerWhole(text, companyName)) return null;
  const upper = text.toUpperCase();
  const limit = OTHER_PARTY.exec(upper)?.index ?? upper.length;
  const own = new Set<string>();
  for (const m of upper.matchAll(PRINTED_CIN)) {
    const before = upper.slice(0, m.index);
    if (m.index! < limit && CIN_LABEL.test(before) && standsUnderOwnName(before, upper.slice(m.index! + m[0].length), companyName)) own.add(m[0].replace(/\s+/g, ''));
  }
  return own.size === 1 ? [...own][0] : null;
}

/** The company the cover names, if it is this one. A short name must be printed whole, as a name of its own. */
export function coverNameOf(coverText: string, companyName: string): string | null {
  const text = coverTextOf(coverText);
  const named = coverNameJudgeable(companyName) ? coverNamesCompany(text, companyName) : namesIssuerWhole(text, companyName);
  return named ? companyName : null;
}

/** Page 1 of the newest stored offer document: the name it carries and the CIN that is the company's own. */
export async function readStoredCover(db: IdentityDb, ipoId: string, companyName: string): Promise<CoverReading | null> {
  const docs = sqlRows<{ type: string; sha256: string; url: string | null }>(await db.execute(sql`
    SELECT type::text AS type, sha256, url FROM documents
     WHERE ipo_id = ${ipoId} AND is_active IS NOT FALSE AND sha256 IS NOT NULL AND type::text IN ('PROSPECTUS','RHP','DRHP')
     ORDER BY CASE type::text WHEN 'PROSPECTUS' THEN 1 WHEN 'RHP' THEN 2 ELSE 3 END LIMIT 3`));
  for (const d of docs) {
    const file = documentPath(ipoId, d.type, d.sha256, getStoreDir());
    let size: number;
    try { size = fs.statSync(file).size; } catch { continue; } // purged from the store
    if (size > MAX_COVER_BYTES) continue;
    const cover = await extractCoverText(fs.readFileSync(file));
    if (cover.usable === false) continue;
    return { name: coverNameOf(cover.text, companyName), cin: issuerCinOnCover(cover.text, companyName), documentType: d.type, sourceUrl: d.url };
  }
  return null;
}

// The IPOs whose daily file failed today, kept so a later wake tries only their code fill again.
const DEBUT_RETRY = 'DEBUT_RETRY';

async function pendingDebutRetry(db: IdentityDb, today: string): Promise<string[]> {
  const [row] = sqlRows<{ payload: { ids: string[] } }>(await db.execute(sql`
    SELECT payload FROM identity_observations WHERE kind = ${DEBUT_RETRY} AND observed_on = ${today}`));
  return row?.payload.ids ?? [];
}

async function debutFill(deps: IdentityCycleDeps, errors: string[], master: BseScripMaster | null, nseRows: readonly NseMasterRow[], only?: readonly string[]) {
  const result = await runListingDebutKeyFill(deps.db, deps.redis, { master, nseRows }, deps.today, deps.fetchDailyFile, only);
  await deps.db.execute(sql`DELETE FROM identity_observations WHERE kind = ${DEBUT_RETRY}`);
  if (result.unread.length) await saveObservation(deps.db, { kind: DEBUT_RETRY, claimKey: DEBUT_RETRY, ipoId: null, observedOn: deps.today, payload: { ids: result.unread } });
  if (result.sourceError) errors.push(`identity debut-key-fill: ${result.sourceError}`);
  return result;
}

export interface IdentityCycleResult { success: boolean; errors: string[] }

export async function runIdentityCycle(deps: IdentityCycleDeps): Promise<IdentityCycleResult> {
  const errors: string[] = [];
  const part = async (name: string, fn: () => Promise<unknown>) => {
    try {
      deps.logger.info({ part: name, result: await fn() }, 'Identity cycle: part complete');
      return true;
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } })?.cause;
      errors.push(`identity ${name}: ${error instanceof Error ? error.message : String(error)}${cause?.message ? ` (${cause.code ?? ''} ${cause.message})` : ''}`);
      return false;
    }
  };
  const rules = await loadIdentityRules(deps.db);
  await part('holds', async () => {
    await syncHolds(deps.db, rules);
    const result = await recheckHolds(deps.db, rules, deps.now, deps.notify);
    if (result.notifyFailed.length) errors.push(`identity holds: notice not delivered for ${result.notifyFailed.join(', ')}`);
    return result;
  });
  if (!(await deps.dailyDue())) {
    const unread = await pendingDebutRetry(deps.db, deps.today);
    // NSE listings were matched by the daily run, so a retry needs only the scrip master and the failed files.
    if (unread.length) await part('debut-key-retry', async () => debutFill(deps, errors, await deps.fetchScripMaster(), [], unread));
    return { success: errors.length === 0, errors };
  }

  let ok = true;
  let pages: Awaited<ReturnType<typeof collectReportPagesFor>> = [];
  ok = (await part('list', async () => { const lookbackDays = await keyFillReportLookbackDays(deps.db, rules, deps.today); pages = await collectReportPagesFor(deps, lookbackDays, (years) => { errors.push(`identity list: report 82 could not be read for ${years.join(', ')}`); ok = false; }); return { pages: pages.length, lookbackDays }; })) && ok;
  let nseRows: Awaited<ReturnType<IdentityCycleDeps['fetchNseMaster']>>['rows'] = [];
  ok = (await part('nse-master', async () => {
    nseRows = (await deps.fetchNseMaster()).rows;
    // The master reader drops a list it could not fetch; a short list only loses hits, but the day is not done.
    for (const board of ['MAIN', 'SME'] as const) if (!nseRows.some((r) => r.board === board)) throw new Error(`NSE ${board} equity list gave no row`);
    return { securities: nseRows.length };
  })) && ok;
  let master: Awaited<ReturnType<IdentityCycleDeps['fetchScripMaster']>> | null = null;
  ok = (await part('scrip-master', async () => { master = await deps.fetchScripMaster(); return { scrips: master.rows.length }; })) && ok;
  if (master) {
    const scrips = master;
    ok = (await part('bse-key-fill', async () => {
      const result = await runBseKeyFill(deps.db, deps.redis, rules, scrips, pages, deps.today, deps.fetchTrustUnits, nseRows);
      if (result.sourceError) { errors.push(`identity bse-key-fill: ${result.sourceError}`); ok = false; }
      return result;
    })) && ok;
    ok = (await part('key-lookup', async () => {
      const result = await runKeyLookup(deps.db, rules, deps.today, {
        master: scrips,
        nseRows,
        readBseIssueName: deps.readBseIssueName,
        readCover: (ipoId, name) => readStoredCover(deps.db, ipoId, name),
      }, pages, FEATURE_FLAGS.ENABLE_PROOF_LOOKUP_FILING ? { redis: deps.redis } : undefined);
      if (result.failed.length) { errors.push(`identity key-lookup: ${result.failed.join('; ')}`); ok = false; }
      return result;
    })) && ok;
  }
  // Outside the block above: NSE listings need no scrip master. A failed daily file never holds the whole day.
  ok = (await part('debut-key-fill', () => debutFill(deps, errors, master, nseRows))) && ok;
  if (pages.length) ok = (await part('early-row-recorder', () => runEarlyRowRecorder(deps.db, rules, deps.today, pages))) && ok;
  if (ok) await deps.markDailyRan();
  return { success: errors.length === 0, errors };
}
