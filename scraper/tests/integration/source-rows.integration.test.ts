// W5-01 (requirement 5.2): one row per source page, latest answer only, and silence removes nothing.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { NEW_FIELDS, refusedCell, saveSourceRow, type FieldCell } from '@ipodhan/shared/write-path';
import { FEATURE_FLAGS } from '../../src/config/feature-flags';
import { recordRefusedBand, recordScrapedRefusal, recordWebAnswers, TRACKED_FIELDS } from '../../src/services/source-answers';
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
      face_value: refusedCell('WRITE_CHECK', 'not a valid positive value; the source said -1'),
      open_date: { status: 'NOT_PRINTED', value: null },
    });
    const [{ fields }] = await rows(ipo);
    expect(fields.lot_size).toEqual({ status: 'STATED', value: 130, readAt: FIRST });
    expect(fields.face_value).toMatchObject({ status: 'FAILED', errorCode: 'WRITE_CHECK', readAt: SECOND });
    expect(fields.face_value).not.toHaveProperty('value');
    expect(fields.open_date).toEqual({ status: 'NOT_PRINTED', value: null, readAt: SECOND });
  });

  it('where nothing was ever read, the latest reason stands', async () => {
    const ipo = await seedIpo();
    await save(ipo, FIRST, { lot_size: { status: 'NOT_FOUND', value: null } });
    await save(ipo, SECOND, { lot_size: { status: 'FAILED', value: null, errorCode: 'FETCH_FAILED' } });
    expect((await rows(ipo))[0].fields.lot_size).toEqual({ status: 'FAILED', value: null, errorCode: 'FETCH_FAILED', readAt: SECOND });
  });

  it('a refusal stays through a later failed fetch and a later silence, and a good value replaces it', async () => {
    const ipo = await seedIpo();
    await save(ipo, FIRST, { lot_size: refusedCell('LOT_NOT_WHOLE_NUMBER', 'lot 12.5') });
    await save(ipo, SECOND, { lot_size: { status: 'FAILED', value: null, errorCode: 'FETCH_FAILED' } });
    await save(ipo, SECOND, { lot_size: { status: 'NOT_FOUND', value: null } });
    expect((await rows(ipo))[0].fields.lot_size).toMatchObject({ errorCode: 'LOT_NOT_WHOLE_NUMBER', readAt: FIRST });
    await save(ipo, SECOND, { lot_size: stated(130) });
    expect((await rows(ipo))[0].fields.lot_size).toEqual({ status: 'STATED', value: 130, readAt: SECOND });
  });

  it('a merging read with no published date keeps the known one', async () => {
    const ipo = await seedIpo();
    const read = (publishedDate: string | null) => saveSourceRow(db, {
      ipoId: ipo, sourceType: 'NSE', link: LINK, publishedDate, dateUnknown: publishedDate === null, readAt: FIRST, fields: { lot_size: stated(130) },
    });
    await read('2026-11-30');
    await read(null);
    const [row] = (await db.execute(sql`SELECT published_date::text AS d, date_unknown AS u FROM ipo_source_rows WHERE ipo_id = ${ipo}`)).rows;
    expect(row).toEqual({ d: '2026-11-30', u: false });
  });

  it('a document read with no file hash merges into the stored row', async () => {
    const ipo = await seedIpo();
    const read = (fingerprint: string | null, value: number) => saveSourceRow(db, {
      ipoId: ipo, sourceType: 'RHP', link: LINK, dateUnknown: true, readAt: FIRST, fingerprint, fields: { lot_size: stated(value) },
    });
    await read('a'.repeat(64), 130);
    await read(null, 140);
    expect((await rows(ipo))[0].fields.lot_size).toMatchObject({ value: 140 });
    await db.execute(sql`DELETE FROM ipo_source_rows WHERE ipo_id = ${ipo}`);
    await expect(read(null, 130)).rejects.toThrow();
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
    expect(row.fields.open_date).toMatchObject({ status: 'FAILED', errorCode: 'DATE_FORMAT_AMBIGUOUS', readAt: expect.any(String) });
    expect(row.fields.open_date).not.toHaveProperty('value');
  });
});

describe('a refused BSE price band leaves one FAILED source record (requirement 4.3)', () => {
  const band = { printed: '120.00-100.00', reason: 'BAND_MAX_BELOW_MIN: band max 100 is below min 120' };
  const failed = { status: 'FAILED', errorCode: 'BAND_MAX_BELOW_MIN', reason: `${band.reason}; the source said "${band.printed}"`, refused: true };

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
    expect(after[0].fields.price_range_max).not.toHaveProperty('value');
  });
});

