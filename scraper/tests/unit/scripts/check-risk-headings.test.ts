import { describe, it, expect } from 'vitest';
import { headingsFromPage, exitCodeFor } from '../../../scripts/check-risk-headings';

const page = (items: unknown) =>
  `<script>self.__next_f.push([1,${JSON.stringify(`{"riskFactorItems":${JSON.stringify(items)}}`)}])</script>`;

describe('nightly risk heading check', () => {
  it('reads every heading of a page from its payload', () => {
    const html = page([{ seq: 1, heading: 'We depend on "a few" customers.' }, { seq: 2, heading: 'Net worth 1.00 2.00' }]);
    expect(headingsFromPage(html)).toEqual(['We depend on "a few" customers.', 'Net worth 1.00 2.00']);
  });

  it('fails on a wrong entry, on unread pages and when no list was found at all', () => {
    expect(exitCodeFor({ lists: 261, wrong: 0, unread: 0 })).toBe(0);
    expect(exitCodeFor({ lists: 261, wrong: 1, unread: 0 })).toBe(1);
    expect(exitCodeFor({ lists: 261, wrong: 0, unread: 6 })).toBe(1);
    expect(exitCodeFor({ lists: 0, wrong: 0, unread: 0 })).toBe(1);
  });
});
