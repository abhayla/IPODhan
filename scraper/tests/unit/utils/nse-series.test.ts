import { describe, it, expect } from 'vitest';
import { canonicalNseSeries } from '../../../src/utils/nse-series.js';

describe('canonicalNseSeries (E3c)', () => {
  it.each([
    ['EQ', 'EQ'], ['EQUITY', 'EQ'], [' equity ', 'EQ'], ['eq', 'EQ'],
    ['SME', 'SME'], ['sme', 'SME'],
    ['DEBT', null], ['NCD', null], ['', null], [null, null], [undefined, null], [5, null],
  ])('%j -> %j', (raw, expected) => {
    expect(canonicalNseSeries(raw)).toBe(expected);
  });
});
