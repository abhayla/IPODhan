// Harness for the first-ten-fields tests (row E-tests-first-ten). Test code only: run.sh copies it into scraper/tests/integration/.
// Feeds each source's INPUT to the real live save path, then reads the stored row and the real IPO page.
// No DEPLOY_SLOT (the local database name refuses it): the switches that are ON in production by code are set by name.
process.env.ENABLE_IPO_MAX_APPLICANTS = 'true';
process.env.ENABLE_IPO_SHARE_COUNTS = 'true';
process.env.ENABLE_IPO_SELLING_SHAREHOLDERS = 'true';
process.env.ENABLE_DOC_STRENGTHS = 'true';
process.env.ENABLE_IPO_STRENGTHS = 'true';
process.env.ENABLE_DOC_OBJECTS_QUOTED = 'true';
process.env.ENABLE_DOC_ISSUE_SIZE_SHARES = 'true';
process.env.ENABLE_DOC_SHARE_COUNTS = 'true';
process.env.ENABLE_DOC_SELLING_SHAREHOLDERS = 'true';
process.env.ENABLE_DOC_RESERVATION = 'true';
process.env.ENABLE_DOC_ABOUT = 'true';
process.env.ENABLE_DOCUMENT_FINANCIAL_TABLES = 'true';
process.env.ENABLE_CHITTORGARH_VALUE_FILL = 'true';
process.env.ENABLE_DATA_CONSOLIDATION = 'true';        // PROD-REQUIRED-TRUE in code
process.env.CONSOLIDATION_PERCENTAGE = '100';         // LIVE-GATE: the deploy refuses 0 on prod; 100 assumed
process.env.ENABLE_FILING_AUTO_PERSIST = 'true';       // seen on live
process.env.ENABLE_SME_FILING_AUTO_PERSIST = 'true';   // seen on live
process.env.ENABLE_FIELD_PLAN_WALK = 'true';           // seen on live
process.env.ENABLE_FIELD_PLAN = 'true';                // assumed (walk needs it)
process.env.ENABLE_BSE_API = 'true';                   // assumed (the HTML scraper is dead)
process.env.ENABLE_SOURCE_TRACKING = 'true';           // assumed
process.env.ENABLE_CONFLICT_DETECTION = 'true';        // assumed
// WRITE_GATE_ENFORCE_*: left unset = not enforced (documents/fill jobs/status/admin seen off; main merge not shown)

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';

export type Src = 'NSE' | 'BSE' | 'CG' | 'DOC';
export type Type = 'MB' | 'NSE' | 'BSE';

export async function load() {
  const shared = await import('@ipodhan/shared');
  const schema = await import('@ipodhan/shared/db/schema');
  const nse = await import('../../src/scrapers/nse-api-client.js');
  const bse = await import('../../src/scrapers/bse-api-scraper.js');
  const nseO = await import('../../src/scrapers/nse-scraper-orchestrator-v2.js');
  const bseO = await import('../../src/scrapers/bse-scraper-orchestrator-v2.js');
  const cgO = await import('../../src/scrapers/chittorgarh-orchestrator-v2.js');
  const fap = await import('../../src/services/filing-auto-persist.js');
  await shared.db.execute(sql`truncate table ipos cascade`);
  return { db: shared.db, redis: shared.getRedisClient(), schema, nse, bse, nseO, bseO, cgO, fap };
}
export type Env = Awaited<ReturnType<typeof load>>;

