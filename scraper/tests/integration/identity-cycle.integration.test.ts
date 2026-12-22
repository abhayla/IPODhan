import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runIdentityCycle } from '../../src/services/identity-cycle';
import { judgeFetchedPage, judgeLinkedChecks } from '../../src/services/page-link-judge';
import { loadPageVerdicts, type IdentityDb } from '../../src/services/identity-db';
import type { BseScripRow } from '../../src/scrapers/bse-scrip-master';

/**
 * M-ID on real Postgres (ipodhan_test): held claims, the stored-link verdict, the BSE key fill, the lookup shadow
 * and the early-row recorder, with every outside read stood in.
 * Run: npx vitest run -c vitest.integration.config.ts tests/integration/identity-cycle.integration.test.ts
 */
let db: IdentityDb;
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const PAGE = 'https://www.chittorgarh.com/ipo/midt-alpha-ipo/939001/';
const SCRIP: BseScripRow = { scripCode: '939001', name: 'Midt Alpha Widgets Ltd', isin: 'INE939A01019', group: 'B', status: 'Active' };
const ids: Record<string, string> = {};
const notices: string[] = [];

const clean = async () => {
  await db.execute(sql`DELETE FROM identity_holds`);
  await db.execute(sql`DELETE FROM identity_observations`);
  await db.execute(sql`DELETE FROM audit_logs WHERE new_value LIKE 'midt-%'`);
  await db.execute(sql`DELETE FROM ipos WHERE slug LIKE 'midt-%'`);
};

const run = () => runIdentityCycle({
  db, redis: null, now: new Date(), today: day(0), logger: { info: () => undefined },
  notify: async (title) => { notices.push(title); return true; },
  dailyDue: async () => true, markDailyRan: async () => undefined,
  fetchReport: async () => [{ Company: '<a href="/ipo/midt-beta-ipo/939002/">Midt Beta Gadgets IPO</a>', '~Issue_Open_Date': `${day(6)}T00:00:00`, '~IssueCloseDate': `${day(8)}T00:00:00` }],
  fetchScripMaster: async () => ({ rows: [SCRIP], byIsin: new Map([[SCRIP.isin, SCRIP]]), byName: new Map(), ambiguousNames: new Map() }),
});

beforeAll(async () => {
  db = (await getTestDb()) as unknown as IdentityDb;
  await clean();
  const add = async (slug: string, name: string, status: string, open: string, listing: string | null, url: string | null) => {
    ids[slug] = rows<{ id: string }>(await db.execute(sql`
      INSERT INTO ipos (slug, company_name, status, segment, offering_type, open_date, close_date, listing_date, verifier_url)
      VALUES (${slug}, ${name}, ${status}, 'MAINBOARD', 'IPO', ${open}, ${open}, ${listing}, ${url}) RETURNING id::text AS id`))[0].id;
  };
  await add('midt-alpha', 'Midt Alpha Widgets Limited', 'LISTED', day(-20), day(-10), PAGE);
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

    const kinds = rows<{ kind: string; n: number }>(await db.execute(sql`SELECT kind, count(*)::int AS n FROM identity_observations GROUP BY kind`));
    expect(kinds.find((k) => k.kind === 'EARLY_ROW')?.n).toBe(1);
    // One lookup a day per claim, however many wakes.
    expect(kinds.find((k) => k.kind === 'KEY_PROOF')?.n ?? 0).toBeLessThanOrEqual(1);
    expect(rows(await db.execute(sql`SELECT 1 FROM ipos WHERE slug LIKE 'midt-beta%'`))).toHaveLength(0);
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
    expect(await judgeFetchedPage(db, id, PAGE, html('Some Other Company'))).toBe(false);
    expect((await loadPageVerdicts(db)).get(id)).toEqual({ pageId: '939001', pageVerdict: 'FAIL' });
    expect(await judgeFetchedPage(db, id, PAGE, '<html>error</html>')).toBe(false);
    expect((await loadPageVerdicts(db)).get(id)).toEqual({ pageId: '939001', pageVerdict: 'FAIL' });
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
    expect((await loadPageVerdicts(db)).get(id)).toEqual({ pageId: '939001', pageVerdict: 'FAIL' });
  });
});
