import { describe, expect, it } from 'vitest';
import {
  RANKABLE_FIELDS, SEED_RANK_RULES as S, isRankableField, adminBeats, chooseRuleSet, compareSources, fieldGroupOf, rankOf, rankTiers,
  seedRankRulesLoader, validateRankRules, type RuleSetKey,
} from './index';

describe('seed (D26, D28, D29)', () => {
  it('is structurally valid', () => expect(validateRankRules(S)).toEqual([]));
  it('loads through the loader interface', async () => expect(await seedRankRulesLoader.load()).toBe(S));
  it('has the four rule sets plus the SME unknown-venue set', () => expect(Object.keys(S.ruleSets).sort()).toEqual(['BSE_MAINBOARD', 'BSE_SME', 'NSE_MAINBOARD', 'NSE_SME', 'SME_ANY_VENUE']));
});

describe('field groups (D16)', () => {
  it.each([
    ['open_date', 'date'], ['listing_date', 'date'], ['price_min', 'price'], ['price_max', 'price'], ['lot_size', 'price'],
    ['issue_size', 'size'], ['ofs_issue', 'size'], ['credit_date', 'date'], ['min_investment', 'price'], ['cut_off_price', 'price'], ['anchor_amount', 'anchor'], ['face_value', 'other'], ['lead_managers', 'other'],
  ])('%s is %s', (f, g) => expect(fieldGroupOf(f)).toBe(g));
});

describe.each<[RuleSetKey, string, string[]]>([
  ['NSE_MAINBOARD', 'open_date', ['NSE', 'BSE', 'ADVERT', 'RHP', 'CHITTORGARH']],
  ['BSE_MAINBOARD', 'close_date', ['BSE', 'NSE', 'ADVERT', 'RHP', 'CHITTORGARH']],
  ['NSE_SME', 'listing_date', ['NSE', 'RHP', 'CHITTORGARH']],
  ['BSE_SME', 'refund_date', ['BSE', 'RHP', 'CHITTORGARH']],
  ['NSE_MAINBOARD', 'lot_size', ['NSE', 'BSE', 'CORRIGENDUM', 'RHP', 'CHITTORGARH']],
  ['BSE_MAINBOARD', 'price_min', ['BSE', 'NSE', 'ADVERT', 'RHP', 'CHITTORGARH']],
  ['NSE_SME', 'price_max', ['NSE', 'ADVERT', 'RHP', 'CHITTORGARH']],
  ['BSE_SME', 'min_investment', ['BSE', 'CORRIGENDUM', 'RHP', 'CHITTORGARH']],
  ['NSE_MAINBOARD', 'face_value', ['NSE', 'BSE', 'ADVERT', 'RHP', 'DRHP', 'CHITTORGARH']],
  ['BSE_MAINBOARD', 'registrar', ['BSE', 'NSE', 'CORRIGENDUM', 'RHP', 'DRHP', 'CHITTORGARH']],
  ['NSE_SME', 'lead_managers', ['NSE', 'ADVERT', 'RHP', 'DRHP', 'CHITTORGARH']],
  ['BSE_SME', 'status', ['BSE', 'ADVERT', 'RHP', 'DRHP', 'CHITTORGARH']],
  ['SME_ANY_VENUE', 'open_date', ['RHP', 'CHITTORGARH']],
  ['SME_ANY_VENUE', 'lot_size', ['ADVERT', 'RHP', 'CHITTORGARH']],
  ['SME_ANY_VENUE', 'face_value', ['ADVERT', 'RHP', 'DRHP', 'CHITTORGARH']],
  ['NSE_MAINBOARD', 'anchor_amount', ['NSE', 'BSE', 'ANCHOR_REPORT', 'ADVERT', 'RHP', 'DRHP', 'CHITTORGARH']],
])('%s %s', (key, field, order) => {
  it('ranks best to worst as decided', () => {
    const ranks = order.map((s) => rankOf(S, key, field, s as never));
    expect(ranks).not.toContain(null);
    for (let i = 1; i < ranks.length; i++) expect(ranks[i]!).toBeGreaterThanOrEqual(ranks[i - 1]!);
    expect(ranks[0]).toBe(0);
  });
});

