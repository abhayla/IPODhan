import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { pickBlankCause, BLANK_CAUSE_FIELDS, type BlankCauseEvidence } from '../../../src/services/blank-cause.js';
import { STATED_ABSENCE_REASONS, NOTHING_TO_STATE_REASONS } from '../../../src/config/stated-absence-reasons.js';
// @ts-expect-error -- plain .mjs without types
import { FIELDS } from '../../../../scripts/lib/page-completeness.mjs';

const REASON = [...STATED_ABSENCE_REASONS].find((r) => !NOTHING_TO_STATE_REASONS.has(r))!;
const PE = BLANK_CAUSE_FIELDS.get('emp_disc')!;
const RISK = BLANK_CAUSE_FIELDS.get('risk_count')!;
const MCAP = BLANK_CAUSE_FIELDS.get('mcap')!;
const AFTER = '2026-12-28T00:00:00.000Z';
const BEFORE = '2026-12-01T00:00:00.000Z';

const rhp = (over: Partial<BlankCauseEvidence['documents'][number]> = {}) => ({
  id: 'd1',
  type: 'RHP',
  readByCurrentReader: true,
  readAt: AFTER,
  answers: {} as Record<string, { s: string; r?: string; p?: number }>,
  ...over,
});
const ev = (over: Partial<BlankCauseEvidence> = {}): BlankCauseEvidence => ({ documents: [rhp()], ...over });

describe('blank-cause registry', () => {
  it('holds the full 153-field list and every counted page field', () => {
    expect(BLANK_CAUSE_FIELDS.size).toBe(153);
    const page61 = new Set([...BLANK_CAUSE_FIELDS.values()].map((f) => f.page61));
    for (const f of FIELDS) expect(page61.has(f.key), f.key).toBe(true);
    for (const k of BLANK_CAUSE_FIELDS.keys()) expect(k.length, k).toBeLessThanOrEqual(60);
  });

  it('a field the page has no place for is NOT_SHOWN_BY_US whatever the documents say', () => {
    const field = BLANK_CAUSE_FIELDS.get('doc:credit rating')!;
    expect(pickBlankCause(field, ev()).cause).toBe('NOT_SHOWN_BY_US');
  });

  it('only names reader fields the reader emits, and inputs that exist', () => {
    const dir = join(__dirname, '../../../scripts');
    const py = readdirSync(dir).filter((n) => n.endsWith('.py')).map((n) => readFileSync(join(dir, n), 'utf8')).join('\n');
    for (const f of BLANK_CAUSE_FIELDS.values()) {
      for (const n of f.reader ?? []) expect(py.includes(`"${n}"`) || py.includes(`'${n}'`), `${f.key}: ${n}`).toBe(true);
      for (const i of f.inputs ?? []) expect(BLANK_CAUSE_FIELDS.has(i), `${f.key} input ${i}`).toBe(true);
    }
  });
});

describe('pickBlankCause', () => {
  it('rule or date proofs come before any document evidence', () => {
    expect(pickBlankCause(RISK, ev({ notApplicable: true, notAnnounced: true, documents: [] })).cause).toBe('NOT_APPLICABLE');
    expect(pickBlankCause(RISK, ev({ notAnnounced: true, documents: [] })).cause).toBe('NOT_ANNOUNCED_YET');
  });

  it('a printed statement of absence gives NOT_PRINTED with its page, unless another site shows a value', () => {
    const documents = [rhp({ answers: { risk_factors: { s: 'STATED_NOT_PRINTED', r: REASON, p: 4 } } })];
    expect(pickBlankCause(RISK, ev({ documents }))).toMatchObject({ cause: 'NOT_PRINTED', proof: { documentId: 'd1', page: 4 } });
    expect(pickBlankCause(RISK, ev({ documents, anotherSiteShows: true })).cause).toBe('UNKNOWN');
  });

  it('a printed "nothing to state" reason is NOT_APPLICABLE', () => {
    const documents = [rhp({ answers: { risk_factors: { s: 'STATED_NOT_PRINTED', r: 'not_ascertainable_loss' } } })];
    expect(pickBlankCause(RISK, ev({ documents })).cause).toBe('NOT_APPLICABLE');
  });

  it('an unreviewed absence reason is not proof', () => {
    const documents = [rhp({ answers: { risk_factors: { s: 'STATED_NOT_PRINTED', r: 'made_up_reason' } } })];
    expect(pickBlankCause(RISK, ev({ documents })).cause).toBe('UNKNOWN');
  });

  it('NO_DOCUMENT when no document that could carry it is stored', () => {
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ type: 'DRHP' })] })).cause).toBe('NO_DOCUMENT');
  });

  it('an unread document, or one read before answers were kept, is NOT_READ_YET', () => {
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ readByCurrentReader: false, answers: undefined })] })).cause).toBe('NOT_READ_YET');
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ readAt: BEFORE, answers: undefined })] })).cause).toBe('NOT_READ_YET');
  });

  it('read since answers were kept but none stored is UNKNOWN, so the alarm sees it', () => {
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ answers: undefined })] })).cause).toBe('UNKNOWN');
  });

  it.each([
    ['MISSED', 'READER_MISSED'],
    ['LOW_CONFIDENCE_OCR', 'READER_MISSED'],
    ['REFUSED', 'REFUSED'],
    ['VALUE', 'READ_NOT_PUBLISHED'],
  ])('reader answered %s -> %s', (s, cause) => {
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ answers: { risk_factors: { s } } })] })).cause).toBe(cause);
  });

  it('an open refusal row is REFUSED with the check named', () => {
    expect(pickBlankCause(RISK, ev({ refusal: { rule: 'R-1' } }))).toMatchObject({ cause: 'REFUSED', proof: { rule: 'R-1' } });
  });

  it('exchange and calculated fields name their own failure', () => {
    expect(pickBlankCause(PE, ev({ sourceAsked: true })).cause).toBe('SOURCE_NO_ANSWER');
    expect(pickBlankCause(MCAP, ev({ blankInputs: ['shares_post'] }))).toMatchObject({ cause: 'INPUT_MISSING', proof: { inputs: ['shares_post'] } });
    expect(pickBlankCause(MCAP, ev({ blankInputs: [] })).cause).toBe('UNKNOWN');
  });
});
