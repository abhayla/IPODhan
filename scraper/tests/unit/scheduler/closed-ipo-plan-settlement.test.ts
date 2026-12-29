/**
 * Review round 4 (M-2): the stored + unsettled plan-row read behind the closed-IPO
 * job's DONE rule lives in ONE module. These drive that module; the integration
 * test runs the same function against ipodhan_test.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  FIELD_PLAN_TERMINAL_STATES,
  heldRowClose,
  type HeldPlanRow,
  readPlanSettlement,
  summarisePlanSettlement,
  unsettledPlanStatePredicate,
} from '../../../src/scheduler/closed-ipo-plan-settlement.js';
import { columnProvenance } from '../../../src/services/field-plan-walk-stored-values.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..', '..');

describe('closed-ipo-plan-settlement (round 4 M-2)', () => {
  it('the terminal list is exactly the repository TERMINAL_STATES: SUPPLIED, NOT_PRINTED, EXHAUSTED', () => {
    expect([...FIELD_PLAN_TERMINAL_STATES]).toEqual(['SUPPLIED', 'NOT_PRINTED', 'EXHAUSTED']);
  });

  it('the predicate is NOT IN the terminal list (bound), never an IN-list of open states', () => {
    const q = new PgDialect().sqlToQuery(unsettledPlanStatePredicate(sql.raw('p.state')));
    expect(q.sql).toBe('p.state::text NOT IN ($1, $2, $3)');
    expect(q.params).toEqual([...FIELD_PLAN_TERMINAL_STATES]);
  });

  it('summarises stored and unsettled per state; an unknown state counts as unsettled when the DB says so', () => {
    const s = summarisePlanSettlement([
      { state: 'SUPPLIED', unsettled: false, n: '30' },
      { state: 'PENDING', unsettled: true, n: 5 },
      { state: 'SOME_NEW_STATE', unsettled: true, n: '2' },
    ]);
    expect(s).toEqual({ stored: 37, unsettled: 7, unsettledByState: { PENDING: 5, SOME_NEW_STATE: 2 } });
  });

  it('0 stored rows reads as stored 0 (the M-1 shape), not as "all settled" alone', () => {
    expect(summarisePlanSettlement([])).toEqual({ stored: 0, unsettled: 0, unsettledByState: {} });
  });

  it('readPlanSettlement runs ONE grouped query over ipo_field_plan for the IPO, with the shared predicate', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [{ state: 'NOT_AVAILABLE_YET', unsettled: true, n: 4 }] });
    const s = await readPlanSettlement({ execute }, 'ipo-1');
    expect(s).toEqual({ stored: 4, unsettled: 4, unsettledByState: { NOT_AVAILABLE_YET: 4 } });
    const q = new PgDialect().sqlToQuery(execute.mock.calls[0][0]);
    expect(q.sql).toMatch(/FROM ipo_field_plan p/);
    expect(q.sql).toMatch(/p\.state::text NOT IN \(\$1, \$2, \$3\) AS unsettled/);
    expect(q.sql).toMatch(/GROUP BY p\.state/);
    expect(q.params).toEqual([...FIELD_PLAN_TERMINAL_STATES, 'ipo-1']);
  });

  it('parity: no copy of the literal list survives in the job wiring, the repair tool or the integration test', () => {
    for (const rel of [
      'scraper/src/index.ts',
      'scraper/scripts/repair-closed-ipo-false-done.ts',
      'scraper/tests/integration/closed-ipo-job-plan-then-walk.integration.test.ts',
    ]) {
      const text = readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(text, rel).not.toMatch(/'PENDING', 'NOT_AVAILABLE_YET', 'CHECK_FAILED'/);
      expect(text, rel).not.toMatch(/NOT IN \('SUPPLIED', 'NOT_PRINTED', 'EXHAUSTED'\)/);
    }
  });

  it('parity: the detection floor (plain Node, cannot import TS) spells the SAME terminal list', () => {
    const text = readFileSync(path.join(repoRoot, 'scripts', 'audit-detection-floor.mjs'), 'utf8');
    const literal = `NOT IN (${FIELD_PLAN_TERMINAL_STATES.map((s) => `'${s}'`).join(', ')})`;
    expect(text).toContain(`p.state::text ${literal}`);
  });
});

describe('heldRowClose: does a held value close an open row of a closed IPO (requirement 1.16)', () => {
  const held = { present: true, source: 'DOC' };
  const row = (over: Partial<HeldPlanRow>): HeldPlanRow => ({
    state: 'CHECK_FAILED',
    reasonCode: 'COVERAGE_GAP',
    cause: '[gap-key:a|b] rank1:DOC:CHECK_FAILED:no documentType in manifest for this field [gap:NO_DOCUMENT_TYPE]',
    ranks: ['DOC', 'CHITTORGARH', null],
    ...over,
  });

  // The four exits that left 402 rows open on 13 IPOs (29 Dec 2026), with their stored cause shapes.
  it.each([
    ['a parked structural gap', row({})],
    ['a refused write', row({ cause: '[gap-key:a|b] rank2:CHITTORGARH:WRITE_REFUSED:DOCUMENT_ONLY_FIELD [gap:WRITER_CANNOT_ACCEPT]', answers: [{ source: 'DOC', outcome: 'NOT_PRINTED' }] })],
    ['a lost priority comparison', row({ reasonCode: 'LOST_TO_HIGHER_PRIORITY', cause: 'consolidator kept CHITTORGARH value "x" over NSE "x"' })],
    ['a write with no field result', row({ reasonCode: 'FAILED_VALIDATION', cause: 'no field result returned' })],
    ['a lower source saying not yet', row({ state: 'NOT_AVAILABLE_YET', reasonCode: 'NOT_PUBLISHED_YET', cause: 'rank2:CHITTORGARH:NOT_AVAILABLE_YET' })],
    ['a refused value from a source below the holder', row({ reasonCode: 'FAILED_VALIDATION', cause: '[gap-key:a|b] rank2:CHITTORGARH:VALIDATION_REFUSED:out of range [refused:0123456789ab]' })],
  ])('closes it after %s', (_name, r) => {
    expect(heldRowClose(r, held)).toEqual({ source: 'DOC', rank: 1 });
  });

  it.each([
    ['nothing is stored', row({}), { present: false, source: null }],
    ['the field does not rank the source that stored it', row({}), { present: true, source: 'NSE' }],
    ['a rank timed out', row({ reasonCode: null, cause: 'rank1:DOC:THROWN:timeout' }), held],
    ['a value was refused', row({ reasonCode: 'FAILED_VALIDATION', cause: 'rank1:DOC:VALIDATION_REFUSED:out of range [refused:0123456789ab]' }), held],
    // recordAllRefused parks under the same gap-key prefix as a structural gap.
    ['the refused value of rank 1 is parked under a gap key', row({ reasonCode: 'FAILED_VALIDATION', cause: '[gap-key:a|b] rank1:DOC:VALIDATION_REFUSED:out of range [refused:0123456789ab]' }), held],
    ['a source above the holder was refused', row({ reasonCode: 'FAILED_VALIDATION', cause: '[gap-key:a|b] rank1:DOC:VALIDATION_REFUSED:out of range' }), { present: true, source: 'CHITTORGARH' }],
    ['a lost priority comparison follows a rank 1 refusal', row({ reasonCode: 'LOST_TO_HIGHER_PRIORITY', cause: 'rank1:DOC:VALIDATION_REFUSED:out of range (unchanged since refused; not re-written) [refused:0123456789ab]; consolidator kept CHITTORGARH value' }), { present: true, source: 'CHITTORGARH' }],
    ['a provisional source above the holder was refused', row({ cause: '[gap-key:a|b] provisional-rank1:DOC:VALIDATION_REFUSED:out of range' }), { present: true, source: 'CHITTORGARH' }],
    ['a higher source says not yet', row({ state: 'NOT_AVAILABLE_YET', cause: 'rank1:DOC:NOT_AVAILABLE_YET' }), { present: true, source: 'CHITTORGARH' }],
    ['the row is still pending', row({ state: 'PENDING' }), held],
    ['a refused row carrying a held-read stamp', row({ reasonCode: 'FAILED_VALIDATION', cause: '[held-read:k] [gap-key:a|b] rank1:DOC:VALIDATION_REFUSED:out of range' }), held],
    // Rows written before the walk carried its refusals onto this cause: only `answers` can tell.
    ['a refused write whose answers show a rank 1 refusal', row({ cause: '[gap-key:a|b] rank2:CHITTORGARH:WRITE_REFUSED:DOCUMENT_ONLY_FIELD', answers: [{ source: 'DOC', outcome: 'CHECK_FAILED', cause: 'rank1:DOC:VALIDATION_REFUSED:out of range' }] }), held],
    ['a refused write with no recorded answers', row({ cause: '[gap-key:a|b] rank2:CHITTORGARH:WRITE_REFUSED:DOCUMENT_ONLY_FIELD', answers: null }), held],
    ['a refused write with no answer from the holder rank or above', row({ cause: '[gap-key:a|b] rank2:CHITTORGARH:WRITE_REFUSED:DOCUMENT_ONLY_FIELD', answers: [{ source: 'CHITTORGARH', outcome: 'CHECK_FAILED' }] }), held],
    ['a recorded answer has an outcome this rule does not know', row({ answers: [{ source: 'DOC', outcome: 'SOMETHING_NEW' }] }), held],
    ['a cause names a failure kind this rule does not know', row({ cause: '[gap-key:a|b] rank1:DOC:SOMETHING_NEW:text' }), held],
    // W5: the number in an old cause is the rank of that day; the source name is what counts.
    ['a refusing source has since moved above the holder', row({ reasonCode: 'FAILED_VALIDATION', cause: '[gap-key:a|b] rank3:BSE:VALIDATION_REFUSED:out of range', ranks: ['BSE', 'CHITTORGARH', 'DOC'] }), { present: true, source: 'CHITTORGARH' }],
  ])('leaves it open when %s', (_name, r, stored) => {
    expect(heldRowClose(r, stored)).toBeNull();
  });
});

describe('columnProvenance: a row table records its document on the whole-row record', () => {
  const at = '2026-12-26T15:07:46Z';
  const column = { fieldName: 'freshSharesAtCap', rowKey: 'PROSPECTUS', source: 'DRHP', dataLineage: null, updatedAt: at };
  const whole = (over: object) => ({ fieldName: 'PROSPECTUS', rowKey: '', source: 'DRHP', dataLineage: { documentId: 'd1' }, updatedAt: at, ...over });

  it.each([
    ['ipo_valuation', 'PROSPECTUS'],
    ['ipo_intermediaries', 'rows'],
  ])('%s: borrows the document id of the same write', (_table, fieldName) => {
    expect(columnProvenance([column, whole({ fieldName })], 'freshSharesAtCap')).toEqual([{ source: 'DRHP', documentId: 'd1' }]);
  });

  it('borrows nothing from a record of another write, another row, or a website', () => {
    for (const other of [whole({ updatedAt: '2026-12-27T15:07:46Z' }), whole({ fieldName: 'PRICE_BAND_AD' }), whole({ source: 'CHITTORGARH' })]) {
      expect(columnProvenance([column, other], 'freshSharesAtCap')).toEqual([{ source: 'DRHP', documentId: null }]);
    }
  });
});
