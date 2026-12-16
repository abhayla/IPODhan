import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  decideOutageStamp,
  hasOutageVisitMarker,
  isProvableOutageChain,
  parseRungLabels,
  type OutageStampRow,
} from '../../../src/services/outage-stamp-decision.js';
import { resolveFinalOutcome } from '../../../src/services/document-discovery-runner.js';
import { listedRowDue, outageVisitMarker } from '../../../src/services/document-state-machine.js';
import { validateCutoff, parseArgs } from '../../../scripts/repair-outage-stamped-listed-rows.js';

const SERVED = new Date('2026-12-16T07:30:00Z');
const NOW = new Date('2026-12-16T12:00:00Z');
const before = new Date('2026-12-10T08:00:00Z');

const outageChain = (type = 'PROSPECTUS') => [
  { source: 'CHAIN', http: 0, ms: 0, outcome: `rungs[${type}]: EXCHANGES:failed -> SEBI:failed:http_error -> COMPANY:failed:no_page -> VERIFIER:failed:http_error` },
];
// NOT_FOUND escalation (W-28): the exchanges answered, nothing is filed yet; the chain says so.
const notFoundChain = (type = 'PROSPECTUS') => [
  { source: 'CHAIN', http: 0, ms: 0, outcome: `rungs[${type}]: EXCHANGES:no_link -> SEBI:not_listed -> COMPANY:no_link -> VERIFIER:no_new_link` },
];

function row(over: Partial<OutageStampRow> = {}): OutageStampRow {
  return {
    docType: 'PROSPECTUS',
    state: 'BLOCKED_ALL',
    attemptedAtStage: 'LISTED',
    lastAttempt: outageChain(),
    lastAttemptAt: before,
    ipoStatus: 'LISTED',
    isCandidate: true,
    hasCompletedDocument: false,
    ...over,
  };
}
const decide = (r: OutageStampRow) => decideOutageStamp(r, { servedSince: SERVED, now: NOW });

