import { describe, expect, it } from 'vitest';
import { SEED_RANK_RULES } from '../rank-rules';
import type { FieldCell } from '../field-cell';
import type { SourceType } from '../source-row';
import { resolveWinners, resolveWinnersWithLoader, toRankRuleSetKey, type FieldWinner, type ResolveInput, type WinnerSourceRow } from './resolve-winners';

const stated = (value: unknown): FieldCell => ({ status: 'STATED', value, quote: 'q', page: 1 });
const row = (id: string, sourceType: SourceType, fields: Record<string, FieldCell>, extra: Partial<WinnerSourceRow> = {}): WinnerSourceRow => ({ id, sourceType, fields, ...extra });
const run = (rows: WinnerSourceRow[], over: Partial<ResolveInput> = {}) =>
  resolveWinners({ snapshot: SEED_RANK_RULES, ruleSet: 'NSE_MAINBOARD', rows, rules: { segment: 'MAINBOARD', limits: [], today: '2026-12-17' }, ...over });
const win = (r: ReturnType<typeof run>, field: string): FieldWinner => r.winners.find((w) => w.field === field) as FieldWinner;
const src = (w: FieldWinner) => (w.outcome === 'WON' ? `${w.sourceRowId}:${w.reasonCode}` : w.outcome);

describe('rank (D26-D29)', () => {
  it('the exchange beats Chittorgarh, whatever the row order', () => {
    const r = run([row('cg', 'CHITTORGARH', { open_date: stated('2026-12-20') }), row('nse', 'NSE', { open_date: stated('2026-12-19') })]);
    expect(src(win(r, 'open_date'))).toBe('nse:RANK');
  });
  it('database column names are results under the draft name', () => {
    const r = run([row('nse', 'NSE', { price_range_min: stated(100), price_range_max: stated(105) })]);
    expect(win(r, 'price_min')).toMatchObject({ value: 100, sourceRowId: 'nse' });
  });
  it('a source outside the rule set cannot win (BSE on NSE SME, D22)', () => {
    const r = run([row('bse', 'BSE', { open_date: stated('2026-12-19') })], { ruleSet: 'NSE_SME' });
    expect(win(r, 'open_date').outcome).toBe('NO_CLAIM');
  });
  it('maps identity SME_STRICT to SME_ANY_VENUE', () => {
    expect(toRankRuleSetKey('SME_STRICT')).toBe('SME_ANY_VENUE');
    expect(toRankRuleSetKey('NSE_SME')).toBe('NSE_SME');
    expect(run([row('rhp', 'RHP', { open_date: stated('2026-12-19') })], { ruleSet: 'SME_STRICT' }).ruleSet).toBe('SME_ANY_VENUE');
  });
  it('listing_price belongs to listing_performance', () => {
    expect(win(run([row('nse', 'NSE', { listing_price: stated(47.5) })]), 'listing_price')).toMatchObject({ tableName: 'listing_performance', value: 47.5 });
  });
});

describe('unknown fields', () => {
  it('are refused with UNKNOWN_FIELD and never ranked', () => {
    const r = run([row('nse', 'NSE', { mystery: stated(1), open_date: stated('2026-12-19') })]);
    expect(r.issues).toContainEqual(expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'mystery', sourceRowId: 'nse' }));
    expect(r.winners.map((w) => w.field)).toEqual(['open_date']);
  });
});

describe('sanity fallback (D14)', () => {
  const bad = row('bse', 'BSE', { price_min: stated(100), price_max: stated(90) });
  const good = row('cg', 'CHITTORGARH', { price_min: stated(90), price_max: stated(100) });
  it('uses the next source that passes, as one group', () => {
    const r = run([bad, good], { ruleSet: 'BSE_MAINBOARD' });
    expect(src(win(r, 'price_min'))).toBe('cg:SANITY_FALLBACK');
    expect(src(win(r, 'price_max'))).toBe('cg:SANITY_FALLBACK');
    expect(r.issues).toContainEqual(expect.objectContaining({ code: 'SOURCE_FAILED_CHECKS', sourceRowId: 'bse' }));
  });
  it('is Awaited when no source passes', () => {
    expect(win(run([bad], { ruleSet: 'BSE_MAINBOARD' }), 'price_max')).toMatchObject({ outcome: 'AWAITED', cause: 'ALL_FAILED_CHECKS' });
  });
});

