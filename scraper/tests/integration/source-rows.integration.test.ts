// W5-01 (requirement 5.2): one row per source page, latest answer only, and silence removes nothing.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { saveSourceRow, type FieldCell } from '@ipodhan/shared/write-path';
import { FEATURE_FLAGS } from '../../src/config/feature-flags';
import { recordRefusedBand, recordScrapedRefusal, recordWebAnswers } from '../../src/services/source-answers';
import { mapBSEToScrapedIPO } from '../../src/scrapers/bse-api-scraper';

const flags = FEATURE_FLAGS as unknown as { ENABLE_SOURCE_ROWS: boolean };
const LINK = 'https://example.com/issue';
const FIRST = '2026-12-01T04:00:00.000Z';
const SECOND = '2026-12-02T05:30:00.000Z';
const CG_PAGE = 'https://www.chittorgarh.com/ipo/cabikon-ipo/1/';

let db: any;
let schema: any;
beforeAll(async () => {
  db = (await import('@ipodhan/shared')).db;
  schema = await import('@ipodhan/shared/db/schema');
});
// The CI step shares one database across files, and some count every IPO row.
afterAll(async () => { await db.execute(sql`truncate table ipos cascade`); });
afterEach(() => { flags.ENABLE_SOURCE_ROWS = false; });

async function seedIpo(extra: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await db.insert(schema.ipos).values({
    id, companyName: `Cabikon ${id} Limited`, slug: `cabikon-${id}`, segment: 'MAINBOARD', offeringType: 'IPO', status: 'OPEN', ...extra,
  });
  return id;
}
const rows = async (ipoId: string): Promise<Array<{ link: string; fields: Record<string, any> }>> =>
  (await db.execute(sql`SELECT link, fields FROM ipo_source_rows WHERE ipo_id = ${ipoId} ORDER BY link`)).rows;
const stated = (value: unknown): FieldCell => ({ status: 'STATED', value });
const save = (ipoId: string, readAt: string, fields: Record<string, FieldCell>, fingerprint: string | null = null, coverCin: string | null = null) =>
  saveSourceRow(db, { ipoId, sourceType: 'NSE', link: LINK, dateUnknown: true, readAt, fingerprint, coverCin, fields });
const cin = async (ipoId: string) => (await db.execute(sql`SELECT cover_cin FROM ipo_source_rows WHERE ipo_id = ${ipoId}`)).rows[0].cover_cin;

