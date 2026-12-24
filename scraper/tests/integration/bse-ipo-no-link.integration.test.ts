import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { db } from '@ipodhan/shared';
import { ipos, ipoSourceKeys } from '@ipodhan/shared/db/schema';
import { runBseKeyPass, applyBseKey } from '../../src/services/bse-ipo-no-link.js';
import type { KeyDecision } from '../../src/services/bse-ipo-no-link-plan.js';
import type { BSEDetailRow } from '../../src/scrapers/bse-api-scraper.js';

/**
 * E-bse-ipo-no-gap against Postgres (ipodhan_test): the pass writes the BSE_IPO_NO key AND ipos.bse_ipo_no in one
 * transaction (the column write sees the key because its repository is built over the open transaction), a second run
 * writes nothing, a number another row holds is never written, a twin blocks both rows, and a failed OD-85 bind
 * re-check writes nothing.
 *
 * From scraper/:
 *   service postgresql start
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ipodhan_test \
 *     npx vitest run -c vitest.integration.config.ts tests/integration/bse-ipo-no-link.integration.test.ts
 */
const RUN = randomUUID().slice(0, 8);
const NO_A = 990001;
const NO_TAKEN = 990002;
const NO_TWIN = 990003;
const MARK = `bse-link-it-${RUN}`;
const ids: string[] = [];

async function insertRow(name: string, open: string, close: string, extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  ids.push(id);
  await db.insert(ipos).values({
    id,
    companyName: name,
    slug: `${MARK}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${id.slice(0, 4)}`,
    status: 'LISTED',
    offeringType: 'IPO',
    segment: 'MAINBOARD',
    openDate: open,
    closeDate: close,
    priceRangeMax: '100',
    ...extra,
  } as never);
  return id;
}

const detailRow = (no: number, name: string, open = '10 Nov 2026', close = '12 Nov 2026'): BSEDetailRow =>
  ({ IPO_NO: String(no), ScripName: name, Issue_Period: `${open} to ${close}`, Price_Band: '90.00-100.00' }) as BSEDetailRow;

/** An issue older than anything judged: what BSE holds below a range, and where the downward read stops. */
const earlier = { ScripName: 'Earlier Issue Limited', Issue_Period: '01 Jan 2024 to 03 Jan 2024' } as BSEDetailRow;

const runPass = (details: Record<number, BSEDetailRow>, numbers: number[], apply = true) =>
  runBseKeyPass({ db: db as never, today: '2026-12-14', apply, mode: 'repair', numbers, fetchDetail: async (n) => details[n] ?? (n < Math.min(...numbers) ? earlier : null), paceMs: 0, boundBy: MARK, onlySlugs: undefined });

async function keysOf(id: string) {
  return db.select().from(ipoSourceKeys).where(eq(ipoSourceKeys.ipoId, id));
}
async function bseNoOf(id: string) {
  const r = await db.select({ n: ipos.bseIpoNo }).from(ipos).where(eq(ipos.id, id));
  return r[0]?.n ?? null;
}

async function cleanup() {
  if (ids.length === 0) return;
  await db.delete(ipoSourceKeys).where(inArray(ipoSourceKeys.ipoId, ids));
  await db.delete(ipos).where(inArray(ipos.id, ids));
}

