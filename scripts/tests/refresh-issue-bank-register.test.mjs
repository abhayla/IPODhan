import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBankerCards, parseIssuerBankTable, mergeRegister } from '../refresh-issue-bank-register.mjs';

const fx = JSON.parse(readFileSync(new URL('./fixtures/sebi-bank-registers.json', import.meta.url), 'utf8'));

test('reads the bank names off both SEBI register markups', () => {
  assert.equal(parseBankerCards(fx.bankersToAnIssue)[0], 'INDUSIND BANK LTD');
  assert.equal(parseIssuerBankTable(fx.upiIssuerBanks)[0], 'AU Small Finance Bank');
});

test('a short read never replaces the stored list', () => {
  const stored = { bankersToAnIssue: { names: ['A Bank', 'B Bank'] }, upiIssuerBanks: { names: ['C Bank'] }, printedForms: { names: ['D'] } };
  assert.throws(() => mergeRegister(stored, ['A Bank'], ['C Bank']), /bankersToAnIssue/);
  const next = mergeRegister(stored, ['A Bank', 'B Bank', 'E Bank'], ['C Bank']);
  assert.deepEqual(next.bankersToAnIssue.names, ['A Bank', 'B Bank', 'E Bank']);
  assert.deepEqual(next.printedForms, stored.printedForms);
});
