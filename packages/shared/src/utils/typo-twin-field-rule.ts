/**
 * Typo-twin field rule (E-typo-twin-blank-field, OD-233). Issue size and price band can disagree between the two rows of
 * a typo twin. The merge must neither lose a sourced value nor invent one:
 *   - the survivor's group has a recorded source           -> the survivor's value stands (no patch);
 *   - only the dropped row's group has a recorded source    -> the dropped value replaces it, with the dropped source;
 *   - neither has one                                      -> the survivor's value is blanked and awaited, and named.
 * A group is a unit: price_range_min and price_range_max are judged together so a band is never half from each row.
 * An ADMIN-recorded value or marker on either row (a hand entry) is never blanked, replaced or deleted by this rule
 * (OD-233 amendment, row E-typo-twin-admin-band): when the group cannot stand as one unit and an ADMIN end would be lost,
 * the rule returns a `hold` and the merge is refused for review instead of merging that field.
 * Pure; the merge reads the recorded field names and applies the patch.
 */
import type { CarryFieldPatch, ProvenanceRow } from './duplicate-ipo-merge';

interface FieldGroup {
  label: string;
  columns: { column: string; key: string }[];
}

export const TYPO_TWIN_FIELD_GROUPS: readonly FieldGroup[] = [
  { label: 'issue size', columns: [{ column: 'issue_size', key: 'issueSize' }] },
  {
    label: 'price band',
    columns: [
      { column: 'price_range_min', key: 'priceRangeMin' },
      { column: 'price_range_max', key: 'priceRangeMax' },
    ],
  },
];

const REL_TOLERANCE = 0.01;

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

export interface TypoTwinFieldRuleInput {
  keep: Record<string, unknown>;
  drop: Record<string, unknown>;
  /** Camel-case field names that have a field_sources row on the survivor. */
  keepRecorded: ReadonlySet<string>;
  /** Source name per camel-case field on the survivor (to see ADMIN entries); optional for callers that do not carry it. */
  keepSources?: ReadonlyMap<string, string>;
  /** The dropped row's field_sources rows by camel-case field name. */
  dropProv: ReadonlyMap<string, ProvenanceRow>;
  droppedId: string;
}

export function planTypoTwinFieldRule(input: TypoTwinFieldRuleInput): { patch: CarryFieldPatch[]; notes: string[]; hold: string[] } {
  const patch: CarryFieldPatch[] = [];
  const notes: string[] = [];
  const hold: string[] = [];
  const keepAdmin = (key: string) => input.keepSources?.get(key) === 'ADMIN';
  const dropAdmin = (key: string) => input.dropProv.get(key)?.source === 'ADMIN';
  for (const group of TYPO_TWIN_FIELD_GROUPS) {
    const disagree = group.columns.some(({ key }) => {
      const a = num(input.keep[key]);
      const b = num(input.drop[key]);
      return a !== null && b !== null && Math.abs(a - b) / Math.max(a, b) > REL_TOLERANCE;
    });
    if (!disagree) continue;
    const keepSourced = group.columns.every(({ key }) => num(input.keep[key]) === null || input.keepRecorded.has(key));
    if (keepSourced) {
      if (group.columns.some(({ key }) => dropAdmin(key))) {
        hold.push(`${group.label}: the dropped row holds an admin-entered value that would be deleted with it; held for review, not merged`);
      }
      continue;
    }
    const dropSourced = group.columns.every(({ key }) => num(input.drop[key]) === null || input.dropProv.has(key));
    const dropTakesAll = dropSourced && group.columns.every(({ key }) => !keepAdmin(key));
    const adminAtRisk = group.columns.some(({ key }) => keepAdmin(key)) || (!dropSourced && group.columns.some(({ key }) => dropAdmin(key)));
    if (adminAtRisk && !dropTakesAll) {
      hold.push(`${group.label}: an admin-entered value cannot stand as one unit across the pair; held for review, not merged`);
      continue;
    }
    if (dropSourced) {
      for (const { column, key } of group.columns) {
        const dv = num(input.drop[key]) === null ? null : input.drop[key];
        const prov = input.dropProv.get(key);
        if (dv === null || !prov) {
          if (num(input.keep[key]) !== null) patch.push({ column, value: null, source: 'NONE', confidence: 0, note: `${group.label} taken whole from the sourced dropped row ${input.droppedId}; this part has no value there`, mode: 'blank' });
          continue;
        }
        patch.push({ column, value: dv, source: prov.source, confidence: prov.confidence, note: `typo twin: ${group.label} disagreed, only the dropped row ${input.droppedId} had a recorded source`, mode: 'override' });
      }
      notes.push(`${group.label}: the dropped row's sourced value replaces the survivor's unsourced one`);
      continue;
    }
    for (const { column, key } of group.columns) {
      if (num(input.keep[key]) === null) continue;
      patch.push({ column, value: null, source: 'NONE', confidence: 0, note: `typo twin: ${group.label} disagreed and neither row has a recorded source, so it is blanked and awaited`, mode: 'blank' });
    }
    notes.push(`${group.label}: disagreed with no recorded source on either row, blanked and awaited`);
  }
  return { patch, notes, hold };
}
