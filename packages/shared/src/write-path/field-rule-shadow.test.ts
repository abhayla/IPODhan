import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger';
import { gateNewFieldWrite } from './new-field-write';
import { dbLimitsLoader, flushFieldRuleShadow, resetFieldRuleShadow } from './field-rule-shadow';
import type { RegulatoryLimitRow } from './regulatory-limits';
import { winnerCompareFromRow } from './shadow-winner-compare';
import { gateWrite, resetShadowCounters, shadowGate, type CandidateWrite } from './write-gate';

// The limits are the rows the write_path_tables migration seeds, as in field-rules.test.ts.
const SEED = readFileSync(resolve(__dirname, '../../../../web/drizzle/migrations/20261217185500_write_path_tables.sql'), 'utf8');
const SEED_ROW = /\('([a-z_0-9]+)','(ALL|MAINBOARD|SME)','(\{[^']*\})',(NULL|'[\d-]+'),(NULL|'[\d-]+'),(true|false),'((?:[^']|'')*)'/g;
const date = (s: string) => (s === 'NULL' ? null : s.slice(1, -1));
const LIMITS: RegulatoryLimitRow[] = [...SEED.matchAll(SEED_ROW)].map((m) => ({
  ruleKey: m[1], segment: m[2] as RegulatoryLimitRow['segment'], value: JSON.parse(m[3]),
  effectiveFrom: date(m[4]), effectiveTo: date(m[5]), verified: m[6] === 'true', source: m[7],
}));

const LINE = '[field-check shadow] value fails its check (log only, nothing blocked)';
let info: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
const limits = async () => LIMITS;

const named = () => info.mock.calls.filter((c) => c[1] === LINE).map((c) => c[0] as { ipoId: string | null; field: string; code: string; source: string });
const codes = () => named().map((n) => `${n.field}:${n.code}`).sort();

async function write(fields: Record<string, unknown>, stored: Record<string, unknown> | null = {}, extra: Partial<CandidateWrite> = {}, source = 'NSE') {
  const verdict = shadowGate({
    door: 'data-persister.upsertIPO', source, ipoId: 'ipo-1', fields,
    winnerCompare: { stored, limits, ...(stored ? {} : { skipReason: 'NEW_IPO' as const }) },
    ...extra,
  });
  await flushFieldRuleShadow();
  return verdict;
}

const IPO = { offeringType: 'IPO', segment: 'MAINBOARD' };
const SME = { offeringType: 'IPO', segment: 'SME' };

beforeEach(() => {
  resetShadowCounters();
  resetFieldRuleShadow();
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined as never);
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('one failing value per rule is named with IPO, field and source', () => {
  it.each([
    ['SME band wider than 120% of the floor', { priceRangeMin: 100, priceRangeMax: 135 }, SME, ['price_max:BAND_CAP_OVER_120PCT']],
    ['mainboard band wider than 120%', { priceRangeMin: 100, priceRangeMax: 135 }, IPO, ['price_max:BAND_CAP_OVER_120PCT']],
    ['band cap under 105%', { priceRangeMin: 100, priceRangeMax: 102 }, IPO, ['price_max:BAND_CAP_UNDER_105PCT']],
    ['band upside down', { priceRangeMin: 120, priceRangeMax: 100 }, IPO, ['price_max:BAND_MAX_BELOW_MIN']],
    ['price below face value', { priceRangeMin: 8, priceRangeMax: 9, faceValue: 10 }, IPO, ['face_value:FACE_VALUE_ABOVE_PRICE']],
    ['one end of a band', { priceRangeMin: 100 }, IPO, ['price_max:PRICE_BAND_HALF']],
    ['price of zero', { priceRangeMin: 0, priceRangeMax: 0 }, IPO, ['price_max:PRICE_NOT_POSITIVE', 'price_min:PRICE_NOT_POSITIVE']],
    ['close before open', { openDate: '2026-12-10', closeDate: '2026-12-08' }, IPO, ['close_date:CLOSE_BEFORE_OPEN']],
    ['window under 3 working days', { openDate: '2026-12-10', closeDate: '2026-12-11' }, IPO, ['close_date:OPEN_PERIOD_TOO_SHORT']],
    ['allotment before close', { closeDate: '2026-12-10', allotmentDate: '2026-12-09' }, IPO, ['allotment_date:ALLOTMENT_BEFORE_CLOSE']],
    ['listing before close', { closeDate: '2026-12-10', listingDate: '2026-12-10' }, IPO, ['listing_date:LISTING_BEFORE_CLOSE']],
    ['unclear date', { openDate: '12/11/26' }, IPO, ['open_date:DATE_FORMAT_AMBIGUOUS']],
    ['lot not whole', { lotSize: 1.5 }, IPO, ['lot_size:LOT_NOT_WHOLE_NUMBER']],
    ['mainboard lot x price above Rs 15,000', { lotSize: 200, priceRangeMin: 95, priceRangeMax: 100 }, IPO, ['lot_size:LOT_X_PRICE_OUT_OF_RANGE']],
    ['SME application not above Rs 2 lakh', { lotSize: 1000, priceRangeMin: 100, priceRangeMax: 100, openDate: '2026-12-10' }, SME, ['lot_size:SME_APPLICATION_TOO_SMALL']],
    ['OPEN outside its window', { status: 'OPEN' }, { ...IPO, openDate: '2020-01-06', closeDate: '2020-01-08' }, ['status:STATUS_CONTRADICTS_DATES']],
  ])('%s', async (_name, fields, stored, expected) => {
    await write(fields, stored);
    expect(codes()).toEqual(expected);
    expect(named()[0]).toMatchObject({ ipoId: 'ipo-1', source: 'NSE' });
  });

  it.each(['NSE', 'BSE', 'CHITTORGARH', 'DRHP'])('names it for %s', async (source) => {
    await write({ priceRangeMin: 100, priceRangeMax: 135 }, SME, {}, source);
    expect(named()).toMatchObject([{ source, field: 'price_max' }]);
  });

  it('a refund date before close is named by the existing new-field rule', () => {
    const result = gateNewFieldWrite({ door: 'consolidation', source: 'BSE', ipoId: 'ipo-1', values: { initiationOfRefundsDate: '2026-12-09' }, context: { closeDate: '2026-12-10' } });
    expect(result.findings.map((f) => f.code)).toContain('DATE_ORDER');
    expect(result.refused).toEqual([]);
    expect(warn.mock.calls.some((c) => (c[0] as { ipoId?: string; field?: string }).ipoId === 'ipo-1' && (c[0] as { field?: string }).field === 'refund_date')).toBe(true);
  });
});

describe('the stored row plus the write is judged, and only a written value is named', () => {
  it('checks a write with one date against the stored one', async () => {
    await write({ closeDate: '2026-12-08' }, { ...IPO, openDate: '2026-12-10' });
    expect(codes()).toEqual(['close_date:CLOSE_BEFORE_OPEN']);
  });
  it('does not name a stored fault the write does not touch', async () => {
    await write({ lotSize: 140 }, { ...IPO, priceRangeMin: '100', priceRangeMax: '105', openDate: '2026-12-10', closeDate: '2026-12-08' });
    expect(codes()).toEqual([]);
  });
  it('reads the stored board and stored strings', async () => {
    await write({ priceRangeMax: 135 }, { ...SME, priceRangeMin: '100.00' });
    expect(codes()).toEqual(['price_max:BAND_CAP_OVER_120PCT']);
  });
  it('judges a new IPO on the write alone', async () => {
    await write({ ...SME, priceRangeMin: 100, priceRangeMax: 135 }, null);
    expect(codes()).toEqual(['price_max:BAND_CAP_OVER_120PCT']);
  });
  it('judges nothing when the stored row was not read (a later door holds it)', async () => {
    await write({ priceRangeMin: 100 }, null, { winnerCompare: { stored: null, limits, skipReason: 'TXN_BOUND' } });
    expect(codes()).toEqual([]);
  });
  it('skips columns the write does not claim', async () => {
    await write({ priceRangeMin: 100, priceRangeMax: 135, lotSize: 100 }, SME, { onlyFields: ['lotSize'] });
    expect(codes()).not.toContain('price_max:BAND_CAP_OVER_120PCT');
  });
  it('names a fault once per process, not on every write', async () => {
    await write({ priceRangeMin: 100, priceRangeMax: 135 }, SME);
    await write({ priceRangeMin: 100, priceRangeMax: 135 }, SME, { door: 'ipo-repository.update:merge' });
    expect(named()).toHaveLength(1);
  });
});

describe('right values are never named', () => {
  it.each([
    ['fixed-price SME, min = max', { priceRangeMin: 120, priceRangeMax: 120, lotSize: 1200, openDate: '2026-12-10', closeDate: '2026-12-14' }, SME],
    ['SME 2 lots above Rs 2 lakh', { priceRangeMin: 95, priceRangeMax: 101, lotSize: 1200 }, SME],
    ['3 working day window', { openDate: '2026-12-09', closeDate: '2026-12-11' }, IPO],
    ['usual mainboard record', { openDate: '2026-12-09', closeDate: '2026-12-11', allotmentDate: '2026-12-14', listingDate: '2026-12-16', priceRangeMin: 271, priceRangeMax: 285, faceValue: 2, lotSize: 52, status: 'UPCOMING' }, IPO],
    ['listing moved by a holiday', { closeDate: '2026-12-22', listingDate: '2026-12-29' }, IPO],
    ['dates as Date objects', { openDate: new Date('2026-12-09T00:00:00Z'), closeDate: new Date('2026-12-11T00:00:00Z') }, IPO],
  ])('%s', async (_name, fields, stored) => {
    await write(fields, stored);
    expect(codes()).toEqual([]);
  });

  it.each(['OFS', 'RIGHTS', 'NCD', 'BUYBACK', 'REITS'])('%s with a one-day window, lot 1 and one floor price', async (offeringType) => {
    await write({ openDate: '2026-12-09', closeDate: '2026-12-09', lotSize: 1, priceRangeMin: 100, faceValue: 1000 }, { offeringType, segment: 'MAINBOARD' });
    await write({ offeringType, openDate: '2026-12-09', closeDate: '2026-12-10', lotSize: 1, priceRangeMin: 100 }, null);
    expect(codes()).toEqual([]);
  });

  it('judges an FPO', async () => {
    await write({ priceRangeMin: 120, priceRangeMax: 100 }, { offeringType: 'FPO', segment: 'MAINBOARD' });
    expect(codes()).toEqual(['price_max:BAND_MAX_BELOW_MIN']);
  });
});

describe('log only', () => {
  it('changes no verdict and refuses nothing, even with the door enforced', async () => {
    const fields = { priceRangeMin: 100, priceRangeMax: 135 };
    const result = gateWrite({ door: 'data-persister.upsertIPO', source: 'ADMIN', fields, winnerCompare: { stored: SME, limits } }, { WRITE_GATE_ENFORCE_MAIN_MERGE: 'enforce', WRITE_GATE_ENFORCE_NEW_FIELDS: 'enforce' });
    await flushFieldRuleShadow();
    expect(result.issues.map((i) => i.code)).not.toContain('BAND_CAP_OVER_120PCT');
    expect(fields).toEqual({ priceRangeMin: 100, priceRangeMax: 135 });
  });
});

describe('the new-IPO create door', () => {
  it('judges the candidate the orchestrator builds, with the limits read from its database', async () => {
    const db = { execute: async () => ({ rows: LIMITS }) };
    shadowGate({
      door: 'ipo-repository.create', source: 'NSE',
      fields: { companyName: 'Acme SME Limited', ...SME, priceRangeMin: 100, priceRangeMax: 135 },
      winnerCompare: winnerCompareFromRow(null, 'NEW_IPO', db as never), skipWinnerCompare: true,
    });
    await flushFieldRuleShadow();
    expect(named()).toMatchObject([{ field: 'price_max', code: 'BAND_CAP_OVER_120PCT', ipoId: null, company: 'Acme SME Limited', limitsRead: true }]);
  });
});

describe('what a line says', () => {
  it('uses the stored row id when the door passes none', async () => {
    await write({ priceRangeMin: 120, priceRangeMax: 100 }, { ...IPO, id: 'ipo-7' }, { ipoId: undefined });
    await write({ priceRangeMin: 120, priceRangeMax: 100 }, { ...IPO, id: 'ipo-8' }, { ipoId: null });
    expect(named().map((n) => n.ipoId)).toEqual(['ipo-7', 'ipo-8']);
  });

  it('does not name this source for a stored value the write only restates', async () => {
    await write({ priceRangeMax: 135 }, { ...SME, priceRangeMin: '100.00', priceRangeMax: '135.00' });
    expect(named()).toMatchObject([{ code: 'BAND_CAP_OVER_120PCT', source: null, storedValueUnchanged: true }]);
  });

  it('names the source when either side of a rule is new', async () => {
    await write({ priceRangeMin: 100, priceRangeMax: 135 }, { ...SME, priceRangeMin: 100, priceRangeMax: 120 });
    expect(named()).toMatchObject([{ source: 'NSE' }]);
  });

  it('says once that the line limit is reached', async () => {
    for (let i = 0; i < 1002; i += 1) await write({ priceRangeMin: 120, priceRangeMax: 100 }, IPO, { ipoId: `ipo-${i}` });
    expect(named()).toHaveLength(1000);
    expect(warn.mock.calls.filter((c) => String(c[1]).includes('line limit reached'))).toHaveLength(1);
  });
});

describe('a rule that throws', () => {
  it('leaves the gate verdict in place', async () => {
    const broken = async () => LIMITS.map((l) => ({ ...l, value: null as never }));
    const through = { winnerCompare: { stored: SME, limits: broken } };
    await write({ priceRangeMin: 100, priceRangeMax: 135 }, SME, through);
    const verdict = await write({ priceRangeMin: 100, priceRangeMax: 135 }, SME, through);
    expect(verdict).not.toBeNull();
    expect(warn.mock.calls.some((c) => String(c[1]).includes('check failed to run'))).toBe(true);
  });
});

describe('limits read', () => {
  const failed = () => warn.mock.calls.filter((c) => String(c[1]).includes('limits not read'));

  it.each([
    ['fails', async () => { throw new Error('db down'); }],
    ['returns no rows', async () => []],
  ])('when it %s, says so and still runs the rules that need no limit', async (_name, broken) => {
    await write({ priceRangeMin: 120, priceRangeMax: 100 }, SME, { winnerCompare: { stored: SME, limits: broken as never } });
    expect(failed()).toHaveLength(1);
    expect(named()).toMatchObject([{ code: 'BAND_MAX_BELOW_MIN', limitsRead: false }]);
  });

  it('a write with no reader of its own uses the rows read earlier', async () => {
    await write({ lotSize: 52 }, IPO);
    await write({ priceRangeMin: 100, priceRangeMax: 135 }, SME, { winnerCompare: { stored: SME } });
    expect(codes()).toEqual(['price_max:BAND_CAP_OVER_120PCT']);
    expect(failed()).toHaveLength(0);
  });
});

describe('the limits reader', () => {
  it('reads the table once per handle and accepts either result shape', async () => {
    const asRows = dbLimitsLoader({ execute: async () => ({ rows: LIMITS }) });
    const asArray = dbLimitsLoader({ execute: async () => LIMITS });
    expect(await asRows()).toEqual(LIMITS);
    expect(await asArray()).toEqual(LIMITS);
  });
});

describe('old constants agree with the table', () => {
  it('lot windows of ipo-field-checks match the seeded limits', async () => {
    const { SEBI_RETAIL_WINDOW } = await import('../utils/ipo-field-checks');
    const row = (segment: string) => LIMITS.filter((l) => l.ruleKey === 'min_application' && l.segment === segment).sort((a, b) => (b.effectiveFrom ?? '').localeCompare(a.effectiveFrom ?? ''))[0].value;
    expect(SEBI_RETAIL_WINDOW.MAINBOARD).toEqual({ min: row('MAINBOARD').min_value_inr, max: row('MAINBOARD').max_value_inr });
    expect(SEBI_RETAIL_WINDOW.SME.min * (row('SME').min_lots as number)).toBe(row('SME').value_above_inr);
  });
});