describe('bse-ipo-no-link pass (integration)', () => {
  beforeAll(cleanup);
  afterAll(cleanup);

  it('links on exact name and dates, writes key and column together, and a second run writes nothing', async () => {
    const id = await insertRow(`Link Probe ${RUN} Limited`, '2026-11-10', '2026-11-12');
    const details = { [NO_A]: detailRow(NO_A, `LINK PROBE ${RUN} LTD.`) };
    const dry = await runPass(details, [NO_A], false);
    expect(dry.counts.LINK).toBe(1);
    expect(await bseNoOf(id)).toBeNull();

    const first = await runPass(details, [NO_A]);
    expect(first.linked).toBe(1);
    expect(first.failed).toBe(0);
    const keys = await keysOf(id);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: String(NO_A), state: 'ACTIVE', boundVia: 'NAME', boundBy: MARK });
    expect(await bseNoOf(id)).toBe(NO_A);

    const second = await runPass(details, [NO_A]);
    expect(second.linked).toBe(0);
    expect(await keysOf(id)).toHaveLength(1);
  });

  it('a number another row already holds is never written to a second row', async () => {
    const holder = await insertRow(`Holder ${RUN} Limited`, '2026-09-01', '2026-09-03');
    await db.insert(ipoSourceKeys).values({ ipoId: holder, source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: String(NO_TAKEN), bindingValue: String(NO_TAKEN), state: 'ACTIVE', boundVia: 'NAME', boundBy: MARK } as never);
    const other = await insertRow(`Taken Probe ${RUN} Limited`, '2026-11-10', '2026-11-12');
    const res = await runPass({ [NO_TAKEN]: detailRow(NO_TAKEN, `Taken Probe ${RUN} Limited`) }, [NO_TAKEN]);
    // The number is bound, so the pass never even reads it: nothing is linked and nothing is written.
    expect(res.linked).toBe(0);
    expect(await keysOf(other)).toHaveLength(0);
    expect(await bseNoOf(other)).toBeNull();
  });

  it('a twin row (same name, hidden) blocks both rows: nothing written', async () => {
    const a = await insertRow(`Twin Probe ${RUN} Limited`, '2026-11-10', '2026-11-12');
    const b = await insertRow(`Twin Probe ${RUN} Limited`, '2026-11-10', '2026-11-12', { hiddenAt: new Date() });
    const res = await runPass({ [NO_TWIN]: detailRow(NO_TWIN, `Twin Probe ${RUN} Limited`) }, [NO_TWIN]);
    expect(res.linked).toBe(0);
    expect(res.decisions.find((d) => d.row.id === a)?.verdict).toBe('TWIN');
    expect(await keysOf(a)).toHaveLength(0);
    expect(await keysOf(b)).toHaveLength(0);
  });

  it('a failed OD-85 bind re-check writes nothing (open date beyond the same-offering window)', async () => {
    const id = await insertRow(`Recheck Probe ${RUN} Limited`, '2026-11-10', '2026-11-12');
    const decision = {
      verdict: 'LINK',
      reason: 'hand-built',
      row: { id, slug: 'x', companyName: 'x', status: 'LISTED', openDate: '2026-11-10', closeDate: '2026-11-12', priceMax: 100, inScope: true, held: false, hasBseKey: false, bseKeyNeedsPerson: false },
      detail: { ipoNo: 990009, name: 'x', open: '2024-01-01', close: '2024-01-03', extended: false, priceMax: 100 },
    } as KeyDecision;
    await expect(applyBseKey(db as never, decision, MARK)).rejects.toMatchObject({ recheck: true });
    expect(await keysOf(id)).toHaveLength(0);
    expect(await bseNoOf(id)).toBeNull();
  });
});

describe('bse-ipo-no-link pass: ACTIVE key whose number never reached the row', () => {
  afterAll(cleanup);

  it('fills ipos.bse_ipo_no from the key without reading BSE, and leaves a row showing another number alone', async () => {
    const empty = await insertRow(`Fill Probe ${RUN} Limited`, '2026-11-10', '2026-11-12');
    const other = await insertRow(`Differs Probe ${RUN} Limited`, '2026-11-10', '2026-11-12', { bseIpoNo: 990008 });
    for (const [ipoId, no] of [[empty, '990006'], [other, '990007']] as const) {
      await db.insert(ipoSourceKeys).values({ ipoId, source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: no, bindingValue: no, state: 'ACTIVE', boundVia: 'CREATE', boundBy: MARK } as never);
    }
    const slugs = new Set((await db.select({ slug: ipos.slug }).from(ipos).where(inArray(ipos.id, [empty, other]))).map((r) => r.slug));
    const res = await runBseKeyPass({ db: db as never, today: '2026-12-14', apply: true, mode: 'repair', numbers: [], fetchDetail: async () => null, paceMs: 0, boundBy: MARK, onlySlugs: slugs });
    expect(res.counts).toEqual({ COLUMN_FILL: 1, KEY_COLUMN_DIFFERS: 1 });
    expect(res.filledSlugs).toHaveLength(1);
    expect(res.linked).toBe(0);
    expect(await bseNoOf(empty)).toBe(990006);
    expect(await bseNoOf(other)).toBe(990008);
  });
});
