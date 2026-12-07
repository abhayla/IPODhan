import { describe, it, expect } from 'vitest';
import {
  planDiscoverySteps,
  planDocumentRunSteps,
  planExtractionSteps,
  planExtractionFailureSteps,
  planPersistSteps,
  planLifecycleSteps,
} from '../../../src/services/step-ledger-recorders.js';
import { isPipelineStepId } from '@ipodhan/shared';
import type { IpoRunResult } from '../../../src/services/document-discovery-runner.js';
import type { FilingExtraction, PersistFilingSummary } from '../../../src/services/filing-persister.js';

/**
 * S-02. These are the mappers that decide what the ledger SAYS a run did. If one
 * of them is wrong the ledger lies confidently, which is worse than the empty
 * ledger S-01 shipped — so every mapper is tested as a pure function, with no
 * database, no Redis and no network.
 */

const byId = (writes: { stepId: string }[]) => new Map(writes.map((w) => [w.stepId, w as never]));

describe('planDiscoverySteps — B and F from one upsertIPO', () => {
  const base = {
    source: 'NSE',
    created: true,
    fields: ['companyName', 'slug', 'issueSize'],
    offeringType: 'IPO',
    consolidated: false,
    fieldSourcesWritten: true,
    companyName: 'Rays Of Belief Ltd',
  };

  it('records B2 for an NSE write and B1 for a BSE write, never both', () => {
    expect(byId(planDiscoverySteps(base)).has('B2')).toBe(true);
    expect(byId(planDiscoverySteps(base)).has('B1')).toBe(false);
    const bse = byId(planDiscoverySteps({ ...base, source: 'BSE' }));
    expect(bse.has('B1')).toBe(true);
    expect(bse.has('B2')).toBe(false);
  });

  it('records B3..B7 on every write, and marks B6/B7 as insert vs update', () => {
    const created = byId(planDiscoverySteps(base));
    for (const id of ['B3', 'B4', 'B5', 'B6', 'B7']) {
      expect(created.get(id).status).toBe('DONE');
    }
    expect(created.get('B6').evidence).toEqual({ matched: 'new' });
    expect(created.get('B7').evidence).toEqual({ path: 'insert' });

    const updated = byId(planDiscoverySteps({ ...base, created: false }));
    expect(updated.get('B6').evidence).toEqual({ matched: 'existing' });
    expect(updated.get('B7').evidence).toEqual({ path: 'update' });
  });

  it('B4 is NOT_AVAILABLE_YET when the source supplied no offering type', () => {
    const w = byId(planDiscoverySteps({ ...base, offeringType: null }));
    expect(w.get('B4').status).toBe('NOT_AVAILABLE_YET');
  });

  it('maps aggregator sources to their F step', () => {
    expect(byId(planDiscoverySteps({ ...base, source: 'CHITTORGARH' })).has('F1')).toBe(true);
    expect(byId(planDiscoverySteps({ ...base, source: 'MONEYCONTROL' })).has('F2')).toBe(true);
    // OD-172: the retired GMP source no longer maps to an F step.
    expect(byId(planDiscoverySteps({ ...base, source: 'INVESTORGAIN_GMP' })).has('F3')).toBe(false);
  });

  it('claims F4/F5 ONLY when consolidation actually ran', () => {
    const noConsolidation = byId(planDiscoverySteps({ ...base, consolidated: false }));
    expect(noConsolidation.has('F4')).toBe(false);
    expect(noConsolidation.has('F5')).toBe(false);

    const consolidated = byId(
      planDiscoverySteps({
        ...base,
        consolidated: true,
        conflictsDetected: 2,
        conflictsBySeverity: { CRITICAL: 1, WARNING: 1 },
      })
    );
    expect(consolidated.get('F4').status).toBe('DONE');
    expect(consolidated.get('F5').evidence).toMatchObject({ conflictsDetected: 2 });
  });

  it('zero conflicts is a DONE F5 with count 0 — the comparison ran, it found nothing', () => {
    const w = byId(planDiscoverySteps({ ...base, consolidated: true, conflictsDetected: 0 }));
    expect(w.get('F5').status).toBe('DONE');
    expect(w.get('F5').evidence).toMatchObject({ conflictsDetected: 0 });
  });

  it('F6 reports the counted provenance rows when the caller counted them (opening-day check), else fields.length', () => {
    const counted = planDiscoverySteps({ ...base, fieldSourcesWritten: true, fieldSourcesCount: 2 }).find((w) => w.stepId === 'F6')!;
    expect(counted.evidence).toMatchObject({ fields: 2 });
    const uncounted = planDiscoverySteps({ ...base, fieldSourcesWritten: true }).find((w) => w.stepId === 'F6')!;
    expect(uncounted.evidence).toMatchObject({ fields: base.fields.length });
  });

  it('skips F6 when no provenance rows were written', () => {
    expect(byId(planDiscoverySteps({ ...base, fieldSourcesWritten: false })).has('F6')).toBe(false);
  });

  it('emits only ids that exist in the catalogue', () => {
    for (const w of planDiscoverySteps({ ...base, consolidated: true })) {
      expect(isPipelineStepId(w.stepId)).toBe(true);
    }
  });
});

