// W5-08 (requirement 5.4): refuse one field of an answer and no other field may change its result. Checks on this
// save path: the shape check (answerCell), the Workflow 4 rules (validateFieldRules) and the contract and web
// checks of each cell (checkSourceCells, with each new field's own check).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { NEW_FIELDS } from '@ipodhan/shared/write-path';
import { FEATURE_FLAGS } from '../../src/config/feature-flags';
import { recordWebAnswers, TRACKED_FIELDS } from '../../src/services/source-answers';

const flags = FEATURE_FLAGS as unknown as { ENABLE_SOURCE_ROWS: boolean };
let db: any;
let schema: any;
beforeAll(async () => {
  db = (await import('@ipodhan/shared')).db;
  schema = await import('@ipodhan/shared/db/schema');
  flags.ENABLE_SOURCE_ROWS = true;
});
afterAll(async () => {
  flags.ENABLE_SOURCE_ROWS = false;
  await db.execute(sql`DELETE FROM regulatory_limits`);
  await db.execute(sql`truncate table ipos cascade`);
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
  listing_date: ['2027-02-31', '2026-12-01junk', '2026-12-01'], refund_date: ['soon', '2026-12-01'], credit_date: ['soon', '2026-12-01'],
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

  it('over every field of the answer and every bad value', async () => {
    await db.execute(sql`DELETE FROM regulatory_limits`);
    await db.execute(sql`INSERT INTO regulatory_limits (rule_key, segment, value, effective_from, verified, source)
      VALUES ('min_application', ${segment}, ${rule}::jsonb, '2000-01-01', true, 'ICDR')`);
    const good = goodAnswer(lot);
    // A new tracked or page field must be added to this table.
    for (const key of [...TRACKED_FIELDS.map((f) => f.key), ...NEW_FIELDS.map((f) => f.key)]) expect(Object.keys(good)).toContain(key);
    const baseline = await statuses(good);
    expect(Object.entries(baseline).filter(([, s]) => s !== 'STATED')).toEqual([]);

    const bad: Array<[string[], Record<string, unknown>]> = [
      [BAND, { price_range_min: 142, price_range_max: 90 }],
      [BAND, { price_range_min: 'x' }],
      ...Object.entries(BAD).flatMap(([key, list]) => list.map((v): [string[], Record<string, unknown>] => [[key], { [key]: v }])),
    ];
    const changed: string[] = [];
    for (const [refused, values] of bad) {
      const got = await statuses({ ...good, ...values });
      if (refused.every((k) => got[k] === 'STATED')) changed.push(`${JSON.stringify(values)}: not refused`);
      for (const key of Object.keys(good)) {
        if (!refused.includes(key) && got[key] !== baseline[key]) changed.push(`${JSON.stringify(values)}: ${key} became ${got[key]}`);
      }
    }
    expect(changed).toEqual([]);
  }, 120000);
});