// Dates move with today (IST), so no test goes stale.
export const day = (n: number) => new Date(Date.now() + 5.5 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
export type Phase = 'UPCOMING' | 'OPEN' | 'CLOSED';
export const window = (p: Phase) => p === 'UPCOMING' ? { open: day(8), close: day(10) } : p === 'OPEN' ? { open: day(-3), close: day(3) } : { open: day(-14), close: day(-12) };
export const base = (t: Type, p: Phase = 'OPEN') => ({
  floor: 100, cap: 105,
  lot: t === 'MB' ? 140 : 1200,
  shares: t === 'MB' ? 50_000_000 : 3_000_000,
  ...window(p),
});
export type Vals = ReturnType<typeof base> & { lm?: string[]; registrar?: string; issueType?: string; phase: Phase };

let seq = 0;
const nseDate = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${d}-${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m - 1]}-${y}`;
};

export interface Ipo { id: string; slug: string; name: string; type: Type; symbol: string; n: number; phase: Phase }

// Invented company names, a different one per case, so identity matching never joins two cases.
const word = (k: number) => { const a = 'BCDFGHJKLMNPRSTVWZ'; return a[k % a.length] + 'a' + a[Math.floor(k / a.length) % a.length] + 'i' + a[(k * 7) % a.length] + 'on'; };
export const inventName = () => { seq += 1; return { n: seq, name: `${word(seq)} ${word(seq * 13 + 5)} Industries Limited` }; };

export async function seedIpo(env: Env, type: Type, phase: Phase = 'OPEN', extra: Record<string, unknown> = {}, details?: Record<string, unknown>): Promise<Ipo> {
  const { n, name } = inventName();
  const slug = name.toLowerCase().replace(/ /g, '-');
  const symbol = `PX${n}Q`;
  const id = randomUUID();
  await env.db.insert(env.schema.ipos).values({
    id, companyName: name, slug, symbol, segment: type === 'MB' ? 'MAINBOARD' : 'SME', offeringType: 'IPO', status: phase,
    listingExchanges: type === 'MB' ? ['NSE', 'BSE'] : [type], ...extra,
  } as never);
  if (details) await env.db.insert(env.schema.ipoDetails).values({ ipoId: id, dataSource: 'NSE', ...details } as never);
  return { id, slug, name, type, symbol, n, phase };
}
async function runOrchestrator(Ctor: new () => any, rec: unknown) {
  class Fed extends (Ctor as new () => any) {
    async scrapeData() { return { ipos: [rec], subscriptions: [] }; }
  }
  const r = await new Fed().run();
  return { updated: r.iposUpdated, inserted: r.iposInserted, failed: r.iposFailed, skipped: r.iposSkipped, errors: r.errors };
}

/** NSE: raw API row -> real transformIPOData -> real NSE orchestrator. */
export async function nseSource(env: Env, ipo: Ipo, v: Partial<Vals>) {
  const b = { ...base(ipo.type, ipo.phase), ...v };
  const raw = {
    companyName: ipo.name, symbol: ipo.symbol, series: ipo.type === 'MB' ? 'EQ' : 'SME', platform: ipo.type === 'MB' ? 'MAINBOARD' : 'SME',
    issuePrice: `Rs.${b.floor} to Rs.${b.cap}`, issueStartDate: nseDate(b.open), issueEndDate: b.close ? nseDate(b.close) : undefined, issueType: v.issueType, status: ipo.phase === 'CLOSED' ? 'Closed' : ipo.phase === 'UPCOMING' ? 'Forthcoming' : 'Active',
    noOfSharesOffered: String(b.shares), lotSize: String(b.lot), faceValue: '10',
  };
  return runOrchestrator(env.nseO.NSEScraperOrchestratorV2 as never, env.nse.transformIPOData(raw, 'ipo'));
}

/** BSE: raw list + detail rows -> real mapBSEToScrapedIPO -> real BSE orchestrator. */
export async function bseSource(env: Env, ipo: Ipo, v: Partial<Vals> & { rawStart?: string }) {
  const b = { ...base(ipo.type, ipo.phase), ...v };
  const list = {
    Scrip_name: ipo.name, Start_Dt: v.rawStart ?? `${b.open}T00:00:00`, End_Dt: `${b.close}T00:00:00`, Status: ipo.phase === 'UPCOMING' ? 'F' : 'L', IR_flag: 'IPO',
    IR_FLAG_FULL: 'Book Building', IPO_NO: 9000 + ipo.n, Scrip_cd: 500000 + ipo.n,
  };
  const detail = {
    IPO_NO: String(9000 + ipo.n), ScripCode: String(500000 + ipo.n), ScripName: ipo.name, Symbol: ipo.symbol,
    Issue_Period: '', Issue_Size_No_of_shares: String(b.shares), Price_Band: `${b.floor}.00-${b.cap}.00`, Face_Value: '10.00',
    Market_Lot: String(b.lot), Book_Running_Lead_Manager: v.lm ? v.lm.join('#') : '', Registrar: v.registrar ?? '',
  };
  return runOrchestrator(env.bseO.BSEScraperOrchestratorV2 as never, env.bse.mapBSEToScrapedIPO(list as never, detail as never));
}

/** Chittorgarh list record (the shape chittorgarh-scraper.ts:673 builds; it carries no lot size) -> real CG orchestrator. */
export async function cgSource(env: Env, ipo: Ipo, v: Partial<Vals>) {
  const b = { ...base(ipo.type, ipo.phase), ...v };
  const rec = {
    companyName: ipo.name, issueSize: b.shares * b.floor, priceRangeMin: b.floor, priceRangeMax: b.cap, openDate: b.open, closeDate: b.close,
    verifierUrl: `https://www.chittorgarh.com/ipo/${ipo.slug.replace(/-industries-limited$/, '')}-ipo/${4000 + ipo.n}/`,
    listingExchange: ipo.type === 'MB' ? 'BOTH' : ipo.type, segment: ipo.type === 'MB' ? 'MAINBOARD' : 'SME', offeringType: 'IPO', status: ipo.phase,
    leadManagers: v.lm, dataSource: 'CHITTORGARH',
  };
  return runOrchestrator(env.cgO.ChittorgarhScraperOrchestratorV2 as never, rec);
}