describe('rank details', () => {
  it('puts advert and corrigendum at equal rank on the mainboard (tie goes to D19 date)', () => {
    expect(compareSources(S, 'NSE_MAINBOARD', 'lot_size', 'ADVERT', 'CORRIGENDUM')).toBe(0);
  });
  it('NSE SME dates: RHP and corrigendum tie; advert is not ranked for dates', () => {
    expect(compareSources(S, 'NSE_SME', 'open_date', 'RHP', 'CORRIGENDUM')).toBe(0);
    expect(rankOf(S, 'NSE_SME', 'open_date', 'ADVERT')).toBeNull();
  });
  it('NSE SME has no BSE source and BSE SME has no NSE source (D22)', () => {
    expect(rankOf(S, 'NSE_SME', 'open_date', 'BSE')).toBeNull();
    expect(rankOf(S, 'BSE_SME', 'open_date', 'NSE')).toBeNull();
  });
  it('NSE beats BSE on NSE mainboard and loses on BSE mainboard', () => {
    expect(compareSources(S, 'NSE_MAINBOARD', 'close_date', 'NSE', 'BSE')).toBe(-1);
    expect(compareSources(S, 'BSE_MAINBOARD', 'close_date', 'NSE', 'BSE')).toBe(1);
  });
  it('a ranked source beats an unranked one, and DRHP is below RHP but above Chittorgarh', () => {
    expect(compareSources(S, 'NSE_SME', 'open_date', 'CHITTORGARH', 'BSE')).toBe(-1);
    expect(compareSources(S, 'NSE_MAINBOARD', 'face_value', 'RHP', 'DRHP')).toBe(-1);
    expect(compareSources(S, 'NSE_MAINBOARD', 'face_value', 'DRHP', 'CHITTORGARH')).toBe(-1);
  });
  it('DRHP is not ranked for price or dates (D26, D28)', () => {
    expect(rankOf(S, 'NSE_MAINBOARD', 'lot_size', 'DRHP')).toBeNull();
    expect(rankOf(S, 'NSE_MAINBOARD', 'open_date', 'DRHP')).toBeNull();
  });
});

describe('coordinator rulings 17 Dec', () => {
  it('addendum ranks with corrigendum in every group', () => {
    expect(compareSources(S, 'NSE_MAINBOARD', 'lot_size', 'ADDENDUM', 'CORRIGENDUM')).toBe(0);
    expect(compareSources(S, 'BSE_SME', 'open_date', 'ADDENDUM', 'RHP')).toBe(0);
    expect(compareSources(S, 'NSE_MAINBOARD', 'face_value', 'ADDENDUM', 'RHP')).toBe(-1);
  });
  it('LEGACY is the lowest tier, beaten by any real source, ranked when alone', () => {
    expect(compareSources(S, 'NSE_SME', 'face_value', 'CHITTORGARH', 'LEGACY')).toBe(-1);
    expect(rankOf(S, 'NSE_SME', 'face_value', 'LEGACY')).toBe(rankTiers(S, 'NSE_SME', 'face_value').length - 1);
  });
  it('ANCHOR_REPORT ranks only for anchor fields', () => {
    expect(rankOf(S, 'NSE_MAINBOARD', 'anchor_amount', 'ANCHOR_REPORT')).toBe(2);
    expect(rankOf(S, 'NSE_MAINBOARD', 'lot_size', 'ANCHOR_REPORT')).toBeNull();
  });
  it('SME_ANY_VENUE has no exchange source', () => {
    expect(rankOf(S, 'SME_ANY_VENUE', 'open_date', 'NSE')).toBeNull();
    expect(rankOf(S, 'SME_ANY_VENUE', 'open_date', 'BSE')).toBeNull();
  });
});

