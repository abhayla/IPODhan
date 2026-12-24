import { describe, it, expect, afterAll } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { db, FieldSourcesRepository, getRedisClient } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { filterPatchUnderHold } from '@ipodhan/shared/services/field-hold';
import { makeIpoDetailsWriter } from '../../src/services/filing-persist-deps.js';
import { makePageJudge } from '../../src/services/page-link-gate.js';
import { runIssuerContactFillJob, makeIssuerContactJobDeps } from '../../src/services/chittorgarh-issuer-contact-fill.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * OD-241 against Postgres (ipodhan_test): the live SQL of the issuer contact fill. A row with no details row gets all six
 * columns; a row whose address a document already filled keeps it and gets only the blank ones.
 *
 * From scraper/: service postgresql start; service redis-server start
 *   npx vitest run -c vitest.integration.config.ts tests/integration/issuer-contact-fill-od241.integration.test.ts
 */
const RUN = randomUUID().slice(0, 8);
// The captured contact block, under the heading and timetable a real detail page carries (the link judge reads them, OD-252).
const HEAD = '<h1 class="title-header">Infrax Renewable IPO</h1>'
  + '<a title="IPO Open Date">o</a></span><span class="text-end">Thu, Sep 10, 2026</span>'
  + '<a title="Close date">c</a></span><span class="text-end">Mon, Sep 14, 2026</span>'
  + '<p><a title="Issue Size">issue</a></span> of \u20b973.26 Cr</p>';
const PAGE = HEAD + readFileSync(path.resolve(__dirname, '../fixtures/chittorgarh/issuer-contact-infrax-renewable-3163.txt'), 'utf8');
const ids: string[] = [];
const PAGE_BASE = 9_000_000 + Math.floor(Math.random() * 900_000);
const pageUrl = (n: number) => `https://www.chittorgarh.com/ipo/contact-it-${RUN}/${PAGE_BASE + n}/`;
/** The list read the judge checks the link against; a test adds the pages its case needs. */
let listPages: Array<Record<string, unknown>> = [];
const redis = getRedisClient();

async function insertIpo(name: string, extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  ids.push(id);
  await db.insert(schema.ipos).values({
    id, companyName: name, slug: `contact-it-${RUN}-${id.slice(0, 4)}`, status: 'LISTED', offeringType: 'IPO', segment: 'MAINBOARD',
    openDate: '2026-09-10', closeDate: '2026-09-14', priceRangeMax: '100', bseScripCode: String(500000 + Math.floor(Math.random() * 400000)),
    verifierUrl: pageUrl(ids.length), ...extra,
  } as never);
  return id;
}

const deps = () =>
  makeIssuerContactJobDeps({
    db: db as never, filterPatchUnderHold: filterPatchUnderHold as never,
    insertDetailsRowIfMissing: (id) => makeIpoDetailsWriter().insertIfMissing!(id, { dataSource: 'CHITTORGARH' }),
    fieldSources: new FieldSourcesRepository(db, redis), redis: redis as never, fetchHtml: async () => PAGE,
    listPages: async () => listPages as never,
    logger: { info: () => undefined, warn: () => undefined },
  });

afterAll(async () => {
  await db.delete(schema.fieldSources).where(inArray(schema.fieldSources.ipoId, ids));
  await db.delete(schema.ipoDetails).where(inArray(schema.ipoDetails.ipoId, ids));
  await db.delete(schema.ipos).where(inArray(schema.ipos.id, ids));
  for (const id of ids) await redis.del(`issuer-contact-fill:last-tried:${id}`);
});

