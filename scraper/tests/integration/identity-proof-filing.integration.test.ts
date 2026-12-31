import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runKeyLookup, type LookupReaders } from '../../src/services/identity-daily';
import { recheckHolds } from '../../src/services/identity-holds-job';
import { reportPagesOf } from '../../src/services/chittorgarh-page-link';
import { DEFAULT_IDENTITY_RULES } from '@ipodhan/shared/write-path';
import type { IdentityDb } from '../../src/services/identity-db';
import type { BseScripRow } from '../../src/scrapers/bse-scrip-master';

/**
 * Requirement 3.4 on real Postgres (ipodhan_test): a claim the proof lookup would bind is filed into blank keys only,
 * and a claim without a majority is held and announced. Every outside read is stood in.
 * Run: npx vitest run -c vitest.integration.config.ts tests/integration/identity-proof-filing.integration.test.ts
 */
let db: IdentityDb;
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const CIN = 'U12345MH2015PLC123456';
const DOC = { documentType: 'RHP' as const, sourceUrl: 'https://www.sebi.gov.in/sebi_data/attachdocs/midp.pdf' };
const scrip = (scripCode: string, name: string, isin: string): BseScripRow => ({ scripCode, name, isin, group: 'M', status: 'Active' });
const master = (...scrips: BseScripRow[]) => ({ rows: scrips, byIsin: new Map(scrips.map((s) => [s.isin, s])), byName: new Map(), ambiguousNames: new Map() });
// Only this file's rows have a cover, so nothing is ever filed into a row another test file left behind.
const own = (name: string) => name.startsWith('Midp ');
const readers = (over: Partial<LookupReaders> = {}): LookupReaders => ({ master: master(), readCover: async (_id, name) => (own(name) ? { name, cin: CIN, ...DOC } : null), ...over });
// The suite shares one database: the per-run cap is lifted so rows left by other files never push these out of the run.
const RULES = { ...DEFAULT_IDENTITY_RULES, 'lookup.claims_per_run': 100_000 };
const verdictOf = async (id: string) => rows<{ v: string }>(await db.execute(sql`
  SELECT CASE WHEN payload->'proof'->>'verdict' = 'BIND' THEN 'BIND' || COALESCE('_ODD_' || upper(payload->'proof'->>'odd'), '') ELSE payload->'proof'->>'reason' END AS v
    FROM identity_observations WHERE kind = 'KEY_PROOF' AND ipo_id = ${id}`))[0]?.v;

