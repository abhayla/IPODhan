import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANCHOR_HEADING, anchorListProblems } from '../lib/anchor-list-check.mjs';

const rows = [
  { name: 'A', shares: 236800, percentOfIssue: 32.17 },
  { name: 'B', shares: 499200, percentOfIssue: 67.83 },
];
const page = ({ heading = ANCHOR_HEADING, list = rows, total = 736000, count = list.length } = {}) =>
  `<h3>Individual Investor Allocations</h3><th>${heading}</th><script>self.__next_f.push([1,"{\\"totalSharesOffered\\":${total},\\"anchorInvestorsCount\\":${count},\\"investorList\\":${JSON.stringify(list).replace(/"/g, '\\"')}}"])</script>`;

test('a consistent table has no problem', () => {
  assert.deepEqual(anchorListProblems(page()), []);
});

test('a heading that names another measure is reported', () => {
  assert.match(anchorListProblems(page({ heading: '% of Issue' }))[0], /not headed/);
});

test('a share of the whole issue under the anchor heading is reported', () => {
  const list = [{ ...rows[0], percentOfIssue: 9.1 }, rows[1]];
  assert.match(anchorListProblems(page({ list })).join(), /1 of 2 percentages/);
});

test('shares that do not add up are reported; a list marked incomplete may fall short but not exceed', () => {
  assert.match(anchorListProblems(page({ total: 800000 })).join(), /add up to 736000/);
  assert.deepEqual(anchorListProblems(page({ list: [rows[0]], count: 2 })), []);
});

test('a page with no anchor table has nothing to report', () => {
  assert.deepEqual(anchorListProblems('<h3>Anchor investors</h3>'), []);
});
