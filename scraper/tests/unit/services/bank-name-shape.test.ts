import { describe, it, expect } from 'vitest';
import { bankNameShapeViolation, bankNameWriteViolation, planBankNameRepair, type BankNameRow } from '../../../src/services/bank-name-shape.js';

const BAD = [
  'ICIC! Bank Limited 4 SPONSOR BANKS: Axs Bank 0 Imited',
  'Axis Bank Limited • Sponsor Banks : HDFC Bank Limited',
  'Refund Bank : Kotak Mahindra Bank Limited • Sponsor Banks : HDFC Bank Limited',
  'HDFC Bank Limited • Public Offer Account Bank',
  'Axis Bank Limited \u4f7f per unit)# (per unit 7)',
];
const GOOD = [
  'HDFC Bank Limited', 'ICICI Bank Ltd.', 'Kotak Mahindra Bank Limited', 'State Bank of India', 'AU Small Finance Bank (SFB)',
  'Jammu & Kashmir Bank', 'The Jammu and Kashmir Bank Limited', 'Bank of Baroda', 'Punjab & Sind Bank', 'IDFC FIRST Bank Limited',
  'Standard Chartered Bank', 'IndusInd Bank Limited', 'Yes Bank Limited', 'RBL Bank Limited', 'Citibank N.A.', 'Axis Bank Limited',
  'The Hongkong and Shanghai Banking Corporation Limited',
];
// A31d: garbles with no odd symbol (the shape the first rule let through).
const SYMBOL_FREE_BAD = [
  'Axis Bank Limited per unit',
  'Axis Bank Limited (per unit',
  'ICICI Bank Limited 4',
  'Axs Bank 0 Imited',
  'ICIC1 Bank Limited',
  'HDFC Bank Limited Sponsor Banks',
  'HDFC Bank Limited Escrow Collection Bank',
  'Kotak Mahindra Bank Limited price band',
  'Axis Bank Limited) HDFC',
];

describe('A31b bankNameShapeViolation', () => {
  it('flags the stored joined names read on prod and staging', () => {
    for (const n of BAD) expect(bankNameShapeViolation('PUBLIC_ISSUE_BANK', n)).not.toBeNull();
  });
  it('A31d: the write gate flags symbol-free garbles (trailing fragment, stray digit, unbalanced bracket, role label)', () => {
    for (const n of SYMBOL_FREE_BAD) expect(bankNameWriteViolation('SPONSOR_BANK', n), n).not.toBeNull();
  });
  it('A31d: the repair rule (OD-228 delete set) does not widen: symbol-free garbles are not in it', () => {
    for (const n of SYMBOL_FREE_BAD) expect(bankNameShapeViolation('SPONSOR_BANK', n), n).toBeNull();
  });
  it('A31d: the write gate keeps every real bank name and judges only bank roles', () => {
    for (const n of GOOD) expect(bankNameWriteViolation('ESCROW_BANK', n), n).toBeNull();
    expect(bankNameWriteViolation('BRLM', SYMBOL_FREE_BAD[0])).toBeNull();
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
      for (const name of [...BAD, ...SYMBOL_FREE_BAD, ...GOOD, '']) {
        if (bankNameShapeViolation(role, name) !== null) expect(checkIntermediaryBankName({ role, name })).not.toBeNull();
      }
    }
  });
});
