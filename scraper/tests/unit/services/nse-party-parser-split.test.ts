import { describe, it, expect } from 'vitest';
import { parseNseLeadManagers } from '../../../src/services/nse-party-parser.js';

const issueInfo = (value: string) => ({ dataList: [{ title: 'Book Running Lead Managers', value }] });

describe('parseNseLeadManagers ampersand and "and" handling', () => {
  it('does not split a firm name on an ampersand inside it', () => {
    expect(parseNseLeadManagers(issueInfo('Batlivala & Karani Securities India Pvt Ltd, ICICI Securities Limited'))).toEqual([
      'Batlivala & Karani Securities India Pvt Ltd',
      'ICICI Securities Limited',
    ]);
  });
  it('still splits two complete firms joined by "and" or "&"', () => {
    expect(parseNseLeadManagers(issueInfo('A Capital Limited & B Securities Private Limited and C Finserv Private Limited'))).toEqual([
      'A Capital Limited',
      'B Securities Private Limited',
      'C Finserv Private Limited',
    ]);
  });
});

// A J Packaging, production 23 Dec 2026: the page showed "A Financial Service Private Limited"; its RHP says
// "D & A Financial Services Private Limited". NSE refused this machine, so the two input spellings are rebuilt
// from the RHP name and the shown value, not captured.
describe('parseNseLeadManagers: a firm that starts with initials', () => {
  const parse = (value: string) => parseNseLeadManagers({ dataList: [{ title: 'Book Running Lead Managers', value }] });

  it.each([
    'D and A Financial Service Private Limited',
    'D & A Financial Service Private Limited',
    'D And A Financial Service Private Limited',
  ])('keeps the whole name of %s', (value) => {
    expect(parse(value)).toEqual([value]);
  });

  it('keeps it whole beside another firm', () => {
    expect(parse('Hem Securities Limited and D and A Financial Service Private Limited')).toEqual([
      'Hem Securities Limited',
      'D and A Financial Service Private Limited',
    ]);
  });
});