function runResult(overrides: Partial<IpoRunResult> = {}): IpoRunResult {
  return {
    ipoId: 'ipo-1',
    companyName: 'Rays Of Belief Ltd',
    stage: 'OPEN',
    skipped: false,
    skipReason: '',
    due: [],
    found: [],
    notYetFiled: [],
    notFound: [],
    blocked: [],
    notApplicable: [],
    superseded: [],
    leadManagers: [],
    attempts: [],
    networkCalls: 0,
    ...overrides,
  } as IpoRunResult;
}

describe('planDocumentRunSteps — C, D, I3, I4 from the attempt log', () => {
  it('a rung that produced a document is DONE; one that answered with nothing is NOT_AVAILABLE_YET', () => {
    const w = byId(
      planDocumentRunSteps(
        runResult({
          networkCalls: 3,
          found: ['RHP'] as never,
          attempts: [
            { source: 'BSE', http: 200, ms: 10, outcome: 'downloaded (cover_check: ok)', sha256: 'a'.repeat(64) },
            { source: 'NSE', http: 200, ms: 10, outcome: 'no_pdf_on_detail_page' },
          ] as never,
        })
      )
    );
    expect(w.get('C1').status).toBe('DONE');
    expect(w.get('C2').status).toBe('NOT_AVAILABLE_YET');
  });

  it('a rung whose every attempt failed transport is FAILED, with the outcomes as the error', () => {
    const w = byId(
      planDocumentRunSteps(
        runResult({
          networkCalls: 1,
          attempts: [{ source: 'SEBI', http: 0, ms: 5, outcome: 'timeout:try1of3' }] as never,
        })
      )
    );
    expect(w.get('C3').status).toBe('FAILED');
    expect(w.get('C3').error).toContain('timeout');
  });

  it('writes NOTHING for a rung that was not tried this cycle — a DONE from an earlier cycle survives', () => {
    const w = byId(planDocumentRunSteps(runResult({ attempts: [] as never })));
    for (const id of ['C1', 'C2', 'C3', 'C4']) expect(w.has(id)).toBe(false);
  });

  it('D2 treats a non-PDF rejection as the guard WORKING, not as a failure', () => {
    const w = byId(
      planDocumentRunSteps(
        runResult({
          networkCalls: 1,
          attempts: [{ source: 'NSE', http: 200, ms: 4, outcome: 'rejected:html_body' }] as never,
        })
      )
    );
    expect(w.get('D2').status).toBe('DONE');
    expect(w.get('D2').evidence).toMatchObject({ rejected: 1 });
  });

  it('D3 fires on a sha256 dedup, D4 on a stored document', () => {
    const w = byId(
      planDocumentRunSteps(
        runResult({
          networkCalls: 2,
          found: ['PRICE_BAND_AD'] as never,
          attempts: [
            { source: 'BSE', http: 200, ms: 9, outcome: 'downloaded (cover_check: ok)', sha256: 'b'.repeat(64) },
            { source: 'NSE', http: 200, ms: 0, outcome: 'deduped_by_sha256_to:RHP', sha256: 'b'.repeat(64) },
          ] as never,
        })
      )
    );
    expect(w.get('D3').status).toBe('DONE');
    expect(w.get('D4').status).toBe('DONE');
    expect(w.get('D4').inputRef).toBe('b'.repeat(64));
  });

  it('D5 is claimed only on a genuine zero-call cycle', () => {
    expect(byId(planDocumentRunSteps(runResult({ networkCalls: 0 }))).has('D5')).toBe(true);
    expect(byId(planDocumentRunSteps(runResult({ networkCalls: 4 }))).has('D5')).toBe(false);
  });

  it('D5 is NOT claimed when the walk answered from responses reused this cycle (zero calls, real work)', () => {
    // B7 (#620): a SEBI walk served wholly from the per-cycle memo makes no
    // network call, but it DID look (and may have said not_listed). That is not
    // "nothing to fetch".
    const w = byId(
      planDocumentRunSteps(
        runResult({
          networkCalls: 0,
          attempts: [
            { source: 'SEBI', http: 200, ms: 0, outcome: 'reused:listing_rows:GET', url: 'https://www.sebi.gov.in/x' },
          ] as never,
        })
      )
    );
    expect(w.has('D5')).toBe(false);
  });

  it('never downgrades a DONE rung when a later cycle cannot reach the source', () => {
    const failingRun = runResult({
      networkCalls: 1,
      attempts: [{ source: 'BSE', http: 0, ms: 5, outcome: 'timeout:try1of3' }] as never,
    });

    // Without the existing map (the fallback), the FAILED is written.
    expect(byId(planDocumentRunSteps(failingRun)).get('C1').status).toBe('FAILED');

    // With it, a C1 that an earlier cycle earned is left alone: the document is
    // stored, so today's network weather is not evidence it was never found.
    const w = byId(planDocumentRunSteps(failingRun, { existing: { C1: { status: 'DONE' } } }));
    expect(w.has('C1')).toBe(false);
  });

  it('still UPGRADES to DONE over any earlier status', () => {
    const goodRun = runResult({
      networkCalls: 1,
      found: ['RHP'] as never,
      attempts: [
        { source: 'BSE', http: 200, ms: 8, outcome: 'downloaded (cover_check: ok)', sha256: 'a'.repeat(64) },
      ] as never,
    });
    const w = byId(planDocumentRunSteps(goodRun, { existing: { C1: { status: 'FAILED' }, D4: { status: 'DONE' } } }));
    expect(w.get('C1').status).toBe('DONE');
    expect(w.get('D4').status).toBe('DONE');
  });

  it('I3 on supersession, I4 only when the caller says the issue is withdrawn', () => {
    expect(byId(planDocumentRunSteps(runResult({ superseded: ['DRHP'] as never }))).has('I3')).toBe(true);
    expect(byId(planDocumentRunSteps(runResult())).has('I4')).toBe(false);
    expect(byId(planDocumentRunSteps(runResult(), { withdrawn: true })).has('I4')).toBe(true);
  });
});

