// E-new-ipo-blank-size-type: an unfilled "Total Issue Amount" cell is absent (undefined), never 0, and a
// non-empty cell that cannot be read is absent WITH a cause the log can show (signal-ownership R6).
import { describe, it, expect } from 'vitest';
import { readChittorgarhIssueAmount } from '../../../src/scrapers/chittorgarh-scraper.js';

describe('readChittorgarhIssueAmount', () => {
  it.each([[''], ['   '], [undefined], [null]])('an empty cell (%j) is absent without a failure cause', (cell) => {
    expect(readChittorgarhIssueAmount(cell as never)).toEqual({ value: undefined });
  });

  it('reads a printed crore amount in rupees', () => {
    expect(readChittorgarhIssueAmount('134.64')).toEqual({ value: 1346400000 });
    expect(readChittorgarhIssueAmount('11,607.01')).toEqual({ value: 116070100000 });
  });

  it.each([['-'], ['TBA'], ['0'], ['0.00']])('a non-empty cell that does not read as a positive amount (%j) is absent with a cause', (cell) => {
    const r = readChittorgarhIssueAmount(cell);
    expect(r.value).toBeUndefined();
    expect(r.cause).toContain(JSON.stringify(cell));
  });
});
