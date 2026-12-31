import { describe, it, expect, afterAll } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { db, FieldSourcesRepository, getRedisClient } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { filterPatchUnderHold } from '@ipodhan/shared/services/field-hold';
import { runIssueStructureFillJob, makeIssueStructureFillDeps } from '../../src/services/chittorgarh-issue-structure-fill.js';
import { planIssueStructureFill } from '../../src/services/chittorgarh-issue-structure-plan.js';
import { readChittorgarhIssueStructure } from '../../src/scrapers/chittorgarh-detail-issue-structure.js';

/**
 * E-cg-fill-structure / D94 against Postgres: the live SQL. A current IPO's blanks are filled with a source row per
 * value, a document's value stays, a second read writes nothing, and a changed page moves only what this job wrote.
 *
 * From scraper/: service postgresql start; service redis-server start
 *   npx vitest run -c vitest.integration.config.ts tests/integration/chittorgarh-issue-structure-fill.integration.test.ts
 */
const RUN = randomUUID().slice(0, 8);
const PAGE = readFileSync(path.resolve(__dirname, '../fixtures/chittorgarh/chittorgarh-kwick-forensic-solutions-detail.html'), 'utf8');
const redis = getRedisClient();
const ids: string[] = [];
let html = PAGE;

async function insertIpo(extra: Record<string, unknown>) {
  const id = randomUUID();
  ids.push(id);
  await db.insert(schema.ipos).values({
    id, companyName: 'Kwick Forensic Solutions Ltd', slug: `cg-structure-it-${RUN}-${ids.length}`, status: 'CLOSED', offeringType: 'IPO', segment: 'SME',
    openDate: '2026-08-27', closeDate: '2026-08-31', priceRangeMax: '90',
    verifierUrl: `https://www.chittorgarh.com/ipo/cg-structure-${RUN}/${7_000_000 + ids.length}/`, ...extra,
  } as never);
  return id;
}

const liveDeps = () =>
  makeIssueStructureFillDeps({
    db, redis: redis as never, filterPatchUnderHold: filterPatchUnderHold as never,
    fieldSources: new FieldSourcesRepository(db, redis) as never,
    fetchHtml: async () => html,
    listPages: async () => [],
    logger: { info: () => undefined, warn: () => undefined },
    today: () => '2026-09-05',
  });

const run = async (only: string) => {
  const d = liveDeps();
  const candidates = (await d.loadCandidates()).filter((c) => c.id === only);
  // The page-link judge is proven by its own tests; this test is about the reads and writes.
  return runIssueStructureFillJob({ ...d, loadCandidates: async () => candidates, lastTriedAt: async () => null, pageIsOwn: async () => true });
};

afterAll(async () => {
  const docs = await db.select({ id: schema.documents.id }).from(schema.documents).where(inArray(schema.documents.ipoId, ids));
  if (docs.length > 0) {
    const docIds = docs.map((d) => d.id);
    await db.delete(schema.documentFieldReceipts).where(inArray(schema.documentFieldReceipts.documentId, docIds));
    await db.delete(schema.documentPages).where(inArray(schema.documentPages.documentId, docIds));
    await db.delete(schema.documents).where(inArray(schema.documents.id, docIds));
  }
  for (const table of [schema.anchorInvestors, schema.fieldSources, schema.fieldExtractionFailures, schema.ipoSellingShareholders, schema.ipoReservation, schema.ipoValuation, schema.ipoDetails]) {
    await db.delete(table).where(inArray((table as typeof schema.ipoDetails).ipoId, ids));
  }
  await db.delete(schema.ipos).where(inArray(schema.ipos.id, ids));
  for (const id of ids) await redis.del(`cg-issue-structure:last-tried:${id}`);
});

