import { describe, it, expect, afterAll } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { db, FieldSourcesRepository, getRedisClient } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { filterPatchUnderHold } from '@ipodhan/shared/services/field-hold';
import { makeIpoDetailsWriter } from '../../src/services/filing-persist-deps.js';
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
  + '<a title="Close date">c</a></span><span class="text-end">Mon, Sep 14, 2026</span>';
const PAGE = HEAD + readFileSync(path.resolve(__dirname, '../fixtures/chittorgarh/issuer-contact-infrax-renewable-3163.txt'), 'utf8');
const ids: string[] = [];
const redis = getRedisClient();

async function insertIpo(name: string, extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  ids.push(id);
  await db.insert(schema.ipos).values({
    id, companyName: name, slug: `contact-it-${RUN}-${id.slice(0, 4)}`, status: 'LISTED', offeringType: 'IPO', segment: 'MAINBOARD',
    openDate: '2026-09-10', closeDate: '2026-09-14', priceRangeMax: '100', bseScripCode: String(500000 + Math.floor(Math.random() * 400000)),
    verifierUrl: `https://www.chittorgarh.com/ipo/contact-it-${RUN}/${ids.length}/`, ...extra,
  } as never);
  return id;
}

const deps = () =>
  makeIssuerContactJobDeps({
    db: db as never, filterPatchUnderHold: filterPatchUnderHold as never,
    insertDetailsRowIfMissing: (id) => makeIpoDetailsWriter().insertIfMissing!(id, { dataSource: 'CHITTORGARH' }),
    fieldSources: new FieldSourcesRepository(db, redis), redis: redis as never, fetchHtml: async () => PAGE,
    logger: { info: () => undefined, warn: () => undefined },
  });

afterAll(async () => {
  await db.delete(schema.fieldSources).where(inArray(schema.fieldSources.ipoId, ids));
  await db.delete(schema.ipoDetails).where(inArray(schema.ipoDetails.ipoId, ids));
  await db.delete(schema.ipos).where(inArray(schema.ipos.id, ids));
  for (const id of ids) await redis.del(`issuer-contact-fill:tried:${id}`);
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
});
