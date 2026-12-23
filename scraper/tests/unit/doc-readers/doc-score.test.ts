import { describe, it, expect } from 'vitest';
// @ts-expect-error plain ESM module shared with the CLI runner
import { valuesMatch, scoreDocument, aggregate, gate, readerAmountInMillions, flattenAmounts } from '../../doc-readers/doc-score.mjs';

const cell = (value: unknown) => ({ value, state: value === null ? 'MISSED' : 'VALUE' });

describe('document reader scoring (D32)', () => {
  it('reads a printed 1,785 as 1785, never 1.785', () => {
    expect(valuesMatch(1785, 1785)).toBe(true);
    expect(valuesMatch('1,785', 1.785)).toBe(false);
  });

  it('compares lists as sets of names, so BNP Paribas can never be dropped silently', () => {
    expect(valuesMatch(['A Ltd', 'BNP Paribas'], ['bnp paribas', 'A Ltd'])).toBe(true);
    expect(valuesMatch(['A Ltd', 'BNP Paribas'], ['A Ltd'])).toBe(false);
  });

  it('scores correct, wrong, missed and false positive', () => {
    const answers = {
      cin: { status: 'STATED', value: 'U1' },
      lot_size: { status: 'STATED', value: 60 },
      face_value: { status: 'STATED', value: 10 },
      price_band_floor: { status: 'NOT_PRINTED', value: null },
    };
    const verdicts = scoreDocument(answers, { cin: cell('U1'), lot_size: cell(61), face_value: cell(null), price_band_floor: cell(5) });
    expect(verdicts).toEqual({ cin: 'CORRECT', lot_size: 'WRONG', face_value: 'MISSED', price_band_floor: 'FALSE_POSITIVE' });
  });

  it('aggregates per document type and field', () => {
    const f = aggregate([
      { docType: 'RHP', verdicts: { cin: 'CORRECT', lot_size: 'WRONG' } },
      { docType: 'RHP', verdicts: { cin: 'MISSED' } },
    ]);
    expect(f['RHP.cin']).toMatchObject({ expected: 2, correct: 1, missed: 1, score: 0.5 });
    expect(f['RHP.lot_size']).toMatchObject({ wrong: 1, score: 0 });
  });

  it('gate fails when a field scores worse, a field vanishes, or wrong rises; passes when equal or better', () => {
    const base = { 'RHP.cin': { expected: 4, correct: 3, wrong: 0, missed: 1, score: 0.75 } };
    expect(gate(base, { 'RHP.cin': { expected: 4, correct: 3, wrong: 0, missed: 1, score: 0.75 } })).toEqual([]);
    expect(gate(base, { 'RHP.cin': { expected: 4, correct: 4, wrong: 0, missed: 0, score: 1 } })).toEqual([]);
    expect(gate(base, { 'RHP.cin': { expected: 4, correct: 2, wrong: 0, missed: 2, score: 0.5 } })).toHaveLength(1);
    expect(gate(base, { 'RHP.cin': { expected: 4, correct: 3, wrong: 1, missed: 0, score: 0.75 } })).toHaveLength(1);
    expect(gate(base, {})).toHaveLength(1);
  });

  it('converts the reader amount from the document unit to millions before comparing (R1902-1)', () => {
    const answers = { fresh_issue_amount: { status: 'STATED', value: 3000 } };
    // Armee DRHP prints Rs 30,000 lakhs = 3,000 million: the reader's 30000 in lakhs is correct.
    expect(scoreDocument(answers, { fresh_issue_amount: cell(30000) }, 'lakhs').fresh_issue_amount).toBe('CORRECT');
    expect(scoreDocument(answers, { fresh_issue_amount: cell(3000) }, 'millions').fresh_issue_amount).toBe('CORRECT');
    expect(readerAmountInMillions(300, 'crores')).toBe(3000);
  });

  it('never scores an amount CORRECT when the unit is missing or wrong by a factor of ten', () => {
    const answers = { fresh_issue_amount: { status: 'STATED', value: 3000 } };
    expect(scoreDocument(answers, { fresh_issue_amount: cell(3000) }, undefined).fresh_issue_amount).toBe('WRONG');
    expect(scoreDocument(answers, { fresh_issue_amount: cell(3000) }, 'lakhs').fresh_issue_amount).toBe('WRONG');
    expect(scoreDocument(answers, { fresh_issue_amount: cell(3000) }, 'crores').fresh_issue_amount).toBe('WRONG');
  });
});

