import { describe, it, expect } from 'vitest';
import { bankNameShapeViolation, bankNameWriteViolation, planBankNameRepair, type BankNameRow, bankNamesIn } from '../../../src/services/bank-name-shape.js';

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

// E-c21: exact strings read from the row (prod floor, 19 Dec) and from prod and staging IPO pages on 24 Dec 2026.
const C21_ROW = ['ICICI Bank Limited Public Offer Account Bank', 'Axs Bank 0 Imited'];
const SCAN_MISREADS = [
  'ICICE Bank Limited', 'AxiS Bank Limited', 'Axs Bank Limifed', 'HD FC Bank Limited', 'ICICI 1Bank Limited',
  'AxisBankLimitedand ICICIBankLimited', 'HDFC Bank Limited andAxis Bank Limited',
  'HDFC Bank Limited land HICICI Bank Limited', 'HDFC Bank Limited land AxiS Bank Limited',
  'HDFC Bank Limited land Kotak Mahindra Bank Limited',
];
const READ_CLEAN_TODAY = [
  'Axis Bank Limited', 'AXIS BANK LIMITED', 'HDFC Bank Limited', 'ICICI Bank Limited', 'Kotak Mahindra Bank Limited',
  'KOTAK MAHINDRA BANK LIMITED', 'State Bank of india', 'The Federal Bank Limited', 'Yes Bank Limited',
];

describe('E-c21 the write gate accepts only a bank on the SEBI register', () => {
  it('refuses the two names on the tracker row', () => {
    for (const n of C21_ROW) expect(bankNameWriteViolation('ESCROW_BANK', n), n).not.toBeNull();
  });
  it('refuses every scan misread seen on a public page, leaving the role blank rather than guessing', () => {
    for (const n of SCAN_MISREADS) expect(bankNameWriteViolation('SPONSOR_BANK', n), n).not.toBeNull();
  });
  it('keeps every correctly read name seen on a public page', () => {
    for (const n of READ_CLEAN_TODAY) expect(bankNameWriteViolation('PUBLIC_ISSUE_BANK', n), n).toBeNull();
  });
  it('keeps the other ways an advertisement prints a registered bank', () => {
    for (const n of [
      'HDFC Bank', 'Axis Bank Ltd.', 'DBS Bank Limited', 'Deutsche Bank AG', 'BNP Paribas', 'The Hongkong and Shanghai Banking Corporation Limited',
      'HSBC Bank', 'JPMorgan Chase Bank, N.A.', 'Barclays Bank PLC', 'The Saraswat Cooperative Bank Limited', 'RBL Bank Limited',
      'The Karur Vysya Bank Limited', 'Central Bank of India', 'IndusInd Bank Limited', 'AU Small Finance Bank Limited',
    ]) expect(bankNameWriteViolation('ESCROW_BANK', n), n).toBeNull();
  });
  it('the floor flags every name the write gate refuses', async () => {
    const { checkIntermediaryBankName } = await import('../../../../scripts/lib/detection-floor-checks.mjs');
    for (const name of [...C21_ROW, ...SCAN_MISREADS]) expect(checkIntermediaryBankName({ role: 'SPONSOR_BANK', name }), name).not.toBeNull();
    for (const name of [...READ_CLEAN_TODAY, ...GOOD]) expect(checkIntermediaryBankName({ role: 'SPONSOR_BANK', name }), name).toBeNull();
  });
});

describe('A31b planBankNameRepair', () => {
  const row = (id: string, role: string, name: string): BankNameRow => ({ id, ipoId: 'i1', slug: 's', role, name });
  it('deletes only offending bank rows and leaves BRLM and clean rows', () => {
    const rows = [row('1', 'PUBLIC_ISSUE_BANK', BAD[1]), row('2', 'SPONSOR_BANK', 'HDFC Bank Limited'), row('3', 'BRLM', BAD[1])];
    expect(planBankNameRepair(rows).delete.map((r) => r.id)).toEqual(['1']);
  });
  it('E-c21: removes every name the write gate refuses (symbol-free garbles and misreads), keeps what it accepts', () => {
    const bad = [...C21_ROW, ...SCAN_MISREADS, ...SYMBOL_FREE_BAD];
    const rows = [...bad, ...READ_CLEAN_TODAY].map((n, i) => row(String(i), 'SPONSOR_BANK', n));
    const plan = planBankNameRepair(rows);
    expect([...plan.replace, ...plan.delete].sort((a, b) => Number(a.id) - Number(b.id)).map((r) => r.name)).toEqual(bad);
  });
  it('is idempotent: a plan over the surviving rows is empty', () => {
    const rows = [row('2', 'SPONSOR_BANK', 'HDFC Bank Limited'), row('3', 'BRLM', BAD[1])];
    expect(planBankNameRepair(rows).delete).toEqual([]);
  });
});

describe('A31b parity with the floor check d_intermediary_bank_names', () => {
  it('the floor flags every name the write gate and the repair flag (it may flag more, A31c)', async () => {
    const { checkIntermediaryBankName } = await import('../../../../scripts/lib/detection-floor-checks.mjs');
    for (const role of ['SPONSOR_BANK', 'ESCROW_BANK', 'PUBLIC_ISSUE_BANK', 'BRLM', 'REGISTRAR']) {
      for (const name of [...BAD, ...SYMBOL_FREE_BAD, ...GOOD, '']) {
        if (bankNameWriteViolation(role, name) !== null) expect(checkIntermediaryBankName({ role, name })).not.toBeNull();
      }
    }
  });
});

describe('a joined name that is two registered banks', () => {
  it.each([
    ['HDFC Bank Limited land Kotak Mahindra Bank Limited', ['HDFC Bank Limited', 'Kotak Mahindra Bank Limited']],
    ['AxisBankLimitedand ICICIBankLimited', ['Axis Bank Limited', 'ICICI Bank Limited']],
    ['HDFC Bank Limited andAxis Bank Limited', ['HDFC Bank Limited', 'Axis Bank Limited']],
  ])('splits %s', (name, banks) => {
    expect(bankNamesIn('SPONSOR_BANK', name)).toEqual(banks);
  });

  it.each([
    'HDFC Bank Limited land HICICI Bank Limited',
    'ICICE Bank Limited',
    'Punjab and Sind Bank',
    'HDFC Bank Limited and HDFC Bank Limited',
  ])('leaves %s as it is: one half is not a bank, or there are not two', (name) => {
    expect(bankNamesIn('SPONSOR_BANK', name)).toEqual([name]);
  });

  it('the repair plan splits the joined row and keeps the misread one for deletion', () => {
    const row = (id: string, name: string) => ({ id, ipoId: 'i', slug: 's', role: 'SPONSOR_BANK', name });
    const plan = planBankNameRepair([row('1', 'HDFC Bank Limited andAxis Bank Limited'), row('2', 'ICICE Bank Limited')]);
    expect(plan.replace.map((r) => [r.id, r.names])).toEqual([['1', ['HDFC Bank Limited', 'Axis Bank Limited']]]);
    expect(plan.delete.map((r) => r.id)).toEqual(['2']);
  });
});
