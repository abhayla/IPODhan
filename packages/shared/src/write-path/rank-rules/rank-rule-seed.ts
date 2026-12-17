import type { RankRulesLoader, RankRulesSnapshot, RankTier } from './rank-rule-types';

const NSE: RankTier = ['NSE'];
const BSE: RankTier = ['BSE'];
const ADVERT_CORR: RankTier = ['ADVERT', 'CORRIGENDUM'];
const RHP: RankTier = ['RHP'];
const DRHP: RankTier = ['DRHP'];
const CG: RankTier = ['CHITTORGARH'];

// D26 (dates), D28 (price), D29 (other) as decided 17 Dec 2026. NSE SME has no BSE source and
// BSE SME has no NSE source (D22). ADDENDUM, ANCHOR_REPORT and LEGACY have no tier: they never win.
export const SEED_RANK_RULES: RankRulesSnapshot = {
  version: 'seed-2026-12-17',
  ruleSets: {
    NSE_MAINBOARD: {
      key: 'NSE_MAINBOARD',
      groups: {
        date: [NSE, BSE, ADVERT_CORR, RHP, CG],
        price: [NSE, BSE, ADVERT_CORR, RHP, CG],
        size: [NSE, BSE, ADVERT_CORR, RHP, DRHP, CG],
        other: [NSE, BSE, ADVERT_CORR, RHP, DRHP, CG],
      },
    },
    BSE_MAINBOARD: {
      key: 'BSE_MAINBOARD',
      groups: {
        date: [BSE, NSE, ADVERT_CORR, RHP, CG],
        price: [BSE, NSE, ADVERT_CORR, RHP, CG],
        size: [BSE, NSE, ADVERT_CORR, RHP, DRHP, CG],
        other: [BSE, NSE, ADVERT_CORR, RHP, DRHP, CG],
      },
    },
    NSE_SME: {
      key: 'NSE_SME',
      groups: {
        date: [NSE, ['RHP', 'CORRIGENDUM'], CG],
        price: [NSE, ADVERT_CORR, RHP, CG],
        size: [NSE, ADVERT_CORR, RHP, DRHP, CG],
        other: [NSE, ADVERT_CORR, RHP, DRHP, CG],
      },
    },
    BSE_SME: {
      key: 'BSE_SME',
      groups: {
        date: [BSE, ['RHP', 'CORRIGENDUM'], CG],
        price: [BSE, ADVERT_CORR, RHP, CG],
        size: [BSE, ADVERT_CORR, RHP, DRHP, CG],
        other: [BSE, ADVERT_CORR, RHP, DRHP, CG],
      },
    },
  },
};

export const seedRankRulesLoader: RankRulesLoader = {
  load: async () => SEED_RANK_RULES,
};