describe('yearly financial series (PR1 document reading)', () => {
  const answers = {
    revenue_by_fy: { status: 'STATED', value: { '2025': 6354.66, '2024': 4929.53 } },
    eps_basic_by_fy: { status: 'STATED', value: { '2025': 1.58, '2024': 1.41 } },
  };
  const cell = (value: unknown) => ({ state: 'VALUE', value });

  it('scores a series in another unit as correct after converting to million', () => {
    const out = scoreDocument(answers, { revenue_by_fy: cell({ '2025': 63546.6, '2024': 49295.3 }), eps_basic_by_fy: cell({ '2025': 1.58, '2024': 1.41 }) }, 'lakhs');
    expect(out).toEqual({ revenue_by_fy: 'CORRECT', eps_basic_by_fy: 'CORRECT' });
  });

  it('converts a table printed in thousands', () => {
    const out = scoreDocument({ revenue_by_fy: answers.revenue_by_fy }, { revenue_by_fy: cell({ '2025': 6354660, '2024': 4929530 }) }, 'thousands');
    expect(out.revenue_by_fy).toBe('CORRECT');
  });

  it('scores the share count read as EPS, a wrong unit, and an invented year as wrong', () => {
    expect(scoreDocument(answers, { eps_basic_by_fy: cell({ '2025': 189000000, '2024': 189000000 }) }, 'millions').eps_basic_by_fy).toBe('WRONG');
    expect(scoreDocument(answers, { revenue_by_fy: cell({ '2025': 6354.66, '2024': 4929.53 }) }, 'lakhs').revenue_by_fy).toBe('WRONG');
    expect(scoreDocument(answers, { revenue_by_fy: cell({ '2025': 6354.66, '2024': 4929.53, '2023': 1 }) }, 'millions').revenue_by_fy).toBe('WRONG');
  });

  it('scores a series with a year left out as missed, not wrong', () => {
    expect(scoreDocument(answers, { revenue_by_fy: cell({ '2025': 6354.66 }) }, 'millions').revenue_by_fy).toBe('MISSED');
    expect(scoreDocument(answers, {}, 'millions').revenue_by_fy).toBe('MISSED');
  });
});

describe('flattening amount answers', () => {
  it('turns an amount answer into its number and leaves a yearly series as it is', () => {
    const out = flattenAmounts({
      ofs_amount: { status: 'STATED', value: { value: 100, printed: '1,000', unit: 'lakh' } },
      revenue_by_fy: { status: 'STATED', value: { '2025': 6354.66 } },
    });
    expect(out.ofs_amount.value).toBe(100);
    expect(out.revenue_by_fy.value).toEqual({ '2025': 6354.66 });
  });
});

describe('a leg the document says does not exist', () => {
  const answers = (structure: string, field: string) => ({
    issue_structure: { status: 'STATED', value: structure },
    [field]: { status: 'NOT_PRINTED', value: null },
  });

  it('counts an amount of 0 as correct for the leg an entire offer of the other kind does not have', () => {
    expect(scoreDocument(answers('FRESH_ONLY', 'ofs_amount'), { ofs_amount: { value: 0 } }, 'millions').ofs_amount).toBe('CORRECT');
    expect(scoreDocument(answers('OFS_ONLY', 'fresh_issue_amount'), { fresh_issue_amount: { value: 0 } }, 'millions').fresh_issue_amount).toBe('CORRECT');
  });

  it('still rejects any other value, and 0 where that leg exists', () => {
    expect(scoreDocument(answers('FRESH_ONLY', 'ofs_amount'), { ofs_amount: { value: 12 } }, 'millions').ofs_amount).toBe('FALSE_POSITIVE');
    expect(scoreDocument(answers('FRESH_AND_OFS', 'ofs_amount'), { ofs_amount: { value: 0 } }, 'millions').ofs_amount).toBe('FALSE_POSITIVE');
    expect(scoreDocument(answers('OFS_ONLY', 'ofs_amount'), { ofs_amount: { value: 0 } }, 'millions').ofs_amount).toBe('FALSE_POSITIVE');
  });
});
