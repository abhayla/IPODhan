import { describe, it, expect } from 'vitest';
// @ts-expect-error plain ESM module shared with the CLI runner
import { valuesMatch, scoreDocument, aggregate, gate, readerAmountInMillions } from '../../doc-readers/doc-score.mjs';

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
