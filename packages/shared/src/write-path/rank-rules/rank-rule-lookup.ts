import { newField } from '../new-field-registry';
import type { SourceType } from '../source-row';
import type { FieldGroup, RankRulesSnapshot, RuleSetKey } from './rank-rule-types';
import { RULE_SET_KEYS } from './rank-rule-types';

// D16, D29: the closed vocabulary of rankable fields. Both the database column names (ipos and
// ipo_details) and the field-rules draft names are listed, so a source row written with either is
// grouped the same way. A name that is in neither list is UNKNOWN: it is never ranked, and the
// gate (W3) must refuse it with UNKNOWN_FIELD instead of letting it fall into "other".
export const RANKABLE_FIELDS: Record<Exclude<FieldGroup, 'anchor'>, readonly string[]> = {
  date: [
    'open_date', 'close_date', 'allotment_date', 'listing_date',
    'refund_date', 'credit_date', // field-rules draft names
    'initiation_of_refunds_date', 'credit_of_shares_date', // database column names
  ],
  price: [
    'price_min', 'price_max', // field-rules draft names
    'price_range_min', 'price_range_max', // database column names
    'lot_size', 'lot_multiple', 'min_investment', 'cut_off_price',
  ],
  size: ['issue_size', 'fresh_issue', 'ofs_issue'],
  // D29: issue type, face value, lead managers, registrar, listing price, status.
  other: ['issue_type', 'face_value', 'lead_managers', 'registrar', 'listing_price', 'status'],
};

// null = unknown field. anchor_* fields rank the anchor report.
export function fieldGroupOf(field: string): FieldGroup | null {
  if (field.startsWith('anchor_')) return 'anchor';
  for (const group of ['date', 'price', 'size', 'other'] as const) {
    if (RANKABLE_FIELDS[group].includes(field)) return group;
  }
  return newField(field)?.group ?? null;
}

export function isRankableField(field: string): boolean {
  return fieldGroupOf(field) !== null;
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
  if (!group) return [];
  const stored = snapshot.ruleSets[key].groups[group];
  const tiers = group === 'size' && opts.bookBuilt ? [['PROSPECTUS'] as const, ...stored] : stored;
  // D52: a new page field ranks by its group's row, narrowed to the sources that may claim it.
  // LEGACY stays: it is the kept copy of a stored value (D23).
  const spec = newField(field);
  if (!spec) return tiers;
  const narrowed = tiers.map((tier) => tier.filter((s) => s === 'LEGACY' || spec.sources.includes(s))).filter((tier) => tier.length > 0);
  if (!spec.exchangesAfterDocuments) return narrowed;
  const exchange = (tier: readonly SourceType[]) => tier.includes('NSE') || tier.includes('BSE');
  const rest = narrowed.filter((t) => !exchange(t));
  const at = rest.findIndex((t) => t.includes('CHITTORGARH') || t.includes('LEGACY'));
  return [...rest.slice(0, at), ...narrowed.filter(exchange), ...rest.slice(at)];
}

// 0 is best. null means this source cannot set the field under this rule set (for example BSE
// under NSE SME, D22), or the field is unknown. ADMIN is handled by adminBeats, not by a tier (D13).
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

/** D22: the exchanges that are never a source under this rule set. The table and one-IPO orders both use it. */
export function exchangesNotASource(key: RuleSetKey): readonly ('NSE' | 'BSE')[] {
  if (key === 'NSE_SME') return ['BSE'];
  if (key === 'BSE_SME') return ['NSE'];
  return key === 'SME_ANY_VENUE' ? ['NSE', 'BSE'] : [];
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
      for (const e of exchangesNotASource(key)) {
        if (flat.includes(e)) problems.push(`${key}.${group}: ${e} is not a source (D22)`);
      }
    }
  }
  return problems;
}