describe('issue structure fill, real SQL (D94)', () => {
  it('fills blanks with a mark, keeps a document value, then follows a changed page only where it wrote', async () => {
    const id = await insertIpo({});
    await db.insert(schema.ipoDetails).values({ ipoId: id, dataSource: 'DRHP', creditOfSharesDate: '2026-09-04' } as never);
    const first = await run(id);
    expect(first.failed).toEqual([]);
    const [details] = await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, id));
    // D103: no share count is written, the reservation rows included.
    expect([details.sharesPreIssue, details.sharesPostIssue, details.marketMakerShares, details.retailSharesOffered]).toEqual([null, null, null, null]);
    expect(await db.select().from(schema.ipoValuation).where(eq(schema.ipoValuation.ipoId, id))).toEqual([]);
    expect(await db.select().from(schema.ipoReservation).where(eq(schema.ipoReservation.ipoId, id))).toEqual([]);
    const [ipoRow] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, id));
    expect(ipoRow.companyWebsite).toMatch(/^https:\/\/[^ ]*kwick/i);
    expect(details.marketMakerName).toBe('R.K.Stock Holding Pvt.Ltd.');
    expect(details.initiationOfRefundsDate).toBe('2026-09-02');
    expect(details.creditOfSharesDate).toBe('2026-09-04');
    const [mark] = await db.select().from(schema.fieldSources).where(and(eq(schema.fieldSources.ipoId, id), eq(schema.fieldSources.fieldName, 'initiationOfRefundsDate')));
    expect(mark.source).toBe('CHITTORGARH');
    expect(mark.dataLineage).toMatchObject({ method: 'CHITTORGARH_VALUE_FILL', value: '2026-09-02', url: expect.stringContaining('chittorgarh.com') });

    const again = await run(id);
    expect(again.written).toEqual({});

    html = PAGE.replace(/Wednesday, September 2, 2026/g, 'Thursday, September 3, 2026');
    const changed = await run(id);
    expect(changed.written).toEqual({ 'ipo_details.initiationOfRefundsDate': 1 });
    const [after] = await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, id));
    expect([after.initiationOfRefundsDate, after.creditOfSharesDate]).toEqual(['2026-09-03', '2026-09-04']);
  });

  it('fills the selling shareholders only when they add up, keeps a document list, and marks its own', async () => {
    // The captured page's own table: 10,80,000 shares, Rs 9.71 crore.
    html = PAGE;
    const sellersOf = (id: string) => db.select().from(schema.ipoSellingShareholders).where(eq(schema.ipoSellingShareholders.ipoId, id));

    const short = await insertIpo({});
    await db.insert(schema.ipoDetails).values({ ipoId: short, dataSource: 'DRHP', ofsIssue: '150000000' } as never);
    expect((await run(short)).refused.map((r) => r.reason).join()).toMatch(/do not add up/);
    expect(await sellersOf(short)).toEqual([]);

    const id = await insertIpo({});
    await db.insert(schema.ipoDetails).values({ ipoId: id, dataSource: 'DRHP', ofsIssue: '97200000' } as never);
    expect((await run(id)).written['ipo_selling_shareholders.rows']).toBe(1);
    const rows = await sellersOf(id);
    expect(rows.map((r) => [r.name, r.sharesOffered, r.amountInr, r.holderType]).sort()).toEqual([
      ['Sejal Shammer Shah', null, '58300000.00', 'PROMOTER'],
      ['Shammer Saralal Shah', null, '19400000.00', 'PROMOTER'],
      ['Tulsidas Hinduja Ashok Kumar', null, '19400000.00', 'PROMOTER'],
    ]);
    const [mark] = await db.select().from(schema.fieldSources).where(and(eq(schema.fieldSources.ipoId, id), eq(schema.fieldSources.tableName, 'ipo_selling_shareholders')));
    expect([mark.source, (mark.dataLineage as { value: string }).value]).toEqual(['CHITTORGARH', rows.map((r) => r.id).sort().join(',')]);
    expect((await run(id)).written['ipo_selling_shareholders.rows']).toBeUndefined();

    // R-PR2171 W4: the page stops printing the table; the fill's own list goes with it.
    const shown = html;
    html = PAGE.replaceAll('Offer For Sale - Selling Shareholders', 'Offer details');
    await run(id);
    expect(await sellersOf(id)).toEqual([]);
    html = shown;

    const doc = await insertIpo({});
    await db.insert(schema.ipoDetails).values({ ipoId: doc, dataSource: 'DRHP', ofsIssue: '97200000' } as never);
    await db.insert(schema.ipoSellingShareholders).values({ ipoId: doc, name: 'From The Document', normalizedName: 'from the document', sharesOffered: 1080000 });
    await run(doc);
    expect((await sellersOf(doc)).map((r) => r.name)).toEqual(['From The Document']);
  });

  it('writes nothing decided on an older read, and no number a document was refused (R-PR2166 W1, W3)', async () => {
    html = PAGE;
    const id = await insertIpo({});
    await db.insert(schema.ipoDetails).values({ ipoId: id, dataSource: 'DRHP' } as never);
    const deps = liveDeps();
    const [candidate] = (await deps.loadCandidates()).filter((c) => c.id === id);
    const { stored, last, snapshot } = await deps.loadStored(id);
    const plan = planIssueStructureFill(readChittorgarhIssueStructure(PAGE), stored, last);
    await db.update(schema.ipoDetails).set({ sharesPreIssue: 123 }).where(eq(schema.ipoDetails.ipoId, id));
    expect(await deps.apply(candidate, plan, snapshot)).toBeNull();
    expect((await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, id)))[0].sharesPreIssue).toBe(123);

    await db.execute(sql`insert into field_extraction_failures (ipo_id, table_name, field_name, row_key, rule_id, rank_attempted, extracted_value, cause)
      values (${id}::uuid, 'ipo_details', 'initiationOfRefundsDate', '', 'DOC_CHECK:date', 'DRHP', '2026-09-02', 'refused')`);
    const filled = await run(id);
    expect(filled.failed).toEqual([]);
    expect((await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, id)))[0].initiationOfRefundsDate).toBeNull();
  });

  it('reads current and recently closed IPOs only, and writes nothing to a hidden one', async () => {
    const old = await insertIpo({ openDate: '2026-05-01', closeDate: '2026-05-05' });
    const hidden = await insertIpo({ hiddenAt: new Date() });
    const all = (await liveDeps().loadCandidates()).map((c) => c.id);
    expect(all).toContain(hidden);
    expect(all).not.toContain(old);
    html = PAGE;
    expect((await run(hidden)).written).toEqual({});
    expect(await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, hidden))).toEqual([]);
  });

  it('fills a blank anchor round with no count, and never touches the exchange report row (E-fill-anchor)', async () => {
    const section = readFileSync(path.resolve(__dirname, '../fixtures/chittorgarh/chittorgarh-carlsberg-anchor-section.html'), 'utf8');
    const id = await insertIpo({ openDate: '2026-12-17', closeDate: '2026-12-21', priceRangeMin: '404', priceRangeMax: '425' });
    const rows = () => db.select().from(schema.anchorInvestors).where(eq(schema.anchorInvestors.ipoId, id));
    // Kwick's own anchor table is taken out: the page then carries one anchor round, the section's.
    html = PAGE.replace(/<tr><td>Bid Date<\/td>/g, '') + section;

    await run(id);
    const [filled] = await rows();
    expect([filled.bidDate, filled.totalSharesOffered, filled.totalAmountRaised]).toEqual(['2026-12-16', 25925665, '1101.84']);
    expect([filled.anchorInvestorsCount, filled.investorList, filled.lockIn50PercentDate]).toEqual([null, null, null]);

    expect((await run(id)).written['anchor_investors.row']).toBeUndefined();

    await db.update(schema.anchorInvestors).set({ totalAmountRaised: '1101.00', anchorInvestorsCount: 98 }).where(eq(schema.anchorInvestors.ipoId, id));
    await run(id);
    expect((await rows()).map((r) => [r.totalAmountRaised, r.anchorInvestorsCount])).toEqual([['1101.00', 98]]);
  });

  // OD-306(2): the maharaja-polyfab fault on real SQL, for each issue type.
  it.each(['MAINBOARD', 'SME'] as const)('%s: a count the newest filing prints survives another offer total, and a newer figure takes it back with its reason', async (segment) => {
    html = PAGE;
    const id = await insertIpo({ segment });
    await db.insert(schema.ipoDetails).values({ ipoId: id, dataSource: 'DRHP' } as never);
    const addDocument = async (type: 'RHP' | 'PROSPECTUS', text: string) => {
      const [doc] = await db.insert(schema.documents).values({ ipoId: id, type, title: type, url: `https://example.invalid/${id}-${type}.pdf` } as never).returning();
      await db.insert(schema.documentPages).values({ documentId: doc.id, pageNumber: 1, text });
      return doc.id;
    };
    const marketMaker = (n: string) => `Market Maker Reservation Portion ${n} Equity Shares of face value of Rs 10 each`;
    const rhp = await addDocument('RHP', marketMaker('2,83,200'));
    // The page's offer total is 56,41,600; the document prints another.
    await db.insert(schema.documentFieldReceipts).values({ documentId: rhp, tableName: 'ipo_valuation', fieldName: 'totalSharesAtCap', rowKey: 'PRICE_BAND_AD', value: '5640000' } as never);
    const marketMakerShares = async () =>
      (await db.select().from(schema.ipoDetails).where(eq(schema.ipoDetails.ipoId, id)))[0].marketMakerShares;

    await run(id);
    expect(await marketMakerShares()).toBe(283200);
    await run(id);
    expect(await marketMakerShares()).toBe(283200);

    await addDocument('PROSPECTUS', marketMaker('2,81,600'));
    const taken = await run(id);
    expect(await marketMakerShares()).toBeNull();
    expect(taken.refused.map((r) => r.reason).join()).toMatch(/marketMakerShares withheld, the newest filing does not print it/);
    const [mark] = await db.select().from(schema.fieldSources).where(and(eq(schema.fieldSources.ipoId, id), eq(schema.fieldSources.fieldName, 'marketMakerShares')));
    expect(mark.dataLineage).toMatchObject({ value: 'null', withheld: 'the newest filing does not print it on its row' });
  });

  it('reads the total of the newest prospectus when two are on file', async () => {
    html = PAGE;
    const id = await insertIpo({ segment: 'SME' });
    await db.insert(schema.ipoDetails).values({ ipoId: id, dataSource: 'DRHP' } as never);
    const total = async (sequenceNumber: number, value: string) => {
      const [doc] = await db.insert(schema.documents).values({ ipoId: id, type: 'PROSPECTUS', title: 'P', sequenceNumber, url: `https://example.invalid/${id}-${sequenceNumber}.pdf` } as never).returning();
      await db.insert(schema.documentFieldReceipts).values({ documentId: doc.id, tableName: 'ipo_valuation', fieldName: 'totalSharesAtCap', rowKey: 'PRICE_BAND_AD', value } as never);
    };
    await total(1, '5640000');
    await total(2, '5641600');
    const done = await run(id);
    expect(done.refused.map((r) => r.reason).join()).not.toMatch(/our document prints an offer/);
  });
});