function extraction(fields: Record<string, unknown>, status = 'OK'): FilingExtraction {
  return {
    doc_type: 'RHP',
    extraction_status: status,
    unit: 'MILLION',
    fiscal_years: [2024],
    fields: fields as never,
  };
}
const ok = (value: unknown) => ({ value, page: 1, check: { name: 'c', passed: true, detail: 'ok' } });
const nulled = (detail: string) => ({ value: null, page: null, check: { name: 'not_extractable', passed: true, detail } });
const failedCheck = () => ({ value: null, page: null, check: { name: 'c', passed: false, detail: 'check_failed: x' } });

describe('planExtractionSteps — E1..E10 and D6', () => {
  const opts = { docType: 'RHP', documentId: 'doc-1', sourceSha: 'c'.repeat(64), version: 'v1' };

  it('a section with at least one real value is DONE', () => {
    const w = byId(planExtractionSteps(extraction({ price_band_floor: ok(100), qib_pct: ok(50) }), opts));
    expect(w.get('E1').status).toBe('DONE');
    expect(w.get('E2').status).toBe('DONE');
  });

  it('a section present but entirely null is NOT_AVAILABLE_YET with the reasons, not DONE', () => {
    const w = byId(planExtractionSteps(extraction({ peer_companies: nulled('peer_comparison_table_not_in_document') }), opts));
    expect(w.get('E6').status).toBe('NOT_AVAILABLE_YET');
    expect(w.get('E6').evidence).toMatchObject({ fieldsWithValue: 0 });
  });

  // ---------------------------------------------------------------- item 8 s3a
  it('E6: a zero peer count carries the peer reader own reason, never a bare zero', () => {
    const w = byId(planExtractionSteps(extraction({
      peer_companies: nulled('peer_section_found_but_unreadable'),
    }), opts));
    expect(w.get('E6').evidence).toMatchObject({
      fieldsWithValue: 0,
      peerReason: 'peer_section_found_but_unreadable',
    });
  });

  it('E6: the peer reader never running at all is said in the same key', () => {
    // `tables_for_page` absent -> the extractor emits NO peer_companies field,
    // so the step falls to the does-not-carry branch. Six staging RHPs landed
    // here with zero peers and no recorded cause.
    const w = byId(planExtractionSteps(extraction({ price_band_floor: ok(100) }), opts));
    expect(w.get('E6').status).toBe('NOT_AVAILABLE_YET');
    expect(w.get('E6').evidence).toMatchObject({ peerReason: 'peer_reader_did_not_run' });
  });

  it('E6: a peer list that WAS read records no reason to explain away', () => {
    const w = byId(planExtractionSteps(extraction({ peer_companies: ok([{ name: 'X' }]) }), opts));
    expect(w.get('E6').status).toBe('DONE');
    expect('peerReason' in (w.get('E6').evidence as Record<string, unknown>)).toBe(false);
  });

  // ------------------------------------------------------------------ #771
  // The extractor names WHY it read no ratio (check.detail on a passed
  // not_extractable check), but E9 carried only FAILED checks, so the reason
  // never reached the ledger and `issuer_ratio_yield` saw a silent absence on
  // every prospectus-family document extracted since 2026-09-16.
  it('E9: a ratio the extractor could not read carries its named cause', () => {
    const w = byId(planExtractionSteps(extraction({
      current_ratio: nulled('ratio_row_not_in_note'),
      inventory_turnover: nulled('ratio_note_not_in_document'),
      quick_ratio: nulled('balance_sheet_inputs_absent:current_assets,inventories,current_liabilities'),
    }), opts));
    expect(w.get('E9').evidence).toMatchObject({
      ratioReasons: {
        current_ratio: 'ratio_row_not_in_note',
        inventory_turnover: 'ratio_note_not_in_document',
        quick_ratio: 'balance_sheet_inputs_absent:current_assets,inventories,current_liabilities',
      },
    });
    // The floor check greps the serialised evidence for exactly these tokens.
    expect(JSON.stringify(w.get('E9').evidence)).toMatch(
      /ratio_note_not_in_document|ratio_row_not_in_note|balance_sheet_inputs_absent/
    );
  });

  it('E9: the period a current ratio was read for reaches the ledger (#771 round 3)', () => {
    const ratioRead = { period: '2026-03-31', period_label: 'FY 25-26', latest_statement_period: '2026-03-31',
      basis: 'standalone', statement_basis: null, value: 1.54, current_ratio_line_pages: [] };
    const w = byId(planExtractionSteps(extraction({
      current_ratio: { value: 1.54, page: 441, check: { name: 'ratio_read_as_printed', passed: true, detail: 'as printed' }, ratio_read: ratioRead },
    }), opts));
    expect(w.get('E9').evidence).toMatchObject({ ratioRead: { current_ratio: ratioRead } });
  });

  it('E9: no ratio_read from the extractor means no ratioRead key', () => {
    const w = byId(planExtractionSteps(extraction({ current_ratio: nulled('ratio_row_not_in_note') }), opts));
    expect('ratioRead' in (w.get('E9').evidence as Record<string, unknown>)).toBe(false);
  });

  it('E9: a ratio that WAS read records no reason for it', () => {
    const w = byId(planExtractionSteps(extraction({
      current_ratio: { value: 1.54, page: 441, check: { name: 'ratio_read_as_printed', passed: true, detail: 'as printed: 1.54' } },
      quick_ratio: nulled('balance_sheet_inputs_absent:current_assets'),
    }), opts));
    const reasons = (w.get('E9').evidence as { ratioReasons: Record<string, string> }).ratioReasons;
    expect('current_ratio' in reasons).toBe(false);
    expect(reasons.quick_ratio).toBe('balance_sheet_inputs_absent:current_assets');
  });

  it('E9: a null ratio with no detail is said as such, never dropped', () => {
    const w = byId(planExtractionSteps(extraction({
      current_ratio: { value: null, page: null },
    }), opts));
    expect(w.get('E9').evidence).toMatchObject({
      ratioReasons: { current_ratio: 'ratio_null_without_reason' },
    });
  });

  it('E9: a document with no ratio fields at all (price-band ad) carries no ratioReasons', () => {
    const w = byId(planExtractionSteps(extraction({ price_band_floor: ok(100) }), opts));
    expect('ratioReasons' in (w.get('E9').evidence as Record<string, unknown>)).toBe(false);
  });

  it('a section this doc type does not carry at all is NOT_AVAILABLE_YET, never FAILED', () => {
    const w = byId(planExtractionSteps(extraction({ price_band_floor: ok(100) }), opts));
    expect(w.get('E8').status).toBe('NOT_AVAILABLE_YET');
    expect(w.get('E8').evidence).toMatchObject({ reason: 'RHP_does_not_carry_this_section' });
  });

  it('E3 picks up the *_by_fy financial series by suffix', () => {
    const w = byId(planExtractionSteps(extraction({ revenue_by_fy: ok([1, 2, 3]) }), opts));
    expect(w.get('E3').status).toBe('DONE');
  });

  it('E9 reports the arithmetic checks that failed', () => {
    const w = byId(planExtractionSteps(extraction({ price_band_floor: ok(100), shares_monotonic: failedCheck() }), opts));
    expect(w.get('E9').status).toBe('DONE');
    expect(w.get('E9').evidence).toMatchObject({ checksFailed: 1, failedFields: ['shares_monotonic'] });
  });

  it("W-133 MAJOR-3: E9 carries the extractor's own PARTIAL verdict as evidence, not just its checks", () => {
    const w = byId(planExtractionSteps(extraction({ price_band_floor: ok(100) }, 'PARTIAL'), opts));
    expect(w.get('E9').status).toBe('DONE');
    expect(w.get('E9').evidence).toMatchObject({ extractionStatus: 'PARTIAL' });
  });

  it('W-133 MAJOR-3: E9 carries OK too, so PARTIAL is visibly a change from the default', () => {
    const w = byId(planExtractionSteps(extraction({ price_band_floor: ok(100) }, 'OK'), opts));
    expect(w.get('E9').evidence).toMatchObject({ extractionStatus: 'OK' });
  });

  it('E10 counts unresolved [•] placeholders', () => {
    const w = byId(planExtractionSteps(extraction({ issue_price: nulled('not_priced_yet') }), opts));
    expect(w.get('E10').evidence).toMatchObject({ placeholderFields: 1, fields: ['issue_price'] });
  });

  it('D6 is DONE when the OCR route ran and FAILED when the document has no text layer', () => {
    expect(byId(planExtractionSteps(extraction({}, 'OK_OCR'), opts)).get('D6').status).toBe('DONE');
    expect(byId(planExtractionSteps(extraction({}, 'NEEDS_OCR'), opts)).get('D6').status).toBe('FAILED');
    expect(byId(planExtractionSteps(extraction({}, 'OK'), opts)).has('D6')).toBe(false);
  });

  // OD-55: an INCOMPLETE_PAGES document DID run the OCR route and was stopped
  // part-way. Before this, it matched neither branch above and wrote NO D6 row
  // at all — the ledger would have been silent about a document that is
  // missing pages, which is the exact failure mode this file's own header says
  // the ledger exists to remove. It is NOT DONE (the read is incomplete) and
  // NOT the NEEDS_OCR failure (OCR ran and recovered real pages): it is its
  // own outcome, and it carries the unread page numbers so the row says WHICH
  // pages are missing rather than that some are.
  //
  // NOT_AVAILABLE_YET, not a new 'PARTIAL': `ipo_step_status` (schema.ts) has
  // no PARTIAL member, so a PARTIAL row could not be stored at all — it would
  // pass a unit test and fail on insert in production. NOT_AVAILABLE_YET is
  // also the semantically right one: the pages are not available YET, they are
  // re-readable from the retained PDF (OD-32), and the repository's
  // `resolveAttemptsRule` deliberately leaves the attempt count alone for it,
  // so a ceiling trip does not burn the document's retry budget.
  it('D6 is NOT_AVAILABLE_YET with the unread page numbers when the ceiling stopped the OCR pass', () => {
    const ex = extraction({}, 'INCOMPLETE_PAGES') as FilingExtraction & {
      unread_pages?: Array<{ page: number; reason: string }>;
    };
    ex.unread_pages = [
      { page: 412, reason: 'ceiling_reached' },
      { page: 413, reason: 'ceiling_reached' },
    ];
    const row = byId(planExtractionSteps(ex, opts)).get('D6');
    expect(row.status).toBe('NOT_AVAILABLE_YET');
    expect(row.evidence).toMatchObject({
      extractionStatus: 'INCOMPLETE_PAGES',
      unreadPages: [412, 413],
    });
    // The reason travels with the row: a ceiling trip is worth re-reading from
    // the retained PDF, a malformed page is not, and the row is where a later
    // pass decides which it is looking at.
    expect(row.evidence.unreadReasons).toEqual(['ceiling_reached']);
  });

  it('the D6 unread row never reports a bare count instead of the page numbers', () => {
    const ex = extraction({}, 'INCOMPLETE_PAGES') as FilingExtraction & {
      unread_pages?: Array<{ page: number; reason: string }>;
    };
    ex.unread_pages = [{ page: 7, reason: 'malformed_page' }];
    const evidence = byId(planExtractionSteps(ex, opts)).get('D6').evidence;
    expect(evidence.unreadPages).toEqual([7]);
    // signal-ownership.md R1: identities, not a count. A row carrying only
    // `unreadPageCount` would be unactionable — nobody could re-read page 7.
    expect(evidence).not.toHaveProperty('unreadPageCount');
  });

  it('stamps every E row with the extractor version and the document sha', () => {
    for (const w of planExtractionSteps(extraction({ price_band_floor: ok(1) }), opts)) {
      expect(w.version).toBe('v1');
      expect(w.inputRef).toBe('c'.repeat(64));
    }
  });
});