describe('closed field vocabulary (re-check B1)', () => {
  it('database column names group like the draft names', () => {
    for (const f of ['price_range_min', 'price_range_max']) expect(fieldGroupOf(f)).toBe('price');
    for (const f of ['initiation_of_refunds_date', 'credit_of_shares_date']) expect(fieldGroupOf(f)).toBe('date');
  });
  it('unknown names are not ranked and not silently "other"', () => {
    expect(fieldGroupOf('price_rang_min')).toBeNull();
    expect(isRankableField('whatever')).toBe(false);
    expect(rankTiers(S, 'NSE_MAINBOARD', 'price_rang_min')).toEqual([]);
    expect(rankOf(S, 'NSE_MAINBOARD', 'price_rang_min', 'DRHP')).toBeNull();
    expect(compareSources(S, 'NSE_MAINBOARD', 'price_rang_min', 'DRHP', 'CHITTORGARH')).toBeNull();
  });
  it('the D29 other fields are listed explicitly', () => {
    for (const f of ['issue_type', 'face_value', 'lead_managers', 'registrar', 'listing_price', 'status']) {
      expect(fieldGroupOf(f)).toBe('other');
    }
  });
  it('an unknown field never lets an exchange replace admin', () => {
    expect(adminBeats(S, 'NSE_MAINBOARD', 'initiation_of_refunds_dat', 'NSE', true)).toBe(true);
  });
  it('every vocabulary entry is in exactly one group', () => {
    const all = Object.values(RANKABLE_FIELDS).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('review blockers B1 to B3', () => {
  it('B1: the real column names land in their groups, never silently in other', () => {
    for (const f of ['price_min', 'price_max', 'lot_multiple', 'min_investment', 'cut_off_price']) expect(fieldGroupOf(f)).toBe('price');
    for (const f of ['fresh_issue', 'ofs_issue']) expect(fieldGroupOf(f)).toBe('size');
    expect(fieldGroupOf('credit_date')).toBe('date');
    expect(rankOf(S, 'NSE_MAINBOARD', 'price_min', 'DRHP')).toBeNull();
    expect(compareSources(S, 'NSE_MAINBOARD', 'price_min', 'DRHP', 'CHITTORGARH')).toBe(1);
    expect(rankOf(S, 'NSE_MAINBOARD', 'ofs_issue', 'PROSPECTUS', { bookBuilt: true })).toBe(0);
  });
  it('B3: two sources that are both unranked cannot be tie-broken', () => {
    expect(compareSources(S, 'NSE_SME', 'open_date', 'BSE', 'ANCHOR_REPORT')).toBeNull();
    expect(compareSources(S, 'NSE_MAINBOARD', 'lot_size', 'DRHP', 'ANCHOR_REPORT')).toBeNull();
  });
});

describe('D30 prospectus exception', () => {
  it('book-built size group puts the prospectus first', () => {
    expect(rankTiers(S, 'NSE_MAINBOARD', 'issue_size', { bookBuilt: true })[0]).toEqual(['PROSPECTUS']);
    expect(rankOf(S, 'NSE_MAINBOARD', 'ofs_issue', 'PROSPECTUS', { bookBuilt: true })).toBe(0);
    expect(rankOf(S, 'NSE_MAINBOARD', 'ofs_issue', 'NSE', { bookBuilt: true })).toBe(1);
  });
  it('does not apply to fixed price, other groups, or when not stated', () => {
    expect(rankOf(S, 'NSE_MAINBOARD', 'issue_size', 'PROSPECTUS')).toBeNull();
    expect(rankOf(S, 'NSE_MAINBOARD', 'lot_size', 'PROSPECTUS', { bookBuilt: true })).toBeNull();
    expect(rankOf(S, 'NSE_MAINBOARD', 'face_value', 'PROSPECTUS', { bookBuilt: true })).toBeNull();
  });
});

describe('choose the rule set (D21, D27)', () => {
  it('mainboard follows the RHP designated exchange over the listing venue', () => {
    expect(chooseRuleSet({ board: 'MAINBOARD', designatedExchange: 'BSE', venue: 'NSE' })).toEqual({ ok: true, key: 'BSE_MAINBOARD' });
  });
  it('mainboard falls back to the venue, then is unknown', () => {
    expect(chooseRuleSet({ board: 'MAINBOARD', venue: 'NSE' })).toEqual({ ok: true, key: 'NSE_MAINBOARD' });
    expect(chooseRuleSet({ board: 'MAINBOARD' })).toEqual({ ok: false, reason: 'MAINBOARD_EXCHANGE_UNKNOWN' });
  });
  it('SME follows the venue; the designated exchange is ignored', () => {
    expect(chooseRuleSet({ board: 'SME', venue: 'BSE', designatedExchange: 'NSE' })).toEqual({ ok: true, key: 'BSE_SME' });
    expect(chooseRuleSet({ board: 'SME' })).toEqual({ ok: true, key: 'SME_ANY_VENUE' });
  });
  it('unknown board is unknown', () => {
    expect(chooseRuleSet({ board: null, venue: 'NSE' })).toEqual({ ok: false, reason: 'BOARD_UNKNOWN' });
  });
});

describe('admin rule (D13)', () => {
  it('admin beats every source on ordinary fields', () => {
    expect(adminBeats(S, 'NSE_MAINBOARD', 'lot_size', 'NSE', true)).toBe(true);
    expect(adminBeats(S, 'BSE_MAINBOARD', 'face_value', 'BSE', true)).toBe(true);
  });
  it('a newer NSE or BSE date, listing price or status replaces the admin value', () => {
    expect(adminBeats(S, 'NSE_MAINBOARD', 'open_date', 'NSE', true)).toBe(false);
    expect(adminBeats(S, 'BSE_MAINBOARD', 'listing_price', 'BSE', true)).toBe(false);
    expect(adminBeats(S, 'NSE_SME', 'status', 'NSE', true)).toBe(false);
  });
  it('an older exchange value, or a non-exchange source, does not replace admin', () => {
    expect(adminBeats(S, 'NSE_MAINBOARD', 'open_date', 'NSE', false)).toBe(true);
    expect(adminBeats(S, 'NSE_MAINBOARD', 'open_date', 'RHP', true)).toBe(true);
  });
  it('a BSE value never replaces admin on NSE SME, nor an exchange value on SME_ANY_VENUE (D22)', () => {
    expect(adminBeats(S, 'NSE_SME', 'open_date', 'BSE', true)).toBe(true);
    expect(adminBeats(S, 'BSE_SME', 'open_date', 'NSE', true)).toBe(true);
    expect(adminBeats(S, 'SME_ANY_VENUE', 'open_date', 'NSE', true)).toBe(true);
  });
});

describe('validateRankRules', () => {
  it('catches a duplicate source, BSE in NSE SME, and a tier holding ADMIN', () => {
    const bad = structuredClone(S) as typeof S;
    (bad.ruleSets.NSE_SME.groups as { date: unknown }).date = [['NSE'], ['BSE'], ['NSE'], ['ADMIN'], ['ANCHOR_REPORT']];
    const p = validateRankRules(bad);
    expect(p.some((m) => m.includes('appears twice'))).toBe(true);
    expect(p.some((m) => m.includes('BSE is not a source'))).toBe(true);
    expect(p.some((m) => m.includes('ADMIN'))).toBe(true);
    expect(p.some((m) => m.includes('LEGACY must be the lowest'))).toBe(true);
    expect(p.some((m) => m.includes('ANCHOR_REPORT ranks only'))).toBe(true);
  });
});