// W5-08 (requirement 5.4): a value that fails its check is kept as failed, by the Workflow 4 check.
describe.each([
  ['mainboard', 'MAINBOARD', 'NSE', 130],
  ['NSE SME', 'SME', 'NSE', 1200],
  ['BSE SME', 'SME', 'BSE', 2000],
] as const)('a refused value is kept as failed (%s)', (_type, segment, source, lot) => {
  const answer = async (ipoId: string, values: Record<string, unknown>) => {
    await recordWebAnswers(db, { ipoId, source, values });
    return (await rows(ipoId))[0].fields;
  };
  const expectRefused = (cell: any, errorCode: string, given: string) => {
    expect(cell).toMatchObject({ status: 'FAILED', errorCode, refused: true, readAt: expect.any(String) });
    expect(cell).not.toHaveProperty('value');
    expect(cell.reason).toContain(given);
  };

  it('bad dates, a part lot and a reversed band each fail with a code and the refused text', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const fields = await answer(await seedIpo({ segment }), {
      open_date: '2026-02-31', close_date: '2026-13-45', initiation_of_refunds_date: '2026-12-31junk',
      lot_size: 12.5, price_range_min: 110, price_range_max: 100, issue_size_shares: 500000,
    });
    expectRefused(fields.open_date, 'DATE_INVALID', '2026-02-31');
    expectRefused(fields.close_date, 'DATE_INVALID', '2026-13-45');
    expectRefused(fields.initiation_of_refunds_date, 'WRITE_CHECK', '2026-12-31junk');
    expectRefused(fields.lot_size, 'LOT_NOT_WHOLE_NUMBER', '12.5');
    expectRefused(fields.price_range_min, 'BAND_MAX_BELOW_MIN', '110');
    expectRefused(fields.price_range_max, 'BAND_MAX_BELOW_MIN', '100');
    expect(fields.issue_size_shares).toMatchObject({ status: 'STATED', value: 500000 });
  });

  it('a bad value replaces that source\'s earlier one; a blank one does not; the others are saved', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const ipo = await seedIpo({ segment });
    await answer(ipo, { lot_size: lot, face_value: 10 });
    const fields = await answer(ipo, { lot_size: -5, face_value: '  ', issue_size_shares: 500000 });
    expectRefused(fields.lot_size, 'LOT_NOT_WHOLE_NUMBER', '-5');
    expect(fields.face_value).toMatchObject({ status: 'STATED', value: 10 });
    expect(fields.issue_size_shares).toMatchObject({ status: 'STATED' });
    const read = (await db.execute(sql`SELECT read_status FROM ipo_source_rows WHERE ipo_id = ${ipo}`)).rows[0];
    expect(read.read_status).toBe('PARTIAL');
    expect((await answer(ipo, { lot_size: lot })).lot_size).toMatchObject({ status: 'STATED', value: lot });
  });

  it('a refused value does not refuse another: a reversed band leaves a good lot stated', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const rule = segment === 'SME' ? '{"min_lots": 2, "value_above_inr": 200000}' : '{"min_value_inr": 10000, "max_value_inr": 15000}';
    await db.execute(sql`DELETE FROM regulatory_limits`);
    await db.execute(sql`INSERT INTO regulatory_limits (rule_key, segment, value, effective_from, verified, source)
      VALUES ('min_application', ${segment}, ${rule}::jsonb, '2000-01-01', true, 'ICDR')`);
    const goodLot = segment === 'SME' ? 1200 : 105;
    const fields = await answer(await seedIpo({ segment }), {
      price_range_min: 142, price_range_max: 90, lot_size: goodLot, open_date: '28 Dec 2026', close_date: '30-12-2026',
    });
    await db.execute(sql`DELETE FROM regulatory_limits`);
    expectRefused(fields.price_range_max, 'BAND_MAX_BELOW_MIN', '90');
    expect(fields.lot_size).toMatchObject({ status: 'STATED', value: goodLot });
    expect(fields.open_date).toMatchObject({ status: 'STATED', value: '28 Dec 2026' });
    expect(fields.close_date).toMatchObject({ status: 'STATED', value: '30-12-2026' });
  });

  it('a refused value never refuses another field of the same answer (band, lot, each date)', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const rule = segment === 'SME' ? '{"min_lots": 2, "value_above_inr": 200000}' : '{"min_value_inr": 10000, "max_value_inr": 15000}';
    await db.execute(sql`DELETE FROM regulatory_limits`);
    await db.execute(sql`INSERT INTO regulatory_limits (rule_key, segment, value, effective_from, verified, source)
      VALUES ('min_application', ${segment}, ${rule}::jsonb, '2000-01-01', true, 'ICDR')`);
    const good: Record<string, unknown> = {
      open_date: '2026-12-28', close_date: '2026-12-30', allotment_date: '2026-12-31', initiation_of_refunds_date: '2027-01-01',
      listing_date: '2027-01-04', price_range_min: 135, price_range_max: 142, lot_size: segment === 'SME' ? 1200 : 105,
    };
    const dates = Object.keys(good).filter((k) => k.endsWith('date'));
    const cases: Array<[string[], Record<string, unknown>]> = [
      [['price_range_min', 'price_range_max'], { price_range_min: 142, price_range_max: 90 }],
      [['lot_size'], { lot_size: 12.5 }],
      ...dates.flatMap((key) => ['2027-02-31', '2027-01-20junk', 'soon'].map(
        (bad): [string[], Record<string, unknown>] => [[key], { [key]: bad }])),
    ];
    for (const [refused, bad] of cases) {
      const fields = await answer(await seedIpo({ segment }), { ...good, ...bad });
      for (const key of Object.keys(good)) {
        expect([JSON.stringify(bad), key, fields[key].status]).toEqual([JSON.stringify(bad), key, refused.includes(key) ? 'FAILED' : 'STATED']);
      }
    }
    await db.execute(sql`DELETE FROM regulatory_limits`);
  });

  it('a refused share count does not refuse the values checked against it', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const reservation = [{ category: 'QIB', shares: 5000000 }, { category: 'RETAIL', shares: 5000000 }];
    // 500 shares x the price does not give the issue size, so the share count is the wrong value.
    const fields = await answer(await seedIpo({ segment }), {
      price_range_min: 95, price_range_max: 100, lot_size: 1000, issue_size: 1000000000,
      issue_size_shares: 500, reservation, market_maker_shares: 500000,
    });
    expect(fields.issue_size_shares).toMatchObject({ status: 'FAILED', refused: true });
    expect(fields.reservation).toMatchObject({ status: 'STATED' });
    expect(fields.market_maker_shares).toMatchObject({ status: 'STATED', value: 500000 });
  });

  it('a verified limit refuses here as in Workflow 4; an unverified one keeps the value', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const limit = (verified: boolean) => db.execute(sql`INSERT INTO regulatory_limits (rule_key, segment, value, effective_from, verified, source)
      VALUES ('price_band_cap_max_pct_of_floor', 'ALL', '{"max_pct": 120}'::jsonb, '2000-01-01', ${verified}, 'ICDR 29(2)')`);
    const clear = () => db.execute(sql`DELETE FROM regulatory_limits`);
    await clear();
    const band = { price_range_min: 100, price_range_max: 130 };
    await limit(false);
    expect((await answer(await seedIpo({ segment }), band)).price_range_max).toMatchObject({ status: 'STATED', value: 130 });
    await clear();
    await limit(true);
    const fields = await answer(await seedIpo({ segment }), band);
    expectRefused(fields.price_range_min, 'BAND_CAP_OVER_120PCT', '100');
    expectRefused(fields.price_range_max, 'BAND_CAP_OVER_120PCT', '130');
    await clear();
  });
});