describe('silence never blanks (D15)', () => {
  it('not printed, not found and failed are no claim', () => {
    const r = run([row('nse', 'NSE', { open_date: { status: 'NOT_PRINTED' }, close_date: { status: 'FAILED', errorCode: 'TIMEOUT' }, listing_date: { status: 'NOT_FOUND' } })]);
    expect(r.winners).toEqual([]);
  });
  it('a lower source that states a value wins over a higher source that is silent', () => {
    const r = run([row('nse', 'NSE', { face_value: { status: 'NOT_PRINTED' } }), row('rhp', 'RHP', { face_value: stated(10) })]);
    expect(src(win(r, 'face_value'))).toBe('rhp:RANK');
  });
});

describe('linked groups (D16)', () => {
  it('a member the leader does not state comes from the next source', () => {
    const r = run([row('nse', 'NSE', { price_min: stated(100), price_max: stated(105) }), row('cg', 'CHITTORGARH', { lot_size: stated(140), price_min: stated(99), price_max: stated(104) })]);
    expect(src(win(r, 'price_min'))).toBe('nse:RANK');
    expect(src(win(r, 'lot_size'))).toBe('cg:RANK');
  });
  it('the lower source value is skipped when it breaks the group checks', () => {
    const r = run([row('nse', 'NSE', { price_min: stated(100), price_max: stated(105) }), row('cg', 'CHITTORGARH', { lot_size: stated(0) })]);
    expect(win(r, 'lot_size').outcome).toBe('AWAITED');
  });
});

describe('group checks on filled members (D16)', () => {
  it('a member from a lower source is refused when it breaks a cross-field check', () => {
    const r = run([row('nse', 'NSE', { listing_date: stated('2026-12-20') }), row('cg', 'CHITTORGARH', { close_date: stated('2026-12-22') })]);
    expect(win(r, 'listing_date').outcome).toBe('WON');
    expect(win(r, 'close_date').outcome).toBe('AWAITED');
  });
});

describe('value equality', () => {
  it('140 and "140" agree, so there is no tie', () => {
    const r = run([row('adv', 'ADVERT', { lot_size: stated(140) }), row('cor', 'CORRIGENDUM', { lot_size: stated('140') })]);
    expect(src(win(r, 'lot_size')).endsWith('RANK')).toBe(true);
  });
});

describe('half band (D17)', () => {
  it('a one-end band never wins or overwrites a full band', () => {
    const r = run([row('nse', 'NSE', { price_min: stated(100) }), row('cg', 'CHITTORGARH', { price_min: stated(90), price_max: stated(95) })]);
    expect(src(win(r, 'price_min'))).toBe('cg:RANK');
    expect(r.issues).toContainEqual(expect.objectContaining({ code: 'PRICE_BAND_HALF', sourceRowId: 'nse' }));
  });
});

describe('ties (D19)', () => {
  const a = (date: string | null) => row('adv', 'ADVERT', { open_date: stated('2026-12-10') }, { publishedDate: date });
  const c = (date: string | null) => row('cor', 'CORRIGENDUM', { open_date: stated('2026-12-12') }, { publishedDate: date });
  it('the later filing date wins', () => {
    expect(src(win(run([a('2026-12-01'), c('2026-12-05')]), 'open_date'))).toBe('cor:TIE_DATE');
    expect(src(win(run([c('2026-12-05'), a('2026-12-09')]), 'open_date'))).toBe('adv:TIE_DATE');
  });
  it('an unknown date with disagreeing values is Awaited', () => {
    expect(win(run([a(null), c('2026-12-05')]), 'open_date')).toMatchObject({ outcome: 'AWAITED', cause: 'TIE_DATE_UNKNOWN' });
  });
  it('equal dates with disagreeing values is Awaited', () => {
    expect(win(run([a('2026-12-05'), c('2026-12-05')]), 'open_date')).toMatchObject({ outcome: 'AWAITED', cause: 'TIE_SAME_DATE' });
  });
  it('agreeing values are not a tie', () => {
    const same = row('cor', 'CORRIGENDUM', { open_date: stated('2026-12-10') });
    expect(src(win(run([a(null), same]), 'open_date'))).toBe('adv:RANK');
  });
});

