import type { GroupRanking, RankRulesLoader, RankRulesSnapshot, RankTier, RankRuleSet, RuleSetKey } from './rank-rule-types';

const NSE: RankTier = ['NSE'];
const BSE: RankTier = ['BSE'];
// Coordinator ruling 17 Dec: an addendum ranks with the corrigendum (an explicit newer value from an
// equal source must replace, D15).
const ADVERT_CORR: RankTier = ['ADVERT', 'CORRIGENDUM', 'ADDENDUM'];
const RHP_CORR: RankTier = ['RHP', 'CORRIGENDUM', 'ADDENDUM'];
const RHP: RankTier = ['RHP'];
const DRHP: RankTier = ['DRHP'];
const CG: RankTier = ['CHITTORGARH'];
const ANCHOR: RankTier = ['ANCHOR_REPORT'];
// Ruling: LEGACY is the lowest tier. Any real source beats it on unlocked IPOs (D23); with no other
// source it stays shown.
const LEGACY: RankTier = ['LEGACY'];

// D26 (dates), D28 (price), D29 (other and size) as decided 17 Dec 2026. NSE SME has no BSE source and
// BSE SME has no NSE source (D22). `exchanges` is the exchange tiers of the rule set, best first.
function build(key: RuleSetKey, exchanges: RankTier[]): RankRuleSet {
  const date: GroupRanking = [...exchanges, key.endsWith('_SME') || key === 'SME_ANY_VENUE' ? RHP_CORR : ADVERT_CORR];
  const mainboard = key.endsWith('MAINBOARD');
  const dateTiers: GroupRanking = mainboard ? [...date, RHP, CG, LEGACY] : [...date, CG, LEGACY];
  const price: GroupRanking = [...exchanges, ADVERT_CORR, RHP, CG, LEGACY];
  const other: GroupRanking = [...exchanges, ADVERT_CORR, RHP, DRHP, CG, LEGACY];
  const anchor: GroupRanking = [...exchanges, ANCHOR, ADVERT_CORR, RHP, DRHP, CG, LEGACY];
  return { key, groups: { date: dateTiers, price, size: other, anchor, other } };
}

export const SEED_RANK_RULES: RankRulesSnapshot = {
  version: 'seed-2026-12-17b',
  ruleSets: {
    NSE_MAINBOARD: build('NSE_MAINBOARD', [NSE, BSE]),
    BSE_MAINBOARD: build('BSE_MAINBOARD', [BSE, NSE]),
    NSE_SME: build('NSE_SME', [NSE]),
    BSE_SME: build('BSE_SME', [BSE]),
    // Ruling 3: SME venue unknown = the intersection of both SME orders, no exchange source.
    SME_ANY_VENUE: build('SME_ANY_VENUE', []),
  },
};

export const seedRankRulesLoader: RankRulesLoader = {
  load: async () => SEED_RANK_RULES,
};