const BAND = ['price_range_min', 'price_range_max'];

function goodAnswer(lot: number): Record<string, unknown> {
  return {
    open_date: '2026-12-28', close_date: '2026-12-30', allotment_date: '2026-12-31', initiation_of_refunds_date: '2027-01-01',
    listing_date: '2027-01-04', refund_date: '2027-01-01', credit_date: '2027-01-01',
    price_range_min: 95, price_range_max: 100, final_price: 100, face_value: 10, lot_size: lot,
    issue_size: 1000000000, fresh_issue: 800000000, issue_size_shares: 10000000,
    shares_pre_issue: 20000000, shares_post_issue: 28000000, net_offer_shares: 9500000,
    market_maker_name: 'Cabikon Securities', market_maker_shares: 500000,
    lead_managers: ['Cabikon Capital'], pe_at_floor: 20, pe_at_cap: 22, pat: { FY2026: 100 }, promoter_holding_pre_issue: 70,
    retail_shares_offered: 3500000,
    subscription: [{ category: 'QIB', times: 2, sharesBid: 7000000, sharesOffered: 3500000 }],
    reservation: [{ category: 'QIB', shares: 5000000 }, { category: 'RETAIL', shares: 5000000 }],
    company_description: 'Cabikon makes electrical goods for homes and small factories in India.',
    financials: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'LAKH', revenue: 100 }],
    objectives: [{ sno: 1, description: 'Working capital', amount: 10 }],
    shareholding: [{ holderClass: 'Promoters', pctPre: 70 }, { holderClass: 'Public', pctPre: 30 }],
    kpis: [{ name: 'ROE', periodLabel: 'FY2026', value: 12, unit: 'PERCENT' }],
    peers: [{ companyName: 'Peer Limited', peRatio: 20 }],
    company_website: 'https://www.cabikon.com',
    competitive_strengths: [{ text: 'A long record of supply to large buyers.' }],
    anchor_investors: [{ name: 'Alpha Fund', type: 'FII', shares: 1000000, amount: 100000000, percentOfIssue: 10 }],
    selling_shareholders: [{ name: 'Asha Rao', sharesOffered: 2000000 }],
    employee_discount: 5,
    lead_managers_combined_record: { issues: 10, closedBelow: 2 },
    company_address: '12 Industrial Area, Wakad, Pune 411057',
    company_phone: '+91 20 1234 5678',
    company_email: 'investors@cabikon.com',
    price_block: { previousClosePrice: 100 },
  };
}