export const cell = (value: unknown) => ({ value, check: { passed: true }, page: 3, quote: typeof value === 'object' ? JSON.stringify(value) : String(value), source_text: 'TEXT' });
let docSeq = 0;
// Each stored document keeps its own reading: a later cycle that re-reads an earlier document gets THAT document's values.
const readings = new Map<string, unknown>();
const store = join(tmpdir(), 't10-store');
mkdirSync(store, { recursive: true });

/** Offer document: the reader's output object -> the real live route processPendingFilings (select, persist, receipts, status).
 *  Only the Python reader is replaced by the fed object. */
export async function docSource(env: Env, ipo: Ipo, fields: Record<string, unknown>, docType: 'PRICE_BAND_AD' | 'RHP' | 'DRHP' | 'PROSPECTUS' = 'RHP') {
  docSeq += 1;
  const sha = docSeq.toString(16).padStart(8, '0').padEnd(64, 'a'); // the stored file name uses the first 8 characters
  await env.db.insert(env.schema.documents).values({ ipoId: ipo.id, type: docType, url: `https://example.com/${ipo.slug}-${docSeq}.pdf`, title: docType, sha256: sha } as never);
  const extraction = {
    doc_type: docType, unit: 'MILLION', fiscal_years: [2024, 2025, 2026], ocr_pages: [],
    fields: Object.fromEntries(Object.entries(fields).map(([k, x]) => [k, cell(x)])),
  };
  readings.set(sha, extraction);
  const deps = env.fap.buildAutoPersistDeps(env.redis as never);
  let summary: any = null;
  const real = deps.persistFiling;
  deps.persistFiling = (async (...a: any[]) => (summary = await (real as any)(...a))) as never;
  deps.runExtractor = ((a: { pdfPath: string }) => {
    const hit = [...readings].find(([k]) => a.pdfPath.includes(k.slice(0, 8)));
    if (!hit) throw new Error(`no reading for ${a.pdfPath}`);
    return { ok: true, extraction: hit[1] };
  }) as never;
  deps.fileExists = () => true;
  deps.storeDir = store;
  const [row] = await env.db.select().from(env.schema.ipos).where(eq(env.schema.ipos.id, ipo.id));
  const r = await env.fap.processPendingFilings(row as never, deps);
  return { persisted: r.persisted, failed: r.failed, skippedDocs: r.persisted ? undefined : r.skipped,
    refused: summary?.refusals?.map((x: any) => `${x.fieldName}:${x.ruleId}`), skipped: summary?.skipped_failed_check, lower: summary?.skipped_lower_priority };
}