const clean = async () => {
  await db.execute(sql`DELETE FROM identity_holds`);
  await db.execute(sql`DELETE FROM identity_observations`);
  await db.execute(sql`DELETE FROM ipos WHERE slug LIKE 'midp-%'`);
};
const add = async (slug: string, name: string, o: { status?: string; segment?: string; open?: number; isin?: string; cin?: string } = {}) =>
  rows<{ id: string }>(await db.execute(sql`
    INSERT INTO ipos (slug, company_name, status, segment, offering_type, open_date, close_date, isin, cin, verifier_url)
    VALUES (${slug}, ${name}, ${o.status ?? 'OPEN'}, ${o.segment ?? 'MAINBOARD'}, 'IPO', ${day(o.open ?? 0)}, ${day((o.open ?? 0) + 2)}, ${o.isin ?? null}, ${o.cin ?? null},
      ${`https://www.chittorgarh.com/ipo/${slug}-ipo/${slug.length}${slug.charCodeAt(5)}/`}) RETURNING id::text AS id`))[0].id;
const stored = async (id: string) => rows<{ isin: string | null; code: string | null; cin: string | null }>(await db.execute(sql`SELECT isin, bse_scrip_code AS code, cin FROM ipos WHERE id = ${id}`))[0];
const sources = async (id: string) => Object.fromEntries(rows<{ f: string; s: string }>(await db.execute(sql`
  SELECT field_name AS f, source::text AS s FROM field_sources WHERE ipo_id = ${id} AND table_name = 'ipos'`)).map((r) => [r.f, r.s]));
const holds = async (id: string) => rows<{ state: string; reason: string }>(await db.execute(sql`SELECT state, reason FROM identity_holds WHERE ipo_id = ${id}`));
const run = (r: LookupReaders, act = true, pages: Parameters<typeof runKeyLookup>[4] = []) =>
  runKeyLookup(db, RULES, day(0), r, pages, act ? { redis: null } : undefined);
/** The row's own list page carrying this ISIN: the third reading. */
const listPage = (slug: string, name: string, isin: string, open = 0) => reportPagesOf([{
  Company: `<a href="/ipo/${slug}-ipo/${slug.length}${slug.charCodeAt(5)}/">${name} IPO</a>`, '~Issue_Open_Date': `${day(open)}T00:00:00`, '~IssueCloseDate': `${day(open + 2)}T00:00:00`, '~isin': isin,
}]);

beforeAll(async () => { db = (await getTestDb()) as unknown as IdentityDb; });
beforeEach(clean);
afterAll(async () => { await clean(); await cleanupTestDb(); });

describe('requirement 3.4: a proven claim is filed by itself', () => {
  it('only records while the switch is off', async () => {
    const id = await add('midp-off', 'Midp Offco Widgets Limited');
    const result = await run(readers({ master: master(scrip('938001', 'Midp Offco Widgets Ltd', 'INE938A01019')) }), false);
    expect(result.filed).toEqual([]);
    expect(await verdictOf(id)).toBe('BIND');
    expect(await stored(id)).toEqual({ isin: null, code: null, cin: null });
    expect(await holds(id)).toEqual([]);
  });

  it('mainboard: both official proofs agree, so the blank keys are filed with their source and both proofs recorded', async () => {
    const id = await add('midp-main', 'Midp Mainco Widgets Limited');
    const result = await run(readers({ master: master(scrip('938002', 'Midp Mainco Widgets Ltd', 'INE938B01019')) }));
    expect(result.filed).toEqual([{ slug: 'midp-main', fields: ['cin', 'isin', 'bseScripCode'] }]);
    expect(await stored(id)).toEqual({ isin: 'INE938B01019', code: '938002', cin: CIN });
    expect(await sources(id)).toEqual({ cin: 'DRHP', isin: 'BSE', bseScripCode: 'BSE' });
    const [record] = rows<{ payload: { filed: string[]; exchange: { name: string }; cover: { cin: string } } }>(await db.execute(sql`
      SELECT payload FROM identity_observations WHERE kind = 'KEY_PROOF' AND ipo_id = ${id}`));
    expect(record.payload).toMatchObject({ filed: ['cin', 'isin', 'bseScripCode'], exchange: { name: 'Midp Mainco Widgets Ltd' }, cover: { cin: CIN } });
  });

  it('never replaces a stored value', async () => {
    const id = await add('midp-kept', 'Midp Keptco Widgets Limited', { cin: 'U99999MH2001PLC000001' });
    await run(readers({ master: master(scrip('938003', 'Midp Keptco Widgets Ltd', 'INE938C01019')) }));
    expect(await stored(id)).toEqual({ isin: 'INE938C01019', code: '938003', cin: 'U99999MH2001PLC000001' });
  });

  it('BSE SME: an unlisted issue is proven by the BSE issue page and the cover, which give the CIN only', async () => {
    const id = await add('midp-bsme', 'Midp Bsme Widgets Limited', { segment: 'SME', status: 'UPCOMING', open: 5 });
    await db.execute(sql`UPDATE ipos SET bse_ipo_no = 938004 WHERE id = ${id}`);
    await run(readers({ readBseIssueName: async () => 'MIDP BSME WIDGETS LIMITED' }));
    expect(await stored(id)).toEqual({ isin: null, code: null, cin: CIN });
  });

  it('NSE SME: the NSE list and the cover prove a listed issue', async () => {
    const id = await add('midp-nsme', 'Midp Nsme Widgets Limited', { segment: 'SME', status: 'LISTED', open: -6 });
    const nse = { symbol: 'MIDPNSME', name: 'Midp Nsme Widgets Limited', isin: 'INE938N01019', board: 'SME' as const, listingIso: '' };
    await run(readers({ nseRows: [nse] }), true, listPage('midp-nsme', 'Midp Nsme Widgets', nse.isin, -6));
    expect(await stored(id)).toEqual({ isin: nse.isin, code: null, cin: CIN });
    expect(await sources(id)).toEqual({ cin: 'DRHP', isin: 'NSE' });
  });

  it('when the two disagree a third reading decides two against one', async () => {
    const id = await add('midp-three', 'Midp Threeco Widgets Limited');
    const result = await run(
      readers({ master: master(scrip('938005', 'Midp Threeco Widgets Ltd', 'INE938X01019')), readCover: async (_i, name) => (own(name) ? { name, isin: 'INE938T01019', cin: CIN, ...DOC } : null) }),
      true, listPage('midp-three', 'Midp Threeco Widgets', 'INE938T01019'));
    expect(await verdictOf(id)).toBe('BIND_ODD_EXCHANGE');
    expect(result.failed).toEqual([]);
    // The exchange reading was the odd one out: neither its ISIN nor its BSE code is filed.
    expect(await stored(id)).toEqual({ isin: 'INE938T01019', code: null, cin: CIN });
    expect(await sources(id)).toEqual({ cin: 'DRHP', isin: 'DRHP' });
  });

  it('a web page alone never binds', async () => {
    const id = await add('midp-web', 'Midp Webco Widgets Limited');
    await run(readers({ readCover: async () => null }), true, listPage('midp-web', 'Midp Webco Widgets', 'INE938W01019'));
    expect(await stored(id)).toEqual({ isin: null, code: null, cin: null });
  });

  it('writes nothing for an IPO closed more than 7 days ago', async () => {
    const id = await add('midp-old', 'Midp Oldco Widgets Limited', { status: 'LISTED', open: -30 });
    await run(readers({ master: master(scrip('938006', 'Midp Oldco Widgets Ltd', 'INE938D01019')) }));
    expect(await stored(id)).toEqual({ isin: null, code: null, cin: null });
  });

  it('files nothing for a withdrawn IPO that closed within 7 days', async () => {
    const id = await add('midp-wdrn', 'Midp Wdrnco Widgets Limited', { status: 'WITHDRAWN', open: -3 });
    await run(readers({ master: master(scrip('938009', 'Midp Wdrnco Widgets Ltd', 'INE938G01019')) }));
    expect(await stored(id)).toEqual({ isin: null, code: null, cin: null });
  });

  it('3.2: a proven ISIN already on another IPO is held and announced once, nothing written', async () => {
    await add('midp-owner', 'Midp Ownerco Widgets Limited', { status: 'LISTED', open: -300, isin: 'INE938K01019' });
    const id = await add('midp-taken', 'Midp Takenco Widgets Limited');
    const both = readers({ master: master(scrip('938010', 'Midp Takenco Widgets Ltd', 'INE938K01019')) });
    const result = await run(both);
    expect(result.failed).toEqual([]);
    expect(await stored(id)).toEqual({ isin: null, code: null, cin: null });
    expect(await holds(id)).toEqual([{ state: 'OPEN', reason: expect.stringContaining('already on midp-owner') }]);
    const notices: string[] = [];
    const note = async (title: string) => { if (title.includes('midp-taken')) notices.push(title); return true; };
    await recheckHolds(db, DEFAULT_IDENTITY_RULES, new Date(), note);
    await run(both);
    await recheckHolds(db, DEFAULT_IDENTITY_RULES, new Date(), note);
    expect(notices).toEqual(['Held claim needs a decision: midp-taken']);
    expect((await holds(id)).map((h) => h.state)).toEqual(['OPEN']);
  });

  it('no majority: held, announced the same day for an open IPO and after 3 days for a listed one, closed by a later proof', async () => {
    const open = await add('midp-hopen', 'Midp Hopen Widgets Limited', { isin: 'INE938H01019' });
    const listed = await add('midp-hlisted', 'Midp Hlisted Widgets Limited', { status: 'LISTED', open: -5, isin: 'INE938L01019' });
    const renamed = master(scrip('938007', 'Quite Another Trading Ltd', 'INE938H01019'), scrip('938008', 'Some Other Ventures Ltd', 'INE938L01019'));
    const both = master(scrip('938007', 'Midp Hopen Widgets Ltd', 'INE938H01019'), scrip('938008', 'Midp Hlisted Widgets Ltd', 'INE938L01019'));
    await run(readers({ master: renamed }));
    expect(await stored(open)).toEqual({ isin: 'INE938H01019', code: null, cin: null });
    expect(await holds(open)).toEqual([{ state: 'OPEN', reason: expect.stringContaining('NO_MAJORITY') }]);
    const notices: string[] = [];
    // Holds other files left in the shared database are not this test's business.
    const note = async (title: string) => { if (title.includes('midp-')) notices.push(title); return true; };
    await recheckHolds(db, DEFAULT_IDENTITY_RULES, new Date(), note);
    expect(notices).toEqual(['Held claim needs a decision: midp-hopen']);
    await recheckHolds(db, DEFAULT_IDENTITY_RULES, new Date(Date.now() + 3.5 * 86_400_000), note);
    expect(notices).toEqual(['Held claim needs a decision: midp-hopen', 'Held claim needs a decision: midp-hlisted']);

    await db.execute(sql`DELETE FROM identity_observations`);
    await run(readers({ master: both }));
    expect((await holds(open)).map((h) => h.state)).toEqual(['RESOLVED']);
    expect((await holds(listed)).map((h) => h.state)).toEqual(['RESOLVED']);
  });
});