describe('saveSourceRow: a repeat read of one source', () => {
  it('keeps one row, and a value the later read lacks keeps its own first read time', async () => {
    const ipo = await seedIpo();
    await save(ipo, FIRST, { lot_size: stated(130), open_date: stated('2027-01-02'), close_date: stated('2027-01-06') });
    await save(ipo, SECOND, { lot_size: stated(140), open_date: { status: 'NOT_FOUND', value: null } });
    const after = await rows(ipo);
    expect(after).toHaveLength(1);
    expect(after[0].fields).toEqual({
      lot_size: { status: 'STATED', value: 140, readAt: SECOND },
      open_date: { status: 'STATED', value: '2027-01-02', readAt: FIRST },
      close_date: { status: 'STATED', value: '2027-01-06', readAt: FIRST },
    });
  });

  it('keeps a value through a failed fetch; a refused value and a withdrawal replace it', async () => {
    const ipo = await seedIpo();
    await save(ipo, FIRST, { lot_size: stated(130), face_value: stated(10), open_date: stated('2027-01-02') });
    await save(ipo, SECOND, {
      lot_size: { status: 'FAILED', value: null, errorCode: 'FETCH_FAILED' },
      face_value: { status: 'FAILED', value: -1, errorCode: 'WRITE_CHECK' },
      open_date: { status: 'NOT_PRINTED', value: null },
    });
    const [{ fields }] = await rows(ipo);
    expect(fields.lot_size).toEqual({ status: 'STATED', value: 130, readAt: FIRST });
    expect(fields.face_value).toMatchObject({ status: 'FAILED', value: -1, readAt: SECOND });
    expect(fields.open_date).toEqual({ status: 'NOT_PRINTED', value: null, readAt: SECOND });
  });

  it('where nothing was ever read, the latest reason stands', async () => {
    const ipo = await seedIpo();
    await save(ipo, FIRST, { lot_size: { status: 'NOT_FOUND', value: null } });
    await save(ipo, SECOND, { lot_size: { status: 'FAILED', value: null, errorCode: 'FETCH_FAILED' } });
    expect((await rows(ipo))[0].fields.lot_size).toEqual({ status: 'FAILED', value: null, errorCode: 'FETCH_FAILED', readAt: SECOND });
  });

  it('a value saved before read times existed keeps the time its row was read', async () => {
    const ipo = await seedIpo();
    await db.execute(sql`INSERT INTO ipo_source_rows (ipo_id, source_type, link, date_unknown, read_at, read_status, fields)
      VALUES (${ipo}, 'NSE', ${LINK}, true, ${FIRST}, 'OK', ${JSON.stringify({ lot_size: stated(130) })}::jsonb)`);
    await save(ipo, SECOND, { open_date: stated('2027-01-02') });
    expect((await rows(ipo))[0].fields.lot_size).toEqual({ status: 'STATED', value: 130, readAt: FIRST });
  });

  it('a new file at the same link replaces the whole row', async () => {
    const ipo = await seedIpo();
    await save(ipo, FIRST, { lot_size: stated(130), open_date: stated('2027-01-02') }, 'a'.repeat(64), 'U11111MH2001PLC111111');
    await save(ipo, FIRST, { lot_size: stated(130) }, 'a'.repeat(64));
    expect(await cin(ipo)).toBe('U11111MH2001PLC111111');
    await save(ipo, SECOND, { lot_size: stated(150) }, 'b'.repeat(64));
    expect(await cin(ipo)).toBeNull();
    const after = await rows(ipo);
    expect(after).toHaveLength(1);
    expect(after[0].fields).toEqual({ lot_size: { status: 'STATED', value: 150, readAt: SECOND } });
  });
  it('a read without a file hash merges, and keeps the stored hash and cover CIN', async () => {
    const ipo = await seedIpo();
    await save(ipo, FIRST, { lot_size: stated(130), open_date: stated('2027-01-02') }, 'a'.repeat(64), 'U11111MH2001PLC111111');
    await save(ipo, SECOND, { lot_size: { status: 'FAILED', value: null, errorCode: 'FETCH_FAILED' }, open_date: stated('2027-01-03') });
    expect((await rows(ipo))[0].fields).toEqual({
      lot_size: { status: 'STATED', value: 130, readAt: FIRST },
      open_date: { status: 'STATED', value: '2027-01-03', readAt: SECOND },
    });
    expect(await cin(ipo)).toBe('U11111MH2001PLC111111');
    // The stored hash survived, so the same file is still the same file.
    await save(ipo, SECOND, { open_date: stated('2027-01-03') }, 'a'.repeat(64));
    expect((await rows(ipo))[0].fields.lot_size).toEqual({ status: 'STATED', value: 130, readAt: FIRST });
  });
});