describe('E1688b: which LISTED rows an outage stamped before PR 1805', () => {
  it('clears a pre-fix row whose stored chain proves an all-sources outage', () => {
    expect(decide(row())).toEqual({ clear: true, reason: 'pre_fix_outage_stamp' });
  });

  it('the proof is the runner own rule: the chain resolves to all_sources_failed', () => {
    expect(resolveFinalOutcome('failed', false, null, 4)).toBe('all_sources_failed');
    expect(isProvableOutageChain(parseRungLabels(outageChain(), 'PROSPECTUS'))).toBe(true);
  });

  it('HOLDS a NOT_FOUND-escalated BLOCKED_ALL row (OD-226, OD-56: finished rows stay closed)', () => {
    expect(decide(row({ lastAttempt: notFoundChain() }))).toEqual({ clear: false, reason: 'not_found_escalation' });
  });

  it('CLEARS the second outage route: exchanges said no_link after close and a later source failed (H-2, review F1)', () => {
    const lastAttempt = [{ source: 'CHAIN', http: 0, ms: 0, outcome: 'rungs[PROSPECTUS]: EXCHANGES:no_link[due_after_close] -> SEBI:failed:budget -> COMPANY:no_link -> VERIFIER:no_new_link' }];
    // The runner itself calls this an outage: exchanges no_link, escalation failed, four rungs.
    expect(resolveFinalOutcome('no_link', false, 'failed', 4)).toBe('all_sources_failed');
    expect(decide(row({ lastAttempt }))).toEqual({ clear: true, reason: 'pre_fix_outage_stamp' });
  });

  it('CLEARS outage chains that carry SEBI search-step labels (review round 2: they are on every uncached SEBI search)', () => {
    const chains = [
      ['EXCHANGES:failed', 'SEBI:page1', 'SEBI:searched', 'SEBI:not_listed', 'COMPANY:no_link', 'VERIFIER:no_new_link'],
      ['EXCHANGES:failed', 'SEBI:page1:http_error:503', 'SEBI:failed:page1', 'COMPANY:failed:no_page', 'VERIFIER:failed:http_error'],
      ['EXCHANGES:no_link[due_after_close]', 'SEBI:page1', 'SEBI:searched', 'SEBI:failed:budget', 'COMPANY:no_link', 'VERIFIER:no_new_link'],
    ];
    for (const labels of chains) {
      const lastAttempt = [{ source: 'CHAIN', http: 0, ms: 0, outcome: `rungs[PROSPECTUS]: ${labels.join(' -> ')}` }];
      expect(decide(row({ lastAttempt })), labels.join(' > ')).toEqual({ clear: true, reason: 'pre_fix_outage_stamp' });
    }
    // The same search labels in front of a clean NOT_FOUND answer stay held.
    const notFound = [{ source: 'CHAIN', http: 0, ms: 0, outcome: 'rungs[PROSPECTUS]: EXCHANGES:no_link -> SEBI:page1 -> SEBI:searched -> SEBI:not_listed -> COMPANY:no_link -> VERIFIER:no_new_link' }];
    expect(decide(row({ lastAttempt: notFound })).reason).toBe('not_found_escalation');
  });

  it('HOLDS a chain with a found or refused rung, or a label shape it does not know', () => {
    for (const outcome of [
      'rungs[PROSPECTUS]: EXCHANGES:no_link -> SEBI:failed:budget -> COMPANY:found -> VERIFIER:no_new_link',
      'rungs[PROSPECTUS]: EXCHANGES:no_link -> SEBI:refused:other_ipo -> COMPANY:failed:no_page -> VERIFIER:no_new_link',
      'rungs[PROSPECTUS]: EXCHANGES:failed -> SEBI:mystery -> COMPANY:failed:no_page -> VERIFIER:failed:http_error',
    ]) {
      expect(decide(row({ lastAttempt: [{ source: 'CHAIN', http: 0, ms: 0, outcome }] })).clear).toBe(false);
    }
  });

  it('HOLDS an unreadable, empty, short or unknown-shape log', () => {
    for (const lastAttempt of [null, [], 'x', [{ source: 'CHAIN', outcome: 'rungs[PROSPECTUS]: EXCHANGES:failed' }], [{ source: 'CHAIN', outcome: 'rungs[PROSPECTUS]: WEIRD -> A -> B -> C' }]]) {
      expect(decide(row({ lastAttempt })).clear).toBe(false);
    }
  });

  it('HOLDS a row stamped by the fixed code on its third outage visit (no marker, but after the cutoff)', () => {
    const after = new Date('2026-12-16T09:00:00Z');
    expect(decide(row({ lastAttemptAt: after }))).toEqual({ clear: false, reason: 'last_attempt_after_cutoff' });
  });

  it('HOLDS rows that carry an outage_visit marker, completed documents, non-LISTED IPOs, non-candidates and other states', () => {
    const marked = [...outageChain(), { source: 'CHAIN', http: 0, ms: 0, outcome: outageVisitMarker('LISTED', 1) }];
    expect(hasOutageVisitMarker(marked)).toBe(true);
    expect(decide(row({ lastAttempt: marked })).reason).toBe('outage_marker_present');
    expect(decide(row({ hasCompletedDocument: true })).reason).toBe('has_completed_document');
    expect(decide(row({ ipoStatus: 'CLOSED' })).reason).toBe('ipo_not_listed');
    expect(decide(row({ isCandidate: false })).reason).toBe('not_candidate');
    expect(decide(row({ state: 'FOUND' })).reason).toBe('not_blocked_all');
    expect(decide(row({ attemptedAtStage: 'OPEN' })).reason).toBe('not_stamped_listed');
    expect(decide(row({ lastAttemptAt: new Date(NOW.getTime() - 10 * 60_000) })).reason).toBe('last_attempt_after_cutoff');
  });

  it('a cleared row becomes due again through the real listedRowDue once the stage stamp is gone', () => {
    expect(listedRowDue({ attemptedAtStage: 'LISTED', lastAttemptAt: before }, null)).toBe(false);
    expect(listedRowDue({ attemptedAtStage: null, lastAttemptAt: before }, null)).toBe(true);
  });
});

describe('E1688b: the cutoff and the build step', () => {
  it('refuses a missing, unreadable or future cutoff, or one later than the earliest marker row', () => {
    expect(validateCutoff(null, NOW, null).ok).toBe(false);
    expect(validateCutoff('nope', NOW, null).ok).toBe(false);
    expect(validateCutoff('2027-01-01T00:00:00Z', NOW, null).ok).toBe(false);
    expect(validateCutoff('2026-12-16T09:00:00Z', NOW, new Date('2026-12-16T08:00:00Z')).ok).toBe(false);
    expect(validateCutoff('2026-12-16T07:30:00Z', NOW, new Date('2026-12-16T08:00:00Z')).ok).toBe(true);
  });

  it('step 1 is dry run only: the tool refuses --apply in code and issues no write statement', () => {
    const src = readFileSync(path.resolve(__dirname, '../../../scripts/repair-outage-stamped-listed-rows.ts'), 'utf8');
    expect(src).toContain('--apply is disabled in this build');
    expect(src).not.toMatch(/\bUPDATE\s+document_fetch_state/i);
    expect(src).not.toMatch(/\bINSERT\s+INTO\b|\bDELETE\s+FROM\b/i);
  });
});

describe('E1688b W8: --print-rungs', () => {
  it('is off by default, parsed, and capped at 10', () => {
    expect(parseArgs([]).printRungs).toBe(0);
    expect(parseArgs(['--print-rungs', '3']).printRungs).toBe(3);
    expect(parseArgs(['--print-rungs', '99']).printRungs).toBe(10);
    expect(parseArgs(['--print-rungs', 'x']).printRungs).toBe(0);
  });
  it('never enables a write: apply stays refused', () => {
    expect(parseArgs(['--print-rungs', '3']).apply).toBe(false);
  });
});