// Every bad value here is refused by at least one check; the others of the answer stay good.
const BAD: Record<string, unknown[]> = {
  open_date: ['2027-02-31', '2026-12-28junk', 'soon'], close_date: ['2027-02-31', '2027-01-20junk', '2026-12-01'],
  allotment_date: ['2027-02-31', '2027-01-20junk', '2026-12-01'], initiation_of_refunds_date: ['2027-02-31', '2026-01-20junk', '2026-12-01'],
  listing_date: ['2027-02-31', '2026-12-01junk', '2026-12-01'], refund_date: ['soon', '2027-02-31', '2027-01-20junk', '2026-12-01'], credit_date: ['soon', '2027-02-31', '2026-12-01'],
  lot_size: [12.5, -5, 1], final_price: [-1], face_value: [-1], issue_size: [-1], issue_size_shares: [500, -5, 'x'],
  shares_pre_issue: [-5, 'x'], shares_post_issue: [-5], net_offer_shares: [-5], market_maker_name: ['x'], market_maker_shares: [-5, 1, 999999999],
  lead_managers: [['']], pe_at_floor: [-1], pe_at_cap: [-1], pat: [{ FY2026: 'x' }], promoter_holding_pre_issue: [150], retail_shares_offered: [-1],
  subscription: [[{ category: 'QIB', times: 9, sharesBid: 7000000, sharesOffered: 3500000 }]],
  reservation: [[{ category: 'QIB', shares: 1 }]], company_description: ['short'],
  financials: [[{ fiscalYear: 2026, basis: 'RESTATED', unit: 'LAKH' }, { fiscalYear: 2026, basis: 'RESTATED', unit: 'LAKH' }]],
  objectives: [[{ sno: 1, description: 'Working capital', amount: 500 }]], shareholding: [[{ holderClass: 'Promoters', pctPre: 70 }]],
  kpis: [[{ name: 'x' }]], peers: [[{ companyName: 'x' }]], company_website: ['https://www.nseindia.com'],
  competitive_strengths: [[{ text: 'x' }]], anchor_investors: [[{ name: 'x' }]], selling_shareholders: [[{ name: 'x' }]],
  employee_discount: [-5], lead_managers_combined_record: ['x'], company_address: ['x'], company_phone: ['x'], company_email: ['x'],
  price_block: ['x'],
};

// W5-08: refuse one field and no other may change, over every check on this save path (answerCell shape check,
// validateFieldRules, checkSourceCells with each new field's own check), in any key order of the answer.
// The given order, the reverse, and three fixed shuffles.
const orders = (values: Record<string, unknown>): Array<Record<string, unknown>> => {
  const shuffled = (seed: number) => {
    const keys = Object.keys(values);
    for (let i = keys.length - 1, x = seed; i > 0; i--) {
      x = (x * 48271) % 2147483647;
      const j = x % (i + 1);
      [keys[i], keys[j]] = [keys[j], keys[i]];
    }
    return keys;
  };
  return [Object.keys(values), Object.keys(values).reverse(), shuffled(7), shuffled(101), shuffled(9973)]
    .map((keys) => Object.fromEntries(keys.map((k) => [k, values[k]])));
};