export async function stored(env: Env, ipo: Ipo) {
  const one = async (t: any) => (await env.db.select().from(t).where(eq(t.ipoId, ipo.id)))[0];
  const [row] = await env.db.select().from(env.schema.ipos).where(eq(env.schema.ipos.id, ipo.id));
  const det = await one(env.schema.ipoDetails);
  const fd = await one(env.schema.financialData);
  const st: any[] = await env.db.select().from(env.schema.financialStatements).where(eq(env.schema.financialStatements.ipoId, ipo.id));
  // Profit in rupees million whatever unit the row is stored in, so a unit change is not read as a value change.
  const p26 = st.find((s) => s.fiscalYear === 2026 && s.pat !== null);
  const pat = p26 ? Math.round(Number(p26.pat) * (p26.unit === 'CRORE' ? 10 : p26.unit === 'LAKH' ? 0.1 : 1) * 100) / 100 : null;
  return {
    band: [row.priceRangeMin === null ? null : Number(row.priceRangeMin), row.priceRangeMax === null ? null : Number(row.priceRangeMax)],
    lot: row.lotSize as number | null, open: row.openDate as string | null, close: row.closeDate as string | null,
    size: row.issueSize === null ? null : Number(row.issueSize), lm: (row.leadManagers?.length ? row.leadManagers : null) as string[] | null,
    registrar: (row.registrar ?? null) as string | null, marketMaker: (det?.marketMakerName ?? null) as string | null,
    officer: (det?.complianceOfficer ?? null) as string | null,
    refund: (det?.initiationOfRefundsDate ?? null) as string | null, credit: (det?.creditOfSharesDate ?? null) as string | null,
    basis: (det?.basisOfAllotmentDate ?? null) as string | null, retail: (det?.retailSharesOffered ?? null) as number | null,
    holding: fd?.promoterHoldingPreIssue == null ? null : Number(fd.promoterHoldingPreIssue), pat,
  };
}

/** Each source's saved answer for this IPO (spec S2, D4/D34: one row per source). */
export async function sourceRows(env: Env, ipo: Ipo): Promise<Array<{ type: string; fields: string }>> {
  const r = await env.db.execute(sql`select source_type, fields::text as fields from ipo_source_rows where ipo_id = ${ipo.id}::uuid`);
  return r.rows.map((x: any) => ({ type: x.source_type, fields: x.fields }));
}

const FIX = () => join(process.cwd(), 'tests/fixtures/chittorgarh');
const quiet = { info: () => {}, warn: () => {} };
const fixture = (f: string) => readFileSync(join(FIX(), f), 'utf8');

/** A saved real Chittorgarh page is used as a template only: its company name is replaced by the invented one. */
async function template(file: string, ipo: Ipo) {
  const { readChittorgarhIssuerPageName } = await import('../../src/scrapers/chittorgarh-detail-issuer-contact.js');
  const html = fixture(file);
  const real = readChittorgarhIssuerPageName(html)!;
  const stem = (s: string) => s.replace(/\s+(Ltd\.?|Limited)$/i, '');
  return html.split(stem(real)).join(stem(ipo.name)).split(stem(real).toUpperCase()).join(stem(ipo.name).toUpperCase());
}

/** The dates the structure-fill page template prints (opens, closes, refunds). */
export const CG_DATES = { open: '2026-08-27', close: '2026-08-31', allotment: '2026-09-01', refund: '2026-09-02' };

export async function seedCg(env: Env, type: Type, extra: Record<string, unknown> = {}, details?: Record<string, unknown>): Promise<Ipo> {
  const ipo = await seedIpo(env, type, 'CLOSED', { openDate: CG_DATES.open, closeDate: CG_DATES.close, priceRangeMax: '90', ...extra }, details);
  await env.db.update(env.schema.ipos).set({ verifierUrl: `https://www.chittorgarh.com/ipo/cg-structure/${7_000_000 + ipo.n}/` } as never).where(eq(env.schema.ipos.id, ipo.id));
  return ipo;
}