describe('planExtractionFailureSteps — a failed extractor is loud, not silent', () => {
  it('marks every E step FAILED with the error and NO due time (#959: never on a timer)', () => {
    const writes = planExtractionFailureSteps('extractor exited 1: boom', { docType: 'RHP', version: 'v1' });
    expect(writes).toHaveLength(10);
    for (const w of writes) {
      expect(w.status).toBe('FAILED');
      expect(w.error).toContain('boom');
      expect(w.nextDueAt).toBeNull();
    }
  });
});

describe('planPersistSteps — G1..G5 project the persister summary', () => {
  const summary = (o: Partial<PersistFilingSummary> = {}): PersistFilingSummary => ({
    written: {},
    skipped_protected: [],
    skipped_cross_document_disagreement: [],
    skipped_failed_check: [],
    skipped_no_column: [],
    skipped_no_unit: [],
    skipped_unit_mismatch: [],
    ipos_fields: [],
    applied: true,
    ...o,
  });
  const opts = { docType: 'RHP', documentId: 'doc-1', sourceSha: null, version: 'v1' };

  it('G3 is NOT_AVAILABLE_YET when nothing reached ipos, DONE when something did', () => {
    expect(byId(planPersistSteps(summary(), opts)).get('G3').status).toBe('NOT_AVAILABLE_YET');
    expect(byId(planPersistSteps(summary({ ipos_fields: ['issueSize'] }), opts)).get('G3').status).toBe('DONE');
  });

  it('G4 is DONE only when a child table actually took rows', () => {
    expect(byId(planPersistSteps(summary({ written: { promoters: 0 } }), opts)).get('G4').status).toBe(
      'NOT_AVAILABLE_YET'
    );
    const w = byId(planPersistSteps(summary({ written: { promoters: 3, peer_companies: 5 } }), opts));
    expect(w.get('G4').status).toBe('DONE');
    expect(w.get('G4').evidence).toMatchObject({ written: { promoters: 3, peer_companies: 5 } });
  });

  it('G2 carries what the admin lock withheld — the audit trail for a protected field', () => {
    const w = byId(planPersistSteps(summary({ skipped_protected: ['ipos.issue_size'] }), opts));
    expect(w.get('G2').evidence).toMatchObject({ withheldByAdminLock: ['ipos.issue_size'] });
  });
});

