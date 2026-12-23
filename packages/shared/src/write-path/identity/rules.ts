// OD-250/255/256: every identity threshold and point value. These are the defaults the migration seeds into
// identity_rules; a stored row overrides its default, so an admin can retune without a deploy.
export const DEFAULT_IDENTITY_RULES = {
  'link.name_min': 0.7,
  'link.min_score': 9,
  'link.min_margin': 3,
  'link.name_097': 6,
  'link.name_090': 4,
  'link.name_080': 2.5,
  'link.name_070': 1,
  'link.name_below': -3,
  'link.open_same': 5,
  'link.open_one_day': 1,
  'link.open_near': -1,
  'link.open_far': -6,
  'link.close_same': 3,
  'link.close_one_day': 0,
  'link.close_differs': -3,
  'link.isin_same': 10,
  'link.isin_differs': -10,
  'link.segment_differs': -8,
  'link.size_within': 3,
  'link.size_outside': -1,
  'link.size_tolerance': 0.02,
  'link.listing_same': 2,
  'link.page_reads_per_run': 10,
  'early.name_min': 0.7,
  'early.name_lead': 0.1,
  'early.window_days': 180,
  'early.sample_size': 10,
  'hold.listed_escalate_days': 3,
  'hold.expire_days': 30,
  'lookup.daily_cap_per_claim': 1,
  'lookup.claims_per_run': 60,
  'fill.recent_days': 400,
  // OD-283: a listed IPO with no ISIN and no BSE code stays in the fill this long.
  'fill.unidentified_days': 1095,
} as const;

export type IdentityRuleKey = keyof typeof DEFAULT_IDENTITY_RULES;
export type IdentityRules = Record<IdentityRuleKey, number>;

/** Stored rows override defaults; an unknown key or a non-finite value is ignored, never applied. */
export function identityRulesFrom(stored: ReadonlyArray<{ ruleKey: string; value: unknown }>): IdentityRules {
  const out = { ...DEFAULT_IDENTITY_RULES } as IdentityRules;
  for (const s of stored) {
    const n = Number(s.value);
    if (s.ruleKey in out && s.value !== null && s.value !== '' && Number.isFinite(n)) out[s.ruleKey as IdentityRuleKey] = n;
  }
  return out;
}