/** The daily "issue structure" Chittorgarh fill (refund date, reserved shares). */
export async function cgStructure(env: Env, ipo: Ipo, edit: (html: string) => string = (h) => h) {
  const shared = await import('@ipodhan/shared');
  const { filterPatchUnderHold } = await import('@ipodhan/shared/services/field-hold');
  const job = await import('../../src/services/chittorgarh-issue-structure-fill.js');
  const html = edit(await template('chittorgarh-kwick-forensic-solutions-detail.html', ipo));
  const d = job.makeIssueStructureFillDeps({ db: env.db, redis: env.redis as never, filterPatchUnderHold: filterPatchUnderHold as never,
    fieldSources: new shared.FieldSourcesRepository(env.db, env.redis as never) as never, fetchHtml: async () => html, listPages: async () => [], logger: quiet, today: () => '2026-09-05' } as never);
  const candidates = (await d.loadCandidates()).filter((c: any) => c.id === ipo.id);
  await env.redis.del(`cg-issue-structure:last-tried:${ipo.id}`);
  const r: any = await job.runIssueStructureFillJob({ ...d, loadCandidates: async () => candidates, lastTriedAt: async () => null, pageIsOwn: async () => true } as never);
  return { candidates: candidates.length, failed: r.failed };
}
export const cgRefund = (long?: string) => (x: string) => long === undefined ? x : x.replace(/(timetable_refunds_dt\\?":\\?")[^"\\]+/g, `$1${long}`);

/** The daily Chittorgarh value fill (profit). */
export async function cgValue(env: Env, ipo: Ipo, edit: (html: string) => string = (h) => h) {
  const job = await import('../../src/services/chittorgarh-value-fill.js');
  const html = edit(await template('chittorgarh-dove-soft-detail-2026-10-03.html', ipo));
  const d = job.makeChittorgarhValueFillDeps({ db: env.db as never, redis: env.redis as never, fetchHtml: async () => html, logger: quiet });
  await env.redis.flushall();
  const r: any = await job.runChittorgarhValueFill({ ...d, pageIsOwn: async () => true,
    loadCandidates: async () => [{ ipoId: ipo.id, slug: ipo.slug, companyName: ipo.name, verifierUrl: 'https://www.chittorgarh.com/ipo/x/1/', current: true }] } as never);
  return { failed: r.failed, filled: r.filled };
}

/** Stored text of the filing (what the fill compares a Chittorgarh figure against). */
export async function filingText(env: Env, ipo: Ipo, lines: string[]) {
  let [doc] = await env.db.select().from(env.schema.documents).where(eq(env.schema.documents.ipoId, ipo.id));
  if (!doc) [doc] = await env.db.insert(env.schema.documents).values({ ipoId: ipo.id, type: 'RHP', url: `https://example.com/${ipo.slug}-rhp.pdf`, title: 'RHP' } as never).returning();
  await env.db.insert(env.schema.documentPages).values({ documentId: doc.id, pageNumber: 1, text: lines.join('\n') } as never);
}

/** CG profit (crore) with the filing text printing the same figure in lakhs. Profit 23.40 by default. */
export async function cgProfit(env: Env, ipo: Ipo, crore = '23.40', lakhs = '2,340.00') {
  await filingText(env, ipo, ['RESTATED CONSOLIDATED STATEMENT OF PROFIT AND LOSS', '(₹ in lakhs)', 'Particulars 31.03.2026 31.03.2025 31.03.2024', `Profit after tax for the year ${lakhs} 1,650.00 1,027.00`]);
  return cgValue(env, ipo, (h) => h.split('>23.40<').join(`>${crore}<`).split('u003e23.40\\u003c').join(`u003e${crore}\\u003c`));
}
/** CG retail reserved shares (the template prints 18,78,400) with the filing printing `filing`. */
export async function cgRetail(env: Env, ipo: Ipo, page = '18,78,400', filing = '18,78,400') {
  await filingText(env, ipo, [`Retail Portion not less than ${filing} Equity Shares`]);
  return cgStructure(env, ipo, (x) => x.split('18,78,400').join(page).split('1878400').join(page.replace(/,/g, '')));
}

/** A failure note: how many of the feeds the live door held whole ("skipped" = nothing written). */
export const held = (reports: unknown[]) => {
  const n = reports.filter((r) => (r as { skipped?: unknown })?.skipped === 1).length;
  return n ? `LATER-RECORD-HELD(${n})` : '';
};
