import type { SourceType } from '../source-row';
import type { FieldGroup, RankRulesSnapshot, RuleSetKey } from './rank-rule-types';
import { RULE_SET_KEYS } from './rank-rule-types';

// D16: which linked group a field belongs to. anchor_* fields rank the anchor report. Anything else is "other" (D29).
const GROUP_FIELDS: Record<Exclude<FieldGroup, 'other' | 'anchor'>, readonly string[]> = {
  date: ['open_date', 'close_date', 'allotment_date', 'refund_date', 'credit_date', 'listing_date'],
  price: ['price_min', 'price_max', 'lot_size', 'lot_multiple', 'min_investment', 'cut_off_price'],
  size: ['issue_size', 'fresh_issue', 'ofs_issue'],
};

export function fieldGroupOf(field: string): FieldGroup {
  if (field.startsWith('anchor_')) return 'anchor';
  for (const group of ['date', 'price', 'size'] as const) {
    if (GROUP_FIELDS[group].includes(field)) return group;
  }
  return 'other';
}

export type RuleSetChoice =
  | { ok: true; key: RuleSetKey }
  | { ok: false; reason: 'BOARD_UNKNOWN' | 'MAINBOARD_EXCHANGE_UNKNOWN' };

// D27: a mainboard IPO uses the designated stock exchange printed in its RHP; if that is not yet
// known, the listing venue (D21) stands in. D21: unknown board leaves the fields Awaited. An SME
// IPO uses its listing venue; with the venue unknown it uses SME_ANY_VENUE (the stricter set, no
// exchange source) and the caller recomputes once the venue is known (D21, coordinator ruling).
export function chooseRuleSet(input: {
  board: 'MAINBOARD' | 'SME' | null;
  designatedExchange?: 'NSE' | 'BSE' | null;
  venue?: 'NSE' | 'BSE' | null;
}): RuleSetChoice {
  if (!input.board) return { ok: false, reason: 'BOARD_UNKNOWN' };
  if (input.board === 'MAINBOARD') {
    const exchange = input.designatedExchange ?? input.venue;
    if (!exchange) return { ok: false, reason: 'MAINBOARD_EXCHANGE_UNKNOWN' };
    return { ok: true, key: exchange === 'NSE' ? 'NSE_MAINBOARD' : 'BSE_MAINBOARD' };
  }
  if (!input.venue) return { ok: true, key: 'SME_ANY_VENUE' };
  return { ok: true, key: input.venue === 'NSE' ? 'NSE_SME' : 'BSE_SME' };
}

// D30: for a book-built IPO the final prospectus is the legal final size, so it outranks everything
// in the size group. Other fields and fixed-price IPOs are unchanged.
export function rankTiers(
  snapshot: RankRulesSnapshot,
  key: RuleSetKey,
  field: string,
  opts: { bookBuilt?: boolean } = {},
): readonly (readonly SourceType[])[] {
  const group = fieldGroupOf(field);
  const tiers = snapshot.ruleSets[key].groups[group];
  if (group === 'size' && opts.bookBuilt) return [['PROSPECTUS'], ...tiers];
  return tiers;
}

// 0 is best. null means this source cannot set the field under this rule set (for example BSE
// under NSE SME, D22). ADMIN is handled by adminBeats, not by a tier (D13).
export function rankOf(
  snapshot: RankRulesSnapshot,
  key: RuleSetKey,
  field: string,
  source: SourceType,
  opts: { bookBuilt?: boolean } = {},
): number | null {
  const index = rankTiers(snapshot, key, field, opts).findIndex((tier) => tier.includes(source));
  return index === -1 ? null : index;
}

// -1 when a ranks above b, 1 when b ranks above a, 0 for equal rank (D19 then decides by date).
// A ranked source beats an unranked one. null when NEITHER is ranked for this field under this rule
// set: neither may win, so the date tie-break must not be applied to them.
export function compareSources(
  snapshot: RankRulesSnapshot,
  key: RuleSetKey,
  field: string,
  a: SourceType,
  b: SourceType,
  opts: { bookBuilt?: boolean } = {},
): -1 | 0 | 1 | null {
  const ra = rankOf(snapshot, key, field, a, opts);
  const rb = rankOf(snapshot, key, field, b, opts);
  if (ra === null && rb === null) return null;
  if (ra === rb) return 0;
  if (ra === null) return 1;
  if (rb === null) return -1;
  return ra < rb ? -1 : 1;
}

// D13: an admin value wins over every source, except that a NEWER NSE or BSE value for dates,
// listing price and status replaces it (and flags Abhay). Returns true when the admin value stays.
// The exchange must be a source in this IPO's rule set (D22: BSE is never a source on NSE SME).
const ADMIN_EXCEPTION_FIELDS = ['listing_price', 'status'];

export function adminBeats(
  snapshot: RankRulesSnapshot,
  key: RuleSetKey,
  field: string,
  challenger: SourceType,
  challengerIsNewer: boolean,
): boolean {
  const exchange = (challenger === 'NSE' || challenger === 'BSE') && rankOf(snapshot, key, field, challenger) !== null;
  const exceptionField = fieldGroupOf(field) === 'date' || ADMIN_EXCEPTION_FIELDS.includes(field);
  return !(exchange && exceptionField && challengerIsNewer);
}

// Structural check for a snapshot loaded from the settings table (D31): every rule set and group is
// present, no source appears twice in one group, and SME sets never rank the other exchange (D22).
export function validateRankRules(snapshot: RankRulesSnapshot): string[] {
  const problems: string[] = [];
  for (const key of RULE_SET_KEYS) {
    const set = snapshot.ruleSets[key];
    if (!set) {
      problems.push(`${key}: missing`);
      continue;
    }
    for (const [group, tiers] of Object.entries(set.groups)) {
      const flat = tiers.flat();
      if (new Set(flat).size !== flat.length) problems.push(`${key}.${group}: a source appears twice`);
      if (flat.some((s) => s === 'ADMIN' || s === 'PROSPECTUS')) {
        problems.push(`${key}.${group}: ADMIN and PROSPECTUS are not tiers (D13, D30)`);
      }
      const last = tiers[tiers.length - 1];
      if (!last || last.length !== 1 || last[0] !== 'LEGACY') problems.push(`${key}.${group}: LEGACY must be the lowest tier`);
      if (group !== 'anchor' && flat.includes('ANCHOR_REPORT')) problems.push(`${key}.${group}: ANCHOR_REPORT ranks only for anchor fields`);
      if ((key === 'NSE_SME' || key === 'SME_ANY_VENUE') && flat.includes('BSE')) problems.push(`${key}.${group}: BSE is not a source (D22)`);
      if ((key === 'BSE_SME' || key === 'SME_ANY_VENUE') && flat.includes('NSE')) problems.push(`${key}.${group}: NSE is not a source (D22)`);
    }
  }
  return problems;
}
