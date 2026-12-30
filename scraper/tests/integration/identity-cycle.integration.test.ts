import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runIdentityCycle } from '../../src/services/identity-cycle';
import { runEarlyRowRecorder } from '../../src/services/identity-daily';
import { DEFAULT_IDENTITY_RULES } from '@ipodhan/shared/write-path';
import { judgeLinkedChecks } from '../../src/services/page-link-judge';
import { makePageJudge } from '../../src/services/page-link-gate';
import { loadPageVerdicts, savePageVerdict, type IdentityDb } from '../../src/services/identity-db';
import type { BseScripRow } from '../../src/scrapers/bse-scrip-master';
import { parseDailyFile } from '../../src/services/listing-day-price';

/**
 * M-ID on real Postgres (ipodhan_test): held claims, the stored-link verdict, the BSE key fill, the lookup shadow
 * and the early-row recorder, with every outside read stood in.
 * Run: npx vitest run -c vitest.integration.config.ts tests/integration/identity-cycle.integration.test.ts
 */
let db: IdentityDb;
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const PAGE = 'https://www.chittorgarh.com/ipo/midt-alpha-ipo/939001/';
// The field walk's judge, over a list read that holds none of these pages.
const judge = (id: string, url: string, html: string) => makePageJudge(db as never, async () => [])(id, url, html);
const SCRIP: BseScripRow = { scripCode: '939001', name: 'Midt Alpha Widgets Ltd', isin: 'INE939A01019', group: 'B', status: 'Active' };
const NAME_ONLY: BseScripRow = { scripCode: '939009', name: 'Midt Gamma Widgets Ltd', isin: 'INE939G01019', group: 'B', status: 'Active' };
const OTHER: BseScripRow = { scripCode: '939008', name: 'Midt Zeta Solar Infrastructure Technologies Ltd', isin: 'INE939Z01019', group: 'B', status: 'Active' };
// OD-283: listed long before the 400-day window with no identity, and listed only on NSE.
const OLD: BseScripRow = { scripCode: '939002', name: 'Midt Oldco Widgets Ltd', isin: 'INE939B01019', group: 'B', status: 'Active' };
const NSE_ONLY = { symbol: 'MIDTNSE', name: 'Midt Nseco Widgets Limited', isin: 'INE939N01019', board: 'SME' as const, listingIso: '' };
const lookbacks: number[] = [];
const ids: Record<string, string> = {};
const notices: string[] = [];

const clean = async () => {
  await db.execute(sql`DELETE FROM identity_holds`);
  await db.execute(sql`DELETE FROM identity_observations`);
  await db.execute(sql`DELETE FROM audit_logs WHERE new_value LIKE 'midt-%'`);
  // A row left by another run that holds one of this file's page links makes the link shared, so it goes too.
  await db.execute(sql`DELETE FROM ipos WHERE slug LIKE 'midt-%' OR verifier_url ~ '/939(001|002|007|011|012|777)/'`);
};

const deps = (over: Partial<Parameters<typeof runIdentityCycle>[0]> = {}): Parameters<typeof runIdentityCycle>[0] => ({
  db, redis: null, now: new Date(), today: day(0), logger: { info: () => undefined },
  notify: async (title) => { notices.push(title); return true; },
  dailyDue: async () => true, markDailyRan: async () => undefined,
  fetchReport: async (lookbackDays: number) => (lookbacks.push(lookbackDays), [{ Company: '<a href="/ipo/midt-oldco-ipo/939011/">Midt Oldco Widgets IPO</a>', '~Issue_Open_Date': `${day(-440)}T00:00:00`, '~IssueCloseDate': `${day(-440)}T00:00:00`, '~isin': OLD.isin },
    { Company: '<a href="/ipo/midt-nseco-ipo/939012/">Midt Nseco Widgets IPO</a>', '~Issue_Open_Date': `${day(-20)}T00:00:00`, '~IssueCloseDate': `${day(-20)}T00:00:00`, '~isin': NSE_ONLY.isin },
    { Company: '<a href="/ipo/midt-beta-ipo/939002/">Midt Beta Gadgets IPO</a>', '~Issue_Open_Date': `${day(6)}T00:00:00`, '~IssueCloseDate': `${day(8)}T00:00:00` },
    // Another company's page, linked by mistake to midt-zeta: its ISIN must write nothing.
    { Company: '<a href="/ipo/midt-zeta-ipo/939007/">Midt Zeta Solar Infrastructure Technologies IPO</a>', '~Issue_Open_Date': '2025-05-26T00:00:00', '~IssueCloseDate': '2025-05-29T00:00:00', '~isin': OTHER.isin }]),
  fetchNseMaster: async () => ({ rows: [NSE_ONLY, { ...NSE_ONLY, symbol: 'MIDTMAIN', isin: 'INE939M01019', name: 'Midt Mainco Limited', board: 'MAIN' as const }], bySymbol: new Map(), byName: new Map(), ambiguousNames: new Map() }),
  fetchScripMaster: async () => ({ rows: [SCRIP, NAME_ONLY, OTHER, OLD], byIsin: new Map([[SCRIP.isin, SCRIP], [NAME_ONLY.isin, NAME_ONLY], [OTHER.isin, OTHER], [OLD.isin, OLD]]), byName: new Map(), ambiguousNames: new Map() }),
  fetchDailyFile: async () => ({ state: 'absent' }),
  ...over,
});
const run = () => runIdentityCycle(deps());

