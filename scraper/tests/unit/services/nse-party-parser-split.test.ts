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
