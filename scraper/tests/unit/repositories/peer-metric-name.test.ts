import { describe, it, expect } from 'vitest';
import { isMetricLabelName } from '../../../src/services/peer-metric-name';
import { PeerCompanyRepository } from '../../../src/repositories/peer-company-repository';
import { planPeerRepair } from '../../../scripts/repair-peer-metric-names';

const ECOFUEL = [
  'Total Income (₹ in Lakh)', 'Revenue from Operations (₹ in Lakhs)', 'Profit After Tax (₹ in Lakh)', 'PAT Margin (%)',
  'Net Worth (₹ in Lakh) Non-GAAP Measures', 'EBITDA (₹ in Lakh)', 'EBITDA Margin (%)', 'RoE (%)', 'RoCE (%)',
  'Debt to EBITDA Ratio Operational Measures',
];

describe('a metric label is never a listed peer', () => {
  it.each(ECOFUEL)('refuses %s', (name) => expect(isMetricLabelName(name)).toBe(true));

  it.each(['Netweb Technologies India Limited', 'Ratnaveer Precision Engineering Ltd', 'Rockwell Industries', 'Marginal Foods Limited', 'Networth Stock Broking Limited'])(
    'keeps %s',
    (name) => expect(isMetricLabelName(name)).toBe(false)
  );

  it('writes nothing, and deletes nothing, when every incoming name is a metric label', async () => {
    const db = { transaction: async () => { throw new Error('no write expected'); } };
    const repo = new PeerCompanyRepository(db as never);
    const rows = ECOFUEL.map((companyName) => ({ ipoId: 'x', companyName, normalizedName: companyName.toLowerCase() }));
    await expect(repo.replaceForIpo('x', rows, { documentType: 'RHP' })).resolves.toEqual([]);
    await expect(repo.batchCreate(rows)).resolves.toEqual([]);
  });

  it('plans the repair for the approved IPO only', () => {
    const row = (slug: string, companyName: string) => ({ id: companyName, ipoId: slug, slug, companyName, normalizedName: companyName });
    const rows = [row('ecofuel-systems-india', 'PAT Margin (%)'), row('ecofuel-systems-india', 'Real Gas Limited')];
    const ok = planPeerRepair(rows, ['ecofuel-systems-india']);
    expect(ok.stop).toBeNull();
    expect(ok.found.map((r) => r.companyName)).toEqual(['PAT Margin (%)']);
    expect(planPeerRepair([...rows, row('other', 'RoE (%)')], ['ecofuel-systems-india']).stop).toContain('not the approved ones');
    expect(planPeerRepair(rows, null).stop).toContain('--slugs');
  });
});