beforeAll(async () => {
  db = (await getTestDb()) as unknown as IdentityDb;
  await db.execute(sql`INSERT INTO ipos (slug, company_name, status, segment, offering_type, verifier_url)
    VALUES ('left-by-another-run', 'Left By Another Run Limited', 'LISTED', 'SME', 'IPO', ${PAGE}) ON CONFLICT DO NOTHING`);
  await clean();
  const add = async (slug: string, name: string, status: string, open: string, listing: string | null, url: string | null) => {
    ids[slug] = rows<{ id: string }>(await db.execute(sql`
      INSERT INTO ipos (slug, company_name, status, segment, offering_type, open_date, close_date, listing_date, verifier_url)
      VALUES (${slug}, ${name}, ${status}, 'MAINBOARD', 'IPO', ${open}, ${open}, ${listing}, ${url}) RETURNING id::text AS id`))[0].id;
  };
  await add('midt-alpha', 'Midt Alpha Widgets Limited', 'LISTED', day(-20), day(-10), PAGE);
  await db.execute(sql`UPDATE ipos SET isin = ${SCRIP.isin} WHERE id = ${ids['midt-alpha']}`);
  await add('midt-zeta', 'Midt Zeta Infrastructure Solutions Limited', 'LISTED', day(-20), day(-10), 'https://www.chittorgarh.com/ipo/midt-zeta-ipo/939007/');
  await add('midt-oldco', 'Midt Oldco Widgets Limited', 'LISTED', day(-440), day(-430), 'https://www.chittorgarh.com/ipo/midt-oldco-ipo/939011/');
  await add('midt-nseco', 'Midt Nseco Widgets Limited', 'LISTED', day(-20), day(-10), 'https://www.chittorgarh.com/ipo/midt-nseco-ipo/939012/');
  await add('midt-gamma', 'Midt Gamma Widgets Limited', 'LISTED', day(-20), day(-10), null);
  await db.execute(sql`INSERT INTO audit_logs (admin_user, action_type, new_value, details, error_message)
    VALUES ('system', 'IDENTITY_HELD_FOR_REVIEW', 'midt-claim', ${JSON.stringify({ incoming: { companyName: 'Midt Claim' }, reason: 'two candidates', candidates: [] })}::jsonb, 'held')`);
});

afterAll(async () => {
  await clean();
  await cleanupTestDb();
});