describe('issuer contact fill, real SQL (OD-241)', () => {
  it('fills a row with no details row, keeps a document value and fills only the blank columns', async () => {
    const fresh = await insertIpo('Infrax Renewable Ltd');
    const withDoc = await insertIpo('Infrax Renewable Limited');
    await db.insert(schema.ipoDetails).values({ ipoId: withDoc, dataSource: 'DRHP', companyAddress: 'From the RHP, Mumbai' } as never);

    // No exchange identifier: nothing second stands behind the link, so the page writes nothing (OD-252).
    const noSecond = await insertIpo('Infrax Renewable', { bseScripCode: null });

    const d = deps();
    const all = await d.loadCandidates();
    const myIds = new Set(ids);
    const candidates = all.filter((c) => myIds.has(c.id));
    expect(candidates.find((c) => c.id === withDoc)?.blank).not.toContain('companyAddress');
    const s = await runIssuerContactFillJob({ ...d, loadCandidates: async () => candidates });

    const [a] = await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, fresh));
    expect(a.companyCity).toBe('Rajkot');
    expect(a.companyAddress).toContain('R K Prime 2');
    const [b] = await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, withDoc));
    expect(b.companyAddress).toBe('From the RHP, Mumbai');
    expect(b.companyEmail).toBe('investor@infraxrenewable.com');
    const prov = await db.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, fresh));
    expect(prov.filter((p) => p.fieldName.startsWith('company')).every((p) => p.source === 'CHITTORGARH')).toBe(true);
    expect(s.filledIds).toContain(fresh);
    expect(s.filledIds).not.toContain(noSecond);
    expect(s.linkRefused).toHaveLength(1);
    expect(await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, noSecond))).toEqual([]);

    // a second run finds nothing blank for the filled row and writes nothing more for it
    const again = (await d.loadCandidates()).filter((c) => c.id === fresh);
    expect(again).toEqual([]);
  });

  // Review round 3, B3: the page passes its own score in both cases below, but the list check refuses the link.
  async function fillOnly(mine: string[]) {
    const d = deps();
    const candidates = (await d.loadCandidates()).filter((c) => mine.includes(c.id));
    const s = await runIssuerContactFillJob({ ...d, loadCandidates: async () => candidates });
    const written = [];
    for (const id of mine) written.push(...(await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, id))));
    return { s, written };
  }

  it('writes nothing when two rows hold the same page, listed or not', async () => {
    listPages = [];
    const url = pageUrl(500);
    const one = await insertIpo('Infrax Renewable Ltd', { verifierUrl: url });
    const two = await insertIpo('Infrax Renewable Limited', { verifierUrl: url });
    const { s, written } = await fillOnly([one, two]);
    expect(written).toEqual([]);
    expect(s.linkRefused).toHaveLength(2);
  });

  it('writes nothing for an undated relaunch linked to the earlier offering page', async () => {
    const url = pageUrl(600);
    const relaunch = await insertIpo('Infrax Renewable Ltd', { verifierUrl: url, status: 'UPCOMING', openDate: null, closeDate: null, issueSize: '732600000' });
    listPages = [
      { pageId: String(PAGE_BASE + 600), url, name: 'Infrax Renewable', openDate: '2025-03-10', closeDate: '2025-03-12' },
      { pageId: String(PAGE_BASE + 601), url: pageUrl(601), name: 'Infrax Renewable', openDate: null, closeDate: null },
    ];
    const { s, written } = await fillOnly([relaunch]);
    expect(written).toEqual([]);
    expect(s.linkRefused).toHaveLength(1);
  });

  it('the listing-price path uses the same judge and refuses a shared page', async () => {
    listPages = [];
    const url = pageUrl(700);
    const one = await insertIpo('Infrax Renewable Ltd', { verifierUrl: url });
    await insertIpo('Infrax Renewable Limited', { verifierUrl: url });
    const judge = makePageJudge(db as never, async () => listPages as never);
    expect(await judge(one, url, PAGE)).toBe(false);
    const alone = await insertIpo('Infrax Renewable Ltd', { verifierUrl: pageUrl(701) });
    expect(await judge(alone, pageUrl(701), PAGE)).toBe(true);
  });
});

describe('issuer page fill: sector, real SQL', () => {
  it('writes a blank sector with its provenance row, keeps a stored one, and finds nothing to do on the next load', async () => {
    listPages = [];
    const blank = await insertIpo(`Sectorfill ${RUN} Ltd`, { verifierUrl: pageUrl(800) });
    const kept = await insertIpo(`Sectorkept ${RUN} Ltd`, { verifierUrl: pageUrl(801), sector: 'Stored Sector' });
    const named: Record<string, string> = { [pageUrl(800)]: `Sectorfill ${RUN}`, [pageUrl(801)]: `Sectorkept ${RUN}` };
    const d = { ...deps(), fetchHtml: async (u: string) => PAGE.replaceAll('Infrax Renewable', named[u]) };
    const mine = (await d.loadCandidates()).filter((c) => c.id === blank || c.id === kept);
    expect(mine.find((c) => c.id === blank)?.sectorBlank).toBe(true);
    expect(mine.find((c) => c.id === kept)?.sectorBlank).toBe(false);
    const s = await runIssuerContactFillJob({ ...d, loadCandidates: async () => mine });
    expect({ failed: s.failed, linkRefused: s.linkRefused, mismatch: s.identityMismatch }).toEqual({ failed: [], linkRefused: [], mismatch: [] });
    expect(s.sectorIds).toEqual([blank]);
    const [a] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, blank));
    expect(a.sector).toBeTruthy();
    const [b] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, kept));
    expect(b.sector).toBe('Stored Sector');
    const prov = await db.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, blank));
    expect(prov.find((p) => p.fieldName === 'sector')?.source).toBe('CHITTORGARH');
    expect((await d.loadCandidates()).filter((c) => c.id === blank)).toEqual([]);
  });
});
