import { describe, it, expect } from 'vitest';
import { allowsSameSourceRefresh } from '../../../src/config/field-priority-matrix';

// OD-240 (row E-fin-kpi-stale): Chittorgarh prints the KPI table early and republishes it after the RHP.
const KPI_FIELDS = ['roe', 'ronw', 'debtToEquity', 'preIpoEps', 'postIpoEps'] as const;
const TYPES = ['MAINBOARD', 'SME_BSE', 'SME_NSE'] as const;

describe('OD-240 Chittorgarh KPI same-source refresh', () => {
  for (const f of KPI_FIELDS) {
    for (const t of TYPES) {
      it(`${f} (${t}): CHITTORGARH may replace its own earlier value`, () => {
        expect(allowsSameSourceRefresh(f, 'CHITTORGARH', 'financial_data', t)).toBe(true);
      });
    }
    it(`${f}: documents keep their own refresh and no other website gains one`, () => {
      expect(allowsSameSourceRefresh(f, 'DRHP', 'financial_data', 'MAINBOARD')).toBe(true);
      for (const s of ['NSE', 'BSE', 'MONEYCONTROL', 'ADMIN'] as const) {
        expect(allowsSameSourceRefresh(f, s, 'financial_data', 'MAINBOARD')).toBe(false);
      }
    });
  }
});