describe('planLifecycleSteps — I1/I2 and DUE that never downgrades', () => {
  it('never overwrites a DONE step with DUE', () => {
    const w = byId(
      planLifecycleSteps({
        stage: 'OPEN',
        dueStepIds: ['H1', 'H4'],
        existing: { H1: { status: 'DONE' }, H4: { status: 'NOT_DUE' } },
      })
    );
    expect(w.has('H1')).toBe(false);
    expect(w.get('H4').status).toBe('DUE');
    expect(w.get('I2').evidence).toMatchObject({ dueSteps: ['H1', 'H4'], markedDue: ['H4'] });
  });

  it('re-dues a FAILED step only once its backoff has expired', () => {
    const now = new Date('2026-09-03T12:00:00Z');
    const later = new Date('2026-09-03T13:00:00Z');
    const earlier = new Date('2026-09-03T11:00:00Z');
    expect(
      byId(planLifecycleSteps({ stage: 'OPEN', dueStepIds: ['E3'], existing: { E3: { status: 'FAILED', nextDueAt: later } }, now })).has('E3')
    ).toBe(false);
    expect(
      byId(planLifecycleSteps({ stage: 'OPEN', dueStepIds: ['E3'], existing: { E3: { status: 'FAILED', nextDueAt: earlier } }, now })).get('E3').status
    ).toBe('DUE');
  });

  it('marks a step with no row at all DUE — initStepLedger has not run yet', () => {
    const w = byId(planLifecycleSteps({ stage: 'OPEN', dueStepIds: ['H4'], existing: {} }));
    expect(w.get('H4').status).toBe('DUE');
  });

  it('always records I1 and I2 as DONE with the derived stage', () => {
    const w = byId(planLifecycleSteps({ stage: 'CLOSED', dueStepIds: [] }));
    expect(w.get('I1').status).toBe('DONE');
    expect(w.get('I1').evidence).toEqual({ stage: 'CLOSED' });
    expect(w.get('I2').status).toBe('DONE');
  });
});
