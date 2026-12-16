import { describe, it, expect } from 'vitest';
import { bankNameShapeViolation, planBankNameRepair, type BankNameRow } from '../../../src/services/bank-name-shape.js';

const BAD = [
  'ICIC! Bank Limited 4 SPONSOR BANKS: Axs Bank 0 Imited',
  'Axis Bank Limited • Sponsor Banks : HDFC Bank Limited',
  'Refund Bank : Kotak Mahindra Bank Limited • Sponsor Banks : HDFC Bank Limited',
  'HDFC Bank Limited • Public Offer Account Bank',
  'Axis Bank Limited \u4f7f per unit)# (per unit 7)',
];
const GOOD = ['HDFC Bank Limited', 'ICICI Bank Ltd.', 'Kotak Mahindra Bank Limited', 'State Bank of India', 'AU Small Finance Bank (SFB)'];

describe('A31b bankNameShapeViolation', () => {
  it('flags the stored joined names read on prod and staging', () => {
    for (const n of BAD) expect(bankNameShapeViolation('PUBLIC_ISSUE_BANK', n)).not.toBeNull();
  });
  it('keeps clean bank names', () => {
    for (const n of GOOD) expect(bankNameShapeViolation('SPONSOR_BANK', n)).toBeNull();
  });
  it('judges only the three bank roles, whatever the name', () => {
    for (const role of ['BRLM', 'REGISTRAR', 'SYNDICATE', 'SUB_SYNDICATE', '']) expect(bankNameShapeViolation(role, BAD[1])).toBeNull();
  });
  it('names a colon as another role label', () => {
    expect(bankNameShapeViolation('ESCROW_BANK', 'Refund Bank : Kotak')).toMatch(/label/);
  });
});

describe('A31b planBankNameRepair', () => {
  const row = (id: string, role: string, name: string): BankNameRow => ({ id, ipoId: 'i1', slug: 's', role, name });
  it('deletes only offending bank rows and leaves BRLM and clean rows', () => {
    const rows = [row('1', 'PUBLIC_ISSUE_BANK', BAD[1]), row('2', 'SPONSOR_BANK', 'HDFC Bank Limited'), row('3', 'BRLM', BAD[1])];
    expect(planBankNameRepair(rows).delete.map((r) => r.id)).toEqual(['1']);
  });
  it('is idempotent: a plan over the surviving rows is empty', () => {
    const rows = [row('2', 'SPONSOR_BANK', 'HDFC Bank Limited'), row('3', 'BRLM', BAD[1])];
    expect(planBankNameRepair(rows).delete).toEqual([]);
  });
});

describe('A31b parity with the floor check d_intermediary_bank_names', () => {
  it('the floor flags every name the repair flags (it may flag more, A31c)', async () => {
    const { checkIntermediaryBankName } = await import('../../../../scripts/lib/detection-floor-checks.mjs');
    for (const role of ['SPONSOR_BANK', 'ESCROW_BANK', 'PUBLIC_ISSUE_BANK', 'BRLM', 'REGISTRAR']) {
      for (const name of [...BAD, ...GOOD, '']) {
        if (bankNameShapeViolation(role, name) !== null) expect(checkIntermediaryBankName({ role, name })).not.toBeNull();
      }
    }
  });
});