describe.each([
  ['mainboard', 'MAINBOARD', 'NSE', 105, '{"min_value_inr": 10000, "max_value_inr": 15000}'],
  ['NSE SME', 'SME', 'NSE', 1200, '{"min_lots": 2, "value_above_inr": 200000}'],
  ['BSE SME', 'SME', 'BSE', 1200, '{"min_lots": 2, "value_above_inr": 200000}'],
] as const)('one refused field changes no other field (%s)', (_type, segment, source, lot, rule) => {
  const statuses = async (values: Record<string, unknown>): Promise<Record<string, string>> => {
    const id = randomUUID();
    await db.insert(schema.ipos).values({
      id, companyName: `Cabikon ${id} Limited`, slug: `cabikon-${id}`, segment, offeringType: 'IPO', status: 'OPEN',
    });
    await recordWebAnswers(db, { ipoId: id, source, values });
    const saved = (await db.execute(sql`SELECT fields FROM ipo_source_rows WHERE ipo_id = ${id}`)).rows[0].fields;
    return Object.fromEntries(Object.entries(saved).map(([k, v]: [string, any]) => [k, v.status]));
  };

  it.each([['with', true], ['without', false]] as const)('over every field and bad value, %s a listing date', async (_label, listed) => {
    flags.ENABLE_SOURCE_ROWS = true;
    await db.execute(sql`DELETE FROM regulatory_limits`);
    await db.execute(sql`INSERT INTO regulatory_limits (rule_key, segment, value, effective_from, verified, source)
      VALUES ('min_application', ${segment}, ${rule}::jsonb, '2000-01-01', true, 'ICDR')`);
    const good = goodAnswer(lot);
    // A new tracked or page field must be added to this table.
    for (const key of [...TRACKED_FIELDS.map((f) => f.key), ...NEW_FIELDS.map((f) => f.key)]) expect(Object.keys(good)).toContain(key);
    if (!listed) delete good.listing_date;
    const baseline = await statuses(good);
    expect(Object.entries(baseline).filter(([, s]) => s !== 'STATED')).toEqual([]);

    const bad: Array<[string[], Record<string, unknown>]> = [
      [BAND, { price_range_min: 142, price_range_max: 90 }],
      [BAND, { price_range_min: 'x' }],
      ...Object.entries(BAD).filter(([key]) => listed || key !== 'listing_date')
        .flatMap(([key, list]) => list.map((v): [string[], Record<string, unknown>] => [[key], { [key]: v }])),
      // A too-late refund date is refused only when a listing date is there to judge it against.
      ...(listed ? [[['refund_date'], { refund_date: '2027-01-20' }] as [string[], Record<string, unknown>]] : []),
      [['refund_date', 'credit_date'], { refund_date: '2027-02-31', credit_date: '2027-02-31' }],
      [['open_date', 'lot_size', 'face_value'], { open_date: '2027-02-31', lot_size: 12.5, face_value: -1 }],
    ];
    const changed: string[] = [];
    for (const [refused, values] of bad) {
      for (const answer of orders({ ...good, ...values })) {
        const got = await statuses(answer);
        const where = `${JSON.stringify(values)} [${Object.keys(answer).slice(0, 3).join(',')}]`;
        if (refused.every((k) => got[k] === 'STATED')) changed.push(`${where}: not refused`);
        for (const key of Object.keys(good)) {
          if (!refused.includes(key) && got[key] !== baseline[key]) changed.push(`${where}: ${key} became ${got[key]}`);
        }
      }
    }
    expect(changed).toEqual([]);
    await db.execute(sql`DELETE FROM regulatory_limits`);
  }, 600000);

  // Both dates pass alone and nothing else refutes the refund date, so the pair check refuses the credit date
  // it names, whatever the key order.
  it('a too-late refund date with no listing date to judge it refuses the credit date in every order', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    const { listing_date: _none, ...good } = goodAnswer(lot);
    for (const answer of orders({ ...good, refund_date: '2027-01-20' })) {
      const got = await statuses(answer);
      expect(Object.entries(got).filter(([, s]) => s !== 'STATED')).toEqual([['credit_date', 'FAILED']]);
    }
  }, 120000);

  // The share count check needs the lot: with the lot refused nothing can show 500 is wrong, so the checks that
  // compare with the share count refuse their own field. Two values that each pass alone, in every order.
  it('a wrong share count that cannot be judged refuses what is checked against it in every order', async () => {
    flags.ENABLE_SOURCE_ROWS = true;
    for (const answer of orders({ ...goodAnswer(lot), lot_size: 12.5, issue_size_shares: 500 })) {
      const got = await statuses(answer);
      expect(Object.keys(got).filter((k) => got[k] !== 'STATED').sort()).toEqual(['lot_size', 'market_maker_shares', 'reservation']);
    }
  }, 120000);
});