describe('recordWebAnswers', () => {
  it('with the switch off saves nothing', async () => {
    const ipo = await seedIpo();
    await recordWebAnswers(db, { ipoId: ipo, source: 'NSE', values: { lot_size: 130 } });
    expect(await rows(ipo)).toEqual([]);
  });

  it('files each source once, with its link, a read time per value and the money unit', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const ipo = await seedIpo({ verifierUrl: CG_PAGE });
    await recordWebAnswers(db, { ipoId: ipo, source: 'CHITTORGARH', values: { lot_size: 130, issue_size: 340000000 } });
    await recordWebAnswers(db, { ipoId: ipo, source: 'CHITTORGARH', values: { lot_size: 140, issue_size: '' } });
    const after = await rows(ipo);
    expect(after.map((r) => r.link)).toEqual([CG_PAGE]);
    expect(after[0].fields.lot_size).toMatchObject({ status: 'STATED', value: 140 });
    expect(after[0].fields.issue_size).toMatchObject({ value: 340000000, unit: 'RUPEE' });
    expect(after[0].fields.issue_size.readAt < after[0].fields.lot_size.readAt).toBe(true);
  });

  it('keeps one Chittorgarh row when the page link becomes known after the first answer', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const ipo = await seedIpo();
    await recordWebAnswers(db, { ipoId: ipo, source: 'CHITTORGARH', values: { lot_size: 130 } });
    await db.execute(sql`UPDATE ipos SET verifier_url = ${CG_PAGE} WHERE id = ${ipo}`);
    await recordWebAnswers(db, { ipoId: ipo, source: 'CHITTORGARH', values: { issue_size: 340000000 } });
    const after = await rows(ipo);
    expect(after.map((r) => r.link)).toEqual([CG_PAGE]);
    expect(Object.keys(after[0].fields).sort()).toEqual(['issue_size', 'lot_size']);
  });
});

// W5-07 (requirement 5.3): the saved rows themselves.
describe.each([
  ['mainboard', 'MAINBOARD', 'NSE', 130],
  ['NSE SME', 'SME', 'NSE', 1200],
  ['BSE SME', 'SME', 'BSE', 2000],
] as const)('saved values are checked cell by cell (%s)', (_type, segment, source, lot) => {
  it('every saved value has its link and read time, and a refused one holds no value', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const ipo = await seedIpo({ segment });
    await recordWebAnswers(db, { ipoId: ipo, source, values: { lot_size: lot, open_date: 'soon', issue_size_shares: 500000 } });
    const [row] = await rows(ipo);
    expect(row.link).toMatch(/^https:/);
    expect(row.fields.lot_size).toMatchObject({ status: 'STATED', value: lot, readAt: expect.any(String) });
    expect(row.fields.issue_size_shares).toMatchObject({ status: 'STATED', value: 500000 });
    expect(row.fields.open_date).toMatchObject({ status: 'FAILED', errorCode: 'WRITE_CHECK', readAt: expect.any(String) });
    expect(row.fields.open_date).not.toHaveProperty('value');
  });
});

describe('a refused BSE price band leaves one FAILED source record (requirement 4.3)', () => {
  const band = { printed: '120.00-100.00', reason: 'BAND_MAX_BELOW_MIN: band max 100 is below min 120' };
  const failed = { status: 'FAILED', value: band.printed, errorCode: 'BAND_MAX_BELOW_MIN', reason: band.reason };

  it.each(['MAINBOARD', 'SME'])('scrape record and job reads land on one row, %s', async (segment) => {
    flags.ENABLE_SOURCE_ROWS = true;
    const ipo = await seedIpo({ segment });
    await recordWebAnswers(db, { ipoId: ipo, source: 'BSE', values: { price_range_min: 100, price_range_max: 120 } });
    const scraped = mapBSEToScrapedIPO(
      { Scrip_name: 'Cabikon', Start_Dt: '2026-12-01T00:00:00', End_Dt: '2026-12-03T00:00:00', Status: 'L', IR_flag: 'IPO', IR_FLAG_FULL: 'Book Building', IPO_NO: 7770, Scrip_cd: 1 },
      { IPO_NO: '7770', ScripName: 'Cabikon', Price_Band: band.printed } as never
    );
    await recordScrapedRefusal({ sourceKeyDb: () => db }, ipo, scraped);
    await recordRefusedBand(db, ipo, 'BSE', band);
    const after = await rows(ipo);
    expect(after).toHaveLength(1);
    expect(after[0].fields.price_range_min).toMatchObject(failed);
    expect(after[0].fields.price_range_max).toMatchObject(failed);
  });
});