describe('book-built size (D30)', () => {
  const rows = [row('nse', 'NSE', { issue_size: stated(500) }), row('pro', 'PROSPECTUS', { issue_size: stated(480) })];
  it('the final prospectus wins when book built', () => expect(src(win(run(rows, { bookBuilt: true }), 'issue_size'))).toBe('pro:SIZE_EXCEPTION'));
  it('does not otherwise', () => expect(src(win(run(rows), 'issue_size'))).toBe('nse:RANK'));
});

describe('lists (D18)', () => {
  it('the top source whole list wins, no merging', () => {
    const r = run([row('rhp', 'RHP', { lead_managers: stated(['A', 'B']) }), row('cg', 'CHITTORGARH', { lead_managers: stated(['A', 'B', 'C']) })]);
    expect(win(r, 'lead_managers')).toMatchObject({ sourceRowId: 'rhp', value: ['A', 'B'] });
  });
});

describe('admin (D13)', () => {
  const admin = (fields: Record<string, FieldCell>) => row('adm', 'ADMIN', fields, { readAt: '2026-12-17T10:00:00+05:30' });
  it('wins over every source', () => {
    const r = run([row('nse', 'NSE', { face_value: stated(10) }, { readAt: '2026-12-18T10:00:00+05:30' }), admin({ face_value: stated(5) })]);
    expect(src(win(r, 'face_value'))).toBe('adm:ADMIN');
  });
  it('a newer exchange date replaces it and is flagged', () => {
    const r = run([row('nse', 'NSE', { open_date: stated('2026-12-19') }, { readAt: '2026-12-18T10:00:00+05:30' }), admin({ open_date: stated('2026-12-20') })]);
    expect(win(r, 'open_date')).toMatchObject({ sourceRowId: 'nse', flags: ['ADMIN_REPLACED_BY_EXCHANGE'] });
  });
  it('an older exchange value does not', () => {
    const r = run([row('nse', 'NSE', { open_date: stated('2026-12-19') }, { readAt: '2026-12-16T10:00:00+05:30' }), admin({ open_date: stated('2026-12-20') })]);
    expect(src(win(r, 'open_date'))).toBe('adm:ADMIN');
  });
  it('the newest admin row wins whatever the input order', () => {
    const old = row('old', 'ADMIN', { face_value: stated(5) }, { readAt: '2026-12-16T10:00:00+05:30' });
    const fresh = row('fresh', 'ADMIN', { face_value: stated(2) }, { readAt: '2026-12-17T10:00:00+05:30' });
    expect(src(win(run([fresh, old]), 'face_value'))).toBe('fresh:ADMIN');
    expect(src(win(run([old, fresh]), 'face_value'))).toBe('fresh:ADMIN');
  });
  it('compares read times as instants, not text (UTC against IST)', () => {
    // admin 10:00 IST = 04:30Z; exchange 08:00Z is later even though "08:00Z" < "10:00+05:30" as text
    const r = run([row('nse', 'NSE', { open_date: stated('2026-12-19') }, { readAt: '2026-12-17T08:00:00Z' }), admin({ open_date: stated('2026-12-20') })]);
    expect(win(r, 'open_date')).toMatchObject({ sourceRowId: 'nse', flags: ['ADMIN_REPLACED_BY_EXCHANGE'] });
  });
  it('BSE cannot replace an admin value on NSE SME (D22)', () => {
    const r = run([row('bse', 'BSE', { open_date: stated('2026-12-19') }, { readAt: '2026-12-18T10:00:00+05:30' }), admin({ open_date: stated('2026-12-20') })], { ruleSet: 'NSE_SME' });
    expect(src(win(r, 'open_date'))).toBe('adm:ADMIN');
  });
});

