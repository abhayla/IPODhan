import { describe, it, expect } from 'vitest';
import { readTwinProof } from '../../../src/services/twin-proof.js';
import type { TypoTwinRow } from '../../../src/services/typo-twin-plan.js';

const base = { cin: null, status: 'LISTED', segment: 'SME', offeringType: 'IPO', issueSize: null, writeBlocked: false, createdAt: null, listingDate: '2025-12-24' } as const;
const rows: TypoTwinRow[] = [
  { ...base, id: 'a', slug: 'global-ocean-logistics-india', companyName: 'Global Ocean Logistics India Limited', isin: null, openDate: '2025-12-17', closeDate: '2025-12-19' },
  { ...base, id: 'b', slug: 'global-ocean-logistics-inda-ltd', companyName: 'Global Ocean Logistics Inda Ltd.', isin: 'INE1ITY01011', openDate: '2025-12-16', closeDate: '2025-12-18' },
];
const master = async () => ({ byIsin: new Map([['INE1ITY01011', { name: 'Global Ocean Logistics India Limited' }]]) }) as never;
const db = (lineage: unknown) => ({ select: () => ({ from: () => ({ where: async () => [{ ipoId: 'b', source: 'BSE', lineage }] }) }) });

describe('readTwinProof (OD-254(b): two official readings)', () => {
  it('an ISIN our own key fill copied from the scrip master is not a second reading', async () => {
    const proof = await readTwinProof(db({ tool: 'identity-bse-key-fill', method: 'BSE_SCRIP_MASTER' }), rows, master);
    expect(proof?.isinSource.has('b')).toBe(false);
  });
  it('an ISIN from an exchange record is', async () => {
    const proof = await readTwinProof(db(null), rows, master);
    expect(proof?.isinSource.get('b')).toBe('BSE');
  });
});