describe('identity cycle on Postgres', () => {
  it('records, fills blanks only, observes and never writes a twin of any of it on a second run', async () => {
    expect(await run()).toEqual({ success: true, errors: [] });
    expect(await run()).toEqual({ success: true, errors: [] });

    const holds = rows<{ state: string; escalated: boolean }>(await db.execute(sql`SELECT state, escalated_at IS NOT NULL AS escalated FROM identity_holds WHERE incoming_slug = 'midt-claim'`));
    expect(holds).toEqual([{ state: 'OPEN', escalated: true }]);
    expect(notices).toHaveLength(1);

    const alpha = rows<{ isin: string; code: string }>(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${ids['midt-alpha']}`))[0];
    expect(alpha).toEqual({ isin: 'INE939A01019', code: '939001' });

    const gamma = rows<{ isin: string | null; code: string | null }>(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${ids['midt-gamma']}`))[0];
    expect(gamma).toEqual({ isin: null, code: null });
    expect(rows(await db.execute(sql`SELECT 1 FROM identity_observations WHERE kind = 'KEY_UNPROVEN' AND claim_key = ${ids['midt-gamma']}`))).toHaveLength(1);

    const zeta = rows<{ isin: string | null; code: string | null }>(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${ids['midt-zeta']}`))[0];
    expect(zeta).toEqual({ isin: null, code: null });

    // OD-283: a listed IPO with no identity does not age out, and the list is read back to its open date.
    const oldco = rows<{ isin: string | null; code: string | null }>(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${ids['midt-oldco']}`))[0];
    expect(oldco).toEqual({ isin: OLD.isin, code: OLD.scripCode });
    expect(lookbacks[0]).toBeGreaterThanOrEqual(440);
    const nseco = rows<{ isin: string | null; code: string | null; source: string }>(await db.execute(sql`
      SELECT i.isin, i.bse_scrip_code AS code, f.source::text AS source FROM ipos i JOIN field_sources f ON f.ipo_id = i.id AND f.field_name = 'isin' WHERE i.id = ${ids['midt-nseco']}`))[0];
    expect(nseco).toEqual({ isin: NSE_ONLY.isin, code: null, source: 'NSE' });

    const kinds = rows<{ kind: string; n: number }>(await db.execute(sql`SELECT kind, count(*)::int AS n FROM identity_observations GROUP BY kind`));
    expect(kinds.find((k) => k.kind === 'EARLY_ROW')?.n).toBe(1);
    // One lookup a day per claim, however many wakes.
    expect(rows(await db.execute(sql`SELECT 1 FROM identity_observations WHERE kind = 'KEY_PROOF' GROUP BY claim_key HAVING count(*) > 1`))).toHaveLength(0);
    expect(rows(await db.execute(sql`SELECT 1 FROM ipos WHERE slug LIKE 'midt-beta%'`))).toHaveLength(0);
  });

  it('keeps the pages it could read when an earlier year fails, and leaves the day not done', async () => {
    await db.execute(sql`UPDATE ipos SET isin = NULL, bse_scrip_code = NULL WHERE id = ${ids['midt-nseco']}`);
    let done = false;
    const result = await runIdentityCycle(deps({
      markDailyRan: async () => { done = true; },
      fetchReport: async (days, onFailedYears) => { onFailedYears?.([2025]); return deps().fetchReport(days); },
    }));
    expect(result.errors.join(' ')).toContain('2025');
    expect(done).toBe(false);
    expect(rows(await db.execute(sql`SELECT 1 FROM ipos WHERE id = ${ids['midt-nseco']} AND isin = ${NSE_ONLY.isin}`))).toHaveLength(1);
  });

  // OD-393: a BSE daily file that fails is retried by itself at later wakes; the rest of the day's work runs once.
  it('retries only the code fill of the IPO whose daily file failed, on each later wake, until it is read', async () => {
    const listed = day(-3);
    const header = 'TradDt,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,PrvsClsgPric,TtlTradgVol';
    const line = `${listed},STK,939021,INE1NXX01015,MIDTD,MT,Midt Debutco Films Limited,79,79,79,79,0.00,1600`;
    const id = rows<{ id: string }>(await db.execute(sql`
      INSERT INTO ipos (slug, company_name, status, segment, offering_type, listing_date)
      VALUES ('midt-debutco', 'Midt Debutco Films Limited', 'LISTED', 'SME', 'IPO', ${listed}) RETURNING id::text AS id`))[0].id;
    let down = true;
    let due = true;
    const read: string[] = [];
    let reports = 0;
    const wake = () => runIdentityCycle(deps({
      dailyDue: async () => due,
      markDailyRan: async () => { due = false; },
      fetchReport: async (days) => { reports++; return deps().fetchReport(days); },
      fetchDailyFile: async (_e, d) => {
        // Other rows of this file list on another date and simply have no file.
        if (d !== listed) return { state: 'absent' };
        read.push(d);
        return down ? { state: 'failed', reason: 'HTTP 503' } : { state: 'ok', url: 'https://www.bseindia.com/x.csv', rows: parseDailyFile(`${header}\n${line}`, 'BSE')! };
      },
    }));
    await wake();
    // A retry wake reads only the failed file, so its failure is now the whole read and is reported.
    for (let i = 0; i < 2; i++) expect((await wake()).errors.join(' ')).toContain('HTTP 503');
    expect({ reports, read }).toEqual({ reports: 1, read: [listed, listed, listed] });
    down = false;
    expect(await wake()).toEqual({ success: true, errors: [] });
    expect(rows(await db.execute(sql`SELECT isin, bse_scrip_code AS code FROM ipos WHERE id = ${id}`))).toEqual([{ isin: 'INE1NXX01015', code: '939021' }]);
    // Nothing is left pending: the next wake reads no file.
    await wake();
    expect(read).toHaveLength(4);
    expect(reports).toBe(1);
  });

  it('fills a just-listed NSE-only IPO when the BSE scrip master is down', async () => {
    const listed = day(-3);
    const id = rows<{ id: string }>(await db.execute(sql`
      INSERT INTO ipos (slug, company_name, status, segment, offering_type, listing_date)
      VALUES ('midt-emerge', 'Midt Emergeco Limited', 'LISTED', 'SME', 'IPO', ${listed}) RETURNING id::text AS id`))[0].id;
    let done = false;
    const result = await runIdentityCycle(deps({
      markDailyRan: async () => { done = true; },
      fetchScripMaster: async () => { throw new Error('scrip master HTTP 500'); },
      fetchNseMaster: async () => {
        const master = await deps().fetchNseMaster();
        return { ...master, rows: [...master.rows, { symbol: 'MIDTEMRG', name: 'Midt Emergeco Limited', isin: 'INE000D01990', board: 'SME' as const, listingIso: listed }] };
      },
    }));
    expect(result.errors.join(' ')).toContain('scrip master');
    expect(done).toBe(false);
    expect(rows(await db.execute(sql`SELECT isin FROM ipos WHERE id = ${id}`))).toEqual([{ isin: 'INE000D01990' }]);
  });

  it('closes a hold a person overrode', async () => {
    await db.execute(sql`INSERT INTO audit_logs (admin_user, action_type, new_value) VALUES ('admin', 'IDENTITY_HOLD_OVERRIDDEN', 'midt-claim')`);
    await run();
    expect(rows(await db.execute(sql`SELECT state FROM identity_holds WHERE incoming_slug = 'midt-claim'`))).toEqual([{ state: 'DECIDED' }]);
  });

  it('stores a page verdict and keeps it when the page is later unreadable', async () => {
    const html = (name: string) => `<h1 class="title-header">${name} IPO Details</h1>`;
    const id = ids['midt-alpha'];
    // Name alone is below the link score, so the page is not used.
    expect(await judge(id, PAGE, html('Some Other Company'))).toBe(false);
    expect((await loadPageVerdicts(db)).get(id)).toMatchObject({ pageId: '939001', pageVerdict: 'FAIL' });
    expect(await judge(id, PAGE, '<html>error</html>')).toBe(false);
    expect((await loadPageVerdicts(db)).get(id)).toMatchObject({ pageId: '939001', pageVerdict: 'FAIL' });
  });

  it('judges a link the list check passed by the linked page itself, and stores that verdict', async () => {
    await db.execute(sql`DELETE FROM identity_link_verdicts`);
    const id = ids['midt-alpha'];
    const check = {
      row: { id, slug: 'midt-alpha', companyName: 'Midt Alpha Widgets Limited', verifierUrl: PAGE, status: 'LISTED', openDate: day(-20), closeDate: day(-20) },
      verdict: 'LINK_OK', reason: 'list name matches',
    } as never;
    const [out] = await judgeLinkedChecks({
      db, checks: [check], pages: [], apply: true,
      fetchDetailHtml: async () => '<h1 class="title-header">Some Other Company IPO Details</h1>',
    });
    expect(out.verdict).toBe('LINK_SCORE_FAIL');
    expect((await loadPageVerdicts(db)).get(id)).toMatchObject({ pageId: '939001', pageVerdict: 'FAIL' });
  });

  it('the field walk judges a closed row as the reconcile does: an unwitnessed open date is not penalised (OD-211)', async () => {
    const id = ids['midt-alpha'];
    await db.execute(sql`DELETE FROM identity_link_verdicts`);
    await db.execute(sql`DELETE FROM field_sources WHERE ipo_id = ${id} AND field_name = 'openDate'`);
    const printed = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const html = `<h1 class="title-header">Midt Alpha Widgets IPO Details</h1>
      <a title="IPO Open Date">x</a></span><span class="text-end">${printed(day(-40))}</span><a title="Close date">x</a></span><span class="text-end">${printed(day(-20))}</span>`;
    expect(await judge(id, PAGE, html)).toBe(true);
  });

  it('reads an off-list page again after a verdict, so a wrong FAIL is retried (OD-252)', async () => {
    const id = ids['midt-alpha'];
    await db.execute(sql`DELETE FROM identity_link_verdicts`);
    await db.execute(sql`INSERT INTO identity_link_verdicts (ipo_id, page_id, page_verdict, score, judged_at) VALUES (${id}, '939001', 'FAIL', 0, now() - interval '2 days')`);
    const check = { row: { id, slug: 'midt-alpha', companyName: 'Midt Alpha Widgets Limited', verifierUrl: PAGE, status: 'LISTED', openDate: day(-20), closeDate: day(-20) }, verdict: 'LINK_OK', reason: 'r' } as never;
    const printed = new Date(`${day(-20)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    await judgeLinkedChecks({ db, checks: [check], pages: [], apply: true, fetchDetailHtml: async () => `<h1 class="title-header">Midt Alpha Widgets IPO Details</h1><a title="IPO Open Date">x</a></span><span class="text-end">${printed}</span><a title="Close date">x</a></span><span class="text-end">${printed}</span>` });
    expect((await loadPageVerdicts(db)).get(id)?.pageVerdict).toBe('PASS');
  });

  it('keeps what a verdict was judged on across a failed read, and drops it on a relink (E-id-fail-verdict-sticks)', async () => {
    const id = ids['midt-alpha'];
    await db.execute(sql`DELETE FROM identity_link_verdicts`);
    const read = async () => (await loadPageVerdicts(db)).get(id);
    expect(await judge(id, PAGE, '<h1 class="title-header">Some Other Company IPO Details</h1>')).toBe(false);
    const first = await read();
    expect(first).toMatchObject({ pageVerdict: 'FAIL' });
    expect(first?.judgedRow).toMatch(/^\d{4}-\d\d-\d\d\|/);
    await savePageVerdict(db, id, '939001', null, null, 'other');
    expect((await read())?.judgedRow).toBe(first?.judgedRow);
    await savePageVerdict(db, id, '939999', null, null, 'other');
    expect(await read()).toMatchObject({ pageId: '939999', pageVerdict: null, judgedRow: null });
  });
});

describe('early-row recorder judges the right company (requirement 1.18)', () => {
  const PAGE_URL = 'https://www.chittorgarh.com/ipo/midt-transline-ipo/939777/';
  const clear = async () => {
    await db.execute(sql`DELETE FROM identity_observations WHERE kind IN ('EARLY_ROW', 'EARLY_BIND') AND claim_key = '939777'`);
    await db.execute(sql`DELETE FROM ipos WHERE slug LIKE 'midt-e18-%'`);
  };
  const add = (slug: string, name: string, symbol: string | null) => db.execute(sql`
    INSERT INTO ipos (company_name, slug, offering_type, segment, status, open_date, symbol)
    VALUES (${name}, ${slug}, 'IPO', 'SME', 'UPCOMING', ${day(3)}, ${symbol})`);
  const run = () => runEarlyRowRecorder(db, { ...DEFAULT_IDENTITY_RULES, 'early.sample_size': 1000 }, day(0), [
    { pageId: '939777', url: PAGE_URL, name: 'Midtransline Technologies', openDate: day(3), closeDate: day(5) } as never,
  ]);
  beforeAll(async () => { db ??= (await getTestDb()) as never; await clear(); });
  afterAll(clear);

  it("never judges a page against another company's record, and judges it again when its own appears", async () => {
    await add('midt-e18-page', 'Midtransline Technologies', null);
    await add('midt-e18-other', 'Midaegeus Technologies Ltd', 'MIDTAEG');
    expect((await run()).binds.filter((b) => b.pageId === '939777')).toEqual([]);
    await add('midt-e18-own', 'Midtransline Technologies Limited', 'MIDTTRAN');
    expect((await run()).binds.filter((b) => b.pageId === '939777')).toMatchObject([{ slug: 'midt-e18-own' }]);
  });

  // The page prints no band in the list, so the band and close date come from the page's own row.
  const addPageRow = () => db.execute(sql`
    INSERT INTO ipos (company_name, slug, offering_type, segment, status, open_date, close_date, price_range_min, price_range_max, verifier_url)
    VALUES ('Midtransline Technologies', 'midt-e18-page', 'IPO', 'SME', 'UPCOMING', ${day(3)}, ${day(5)}, 100, 105, ${PAGE_URL})`);
  const addRecord = (slug: string, name: string, symbol: string, close: string | null = day(5)) => db.execute(sql`
    INSERT INTO ipos (company_name, slug, offering_type, segment, status, open_date, close_date, price_range_min, price_range_max, symbol)
    VALUES (${name}, ${slug}, 'IPO', 'SME', 'UPCOMING', ${day(3)}, ${close}, 100, 105, ${symbol})`);
  const mine = async () => (await run()).binds.filter((b) => b.pageId === '939777');

  it('does not count a look-alike as correct, and judges again when the right record arrives (row E-early-join-hold-release)', async () => {
    await clear();
    await addPageRow();
    await addRecord('midt-e18-like', 'Midtransline Technologies Exports', 'MIDTLIKE');
    expect(await mine()).toMatchObject([{ slug: 'midt-e18-like', verdict: 'BIND 939777', correct: null }]);
    await addRecord('midt-e18-own', 'Midtransline Technologies Limited', 'MIDTTRAN');
    expect(await mine()).toMatchObject([{ slug: 'midt-e18-own', verdict: 'BIND 939777', correct: true }]);
  });

  it('judges a held record again once its data is complete, and never takes another company', async () => {
    await clear();
    await addPageRow();
    await addRecord('midt-e18-other', 'Midaegeus Technologies Ltd', 'MIDTAEG');
    expect(await mine()).toEqual([]);
    await addRecord('midt-e18-short', 'Midtransline Technologies Exports', 'MIDTEXP', null);
    expect(await mine()).toMatchObject([{ slug: 'midt-e18-short', verdict: 'HOLD DATA_MISSING', correct: false }]);
    await db.execute(sql`UPDATE ipos SET close_date = ${day(5)} WHERE slug = 'midt-e18-short'`);
    expect(await mine()).toMatchObject([{ slug: 'midt-e18-short', verdict: 'BIND 939777' }]);
  });

  it('judges again a stored verdict of the old rule, and a page outside the sample is still a candidate', async () => {
    await clear();
    await addPageRow();
    await addRecord('midt-e18-own', 'Midtransline Technologies Limited', 'MIDTTRAN');
    await db.execute(sql`INSERT INTO identity_observations (kind, claim_key, ipo_id, observed_on, payload)
      SELECT 'EARLY_BIND', '939777', id, ${day(0)}, '{"verdict":"BIND 939777","correct":false}'::jsonb FROM ipos WHERE slug = 'midt-e18-own'`);
    expect(await mine()).toMatchObject([{ slug: 'midt-e18-own', correct: true }]);
    expect(await mine()).toEqual([]);
    await db.execute(sql`DELETE FROM identity_observations WHERE kind = 'EARLY_BIND' AND claim_key = '939777'`);
    await db.execute(sql`INSERT INTO ipos (company_name, slug, offering_type, segment, status, open_date, verifier_url)
      VALUES ('Midtransline Technologies', 'midt-e18-twin', 'IPO', 'SME', 'UPCOMING', ${day(3)}, 'https://www.chittorgarh.com/ipo/midt-twin-ipo/939778/')`);
    expect(await mine()).toMatchObject([{ verdict: 'HOLD TWO_PAGES' }]);
  });
});
