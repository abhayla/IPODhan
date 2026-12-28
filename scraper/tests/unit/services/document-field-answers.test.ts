import { describe, it, expect } from 'vitest';
import { fieldAnswersFromExtraction } from '../../../src/services/document-field-answers.js';

/** OD-358: every answer state the reader gives is kept, with its reason, not only the values. */
describe('fieldAnswersFromExtraction', () => {
  it('keeps each field with its state, and the reason and page when it gave no value', () => {
    const answers = fieldAnswersFromExtraction({
      fields: {
        price_band_floor: { value: 100, page: 0, state: 'VALUE', check: { passed: true, detail: 'ok' } },
        borrowings: { value: null, page: null, state: 'MISSED', check: { passed: true, detail: 'borrowings_not_in_document' } },
        nav: { value: null, state: 'REFUSED', refused_page: 88, check: { passed: false, detail: 'check_failed: out of range' } },
        qib: { value: null, page: 3, state: 'STATED_NOT_PRINTED', check: { passed: true, detail: 'category_counts_printed_blank' } },
        ocr: { value: null, state: 'LOW_CONFIDENCE_OCR' },
      },
    });

    expect(answers).toEqual({
      price_band_floor: { s: 'VALUE', p: 1 },
      borrowings: { s: 'MISSED', r: 'borrowings_not_in_document' },
      nav: { s: 'REFUSED', r: 'check_failed: out of range', p: 89 },
      qib: { s: 'STATED_NOT_PRINTED', r: 'category_counts_printed_blank', p: 4 },
      ocr: { s: 'LOW_CONFIDENCE_OCR' },
    });
  });

  it('skips a record that carries no answer state and cuts a long reason', () => {
    const answers = fieldAnswersFromExtraction({
      fields: { old: { value: 1 }, long: { value: null, state: 'MISSED', check: { detail: 'x'.repeat(900) } } },
    });

    expect(Object.keys(answers ?? {})).toEqual(['long']);
    expect(answers?.long.r).toHaveLength(300);
  });

  it('is null when the read answered nothing, so no empty record replaces a real one', () => {
    expect(fieldAnswersFromExtraction({})).toBeNull();
    expect(fieldAnswersFromExtraction({ fields: {} })).toBeNull();
  });
});