describe('price band is one pair (D17)', () => {
  const lotOnly = row('nse', 'NSE', { lot_size: stated(140) });
  it('min and max never come from different donor rows', () => {
    // The lot-only leader makes the RHP band 100-105 fail the application range as a pair (140 x 105 is too small), while its
    // min alone passed. Before the fix min came from RHP (100) and max from CG (148).
    const limits = [{ ruleKey: 'min_application', segment: 'MAINBOARD' as const, value: { min_value_inr: 14000, max_value_inr: 15000 }, effectiveFrom: null, effectiveTo: null, verified: true, source: 'test' }];
    const r = run([row('nse', 'NSE', { lot_size: stated(100) }), row('rhp', 'RHP', { price_min: stated(100), price_max: stated(105) }), row('cg', 'CHITTORGARH', { price_min: stated(140), price_max: stated(148) })],
      { rules: { segment: 'MAINBOARD', limits, today: '2026-12-17' } });
    expect(win(r, 'price_min')).toMatchObject({ value: 140, sourceRowId: 'cg' });
    expect(win(r, 'price_max')).toMatchObject({ value: 148, sourceRowId: 'cg' });
  });
  it('a donor band is taken whole when the leader states only the lot', () => {
    const r = run([lotOnly, row('cg', 'CHITTORGARH', { price_min: stated(99), price_max: stated(104) })]);
    expect([win(r, 'price_min'), win(r, 'price_max')].map((w) => (w.outcome === 'WON' ? w.sourceRowId : w.outcome))).toEqual(['cg', 'cg']);
  });
  it('a band blocked by an equal-date tie is labelled TIE_SAME_DATE, an unknown date TIE_DATE_UNKNOWN', () => {
    const rows = (d1: string | null, d2: string | null) => [
      row('adv', 'ADVERT', { lot_size: stated(100) }, { publishedDate: d1 }),
      row('cor', 'CORRIGENDUM', { lot_size: stated(120) }, { publishedDate: d2 }),
      row('cg', 'CHITTORGARH', { price_min: stated(99), price_max: stated(104) }),
    ];
    expect(win(run(rows('2026-12-05', '2026-12-05')), 'price_min')).toMatchObject({ outcome: 'AWAITED', cause: 'TIE_SAME_DATE' });
    expect(win(run(rows(null, '2026-12-05')), 'price_min')).toMatchObject({ outcome: 'AWAITED', cause: 'TIE_DATE_UNKNOWN' });
  });
  it('is awaited when no source has a passing pair', () => {
    const r = run([lotOnly, row('rhp', 'RHP', { price_min: stated(100), price_max: stated(90) })]);
    expect(win(r, 'price_min').outcome).toBe('AWAITED');
    expect(win(r, 'price_max').outcome).toBe('AWAITED');
  });
});

describe('rank-table loader failure (W3)', () => {
  const input = { ruleSet: 'NSE_MAINBOARD' as const, rows: [row('nse', 'NSE', { open_date: stated('2026-12-19') })], rules: { segment: 'MAINBOARD' as const, limits: [], today: '2026-12-17' } };
  it('fails closed with the cause and no winners', async () => {
    const r = await resolveWinnersWithLoader({ load: async () => { throw new Error('write_path_rank_rules is not usable: missing', { cause: { message: 'ECONNRESET' } }); } }, input);
    expect(r).toMatchObject({ ok: false, code: 'RANK_RULES_UNAVAILABLE' });
    expect(r.ok === false ? r.problem : '').toContain('ECONNRESET');
  });
  it('resolves with the loaded snapshot', async () => {
    const r = await resolveWinnersWithLoader({ load: async () => SEED_RANK_RULES }, input);
    expect(r.ok && r.result.winners.find((w) => w.field === 'open_date')?.outcome).toBe('WON');
  });
});
