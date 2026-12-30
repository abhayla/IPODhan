// implements: requirement 1.16, detection (E-closed-job-wrong-close-unseen): a field marked as filled whose
// value is empty, refused or from a lower source than allowed is reported; nothing is changed.
import { describe, it, expect, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { reportWrongCloses, wrongCloseReason, type ClosedRowFacts } from '../../../src/scheduler/closed-ipo-wrong-close.js';

const ranks = ['NSE', 'BSE'];
const facts = (over: Partial<ClosedRowFacts>): ClosedRowFacts => ({ cause: null, chosenSource: 'BSE', ranks, answers: [], ...over });
const silent = { source: 'NSE', outcome: 'FAILED', cause: 'rank1:NSE:THROWN:ETIMEDOUT' };
const refused = { source: 'NSE', outcome: 'CHECK_FAILED', cause: 'rank1:NSE:VALIDATION_REFUSED:VALIDATION_RULE_FAILED:x (definitive)' };

describe('wrongCloseReason', () => {
  it.each([
    ['no stored value', facts({}), false, 'VALUE_EMPTY'],
    ['a source the field does not rank', facts({ chosenSource: 'CHITTORGARH' }), true, 'SOURCE_NOT_RANKED'],
    ['a better source that did not answer', facts({ answers: [silent] }), true, 'BETTER_SOURCE_DID_NOT_ANSWER'],
    ['the holder value was refused', facts({ chosenSource: 'NSE', answers: [refused] }), true, 'VALUE_REFUSED'],
    ['credited from a stored value below a refusal', facts({ cause: 'STORED_BY_WRITER:BSE', answers: [refused] }), true, 'VALUE_REFUSED'],
    ['rightly closed: the first source', facts({ chosenSource: 'NSE', answers: [{ ...silent, source: 'BSE' }] }), true, null],
    ['rightly closed: rank 2 written after a refused rank 1 (spec 5.3 rule 4)', facts({ answers: [refused] }), true, null],
    ['rightly closed: the better source prints nothing', facts({ answers: [{ source: 'NSE', outcome: 'NOT_PRINTED' }] }), true, null],
    ['rightly closed: an admin value', facts({ chosenSource: 'ADMIN' }), true, null],
  ] as const)('%s', (_name, row, hasValue, expected) => {
    expect(wrongCloseReason(row, hasValue)).toBe(expected);
  });
});

describe('reportWrongCloses', () => {
  it('reports the planted row by identity, not the rightly closed one, and only reads', async () => {
    const base = { ipo_id: 'i1', slug: 'slow-ipo', table_name: 'ipos', cause: null, rank1_source: 'NSE', rank2_source: 'BSE', rank3_source: null };
    const sent: string[] = [];
    const execute = vi.fn(async (q: any) => {
      sent.push(new PgDialect().sqlToQuery(q).sql);
      if (sent.length === 1) {
        return {
          rows: [
            { ...base, field_name: 'face_value', chosen_source: 'BSE', answers: null },
            { ...base, field_name: 'lot_size', chosen_source: 'NSE', answers: [] },
            { ...base, field_name: 'no_such_column', chosen_source: 'NSE', answers: [] },
          ],
        };
      }
      return { rows: [{ witnesses: [silent] }] };
    });
    const report = await reportWrongCloses({ execute }, { closedSince: '2026-12-22', columnValues: async () => [10] });
    expect(report).toMatchObject({ checked: 2, wrong: 1, rows: [{ slug: 'slow-ipo', field: 'ipos.face_value', reason: 'BETTER_SOURCE_DID_NOT_ANSWER' }] });
    expect(sent.every((s) => s.trim().startsWith('SELECT'))).toBe(true);
  });
});
