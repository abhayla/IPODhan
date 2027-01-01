import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const pass = vi.fn();
vi.mock('../../../src/services/chittorgarh-page-link.js', () => ({ runPageLinkPass: (...a: unknown[]) => pass(...a) }));

const dates = vi.fn();
vi.mock('../../../src/services/timetable-dates-pass.js', () => ({
  runTimetableDatesPass: (...a: unknown[]) => dates(...a),
  trackedProvenanceWriter: (by: string) => `writer:${by}`,
}));

const sized = vi.fn();
vi.mock('../../../src/services/issue-size-report82-pass.js', () => ({ runIssueSizePass: (...a: unknown[]) => sized(...a) }));

const banded = vi.fn();
vi.mock('../../../src/services/price-band-pass.js', () => ({ runPriceBandPass: (...a: unknown[]) => banded(...a) }));

const registrarFill = vi.fn();
vi.mock('../../../src/services/detail-registrar-fill.js', () => ({ runRegistrarFillPass: (...a: unknown[]) => registrarFill(...a) }));

const dateHeal = vi.fn();
const leadFill = vi.fn(async () => ({ blank: 0, fillable: 0, written: 0, writtenSlugs: [], unfilledSlugs: [], failed: 0, failedSlugs: [] }));
vi.mock('../../../src/services/lead-manager-report82-fill.js', () => ({ runLeadManagerFillPass: (...a: unknown[]) => leadFill(...a) }));
vi.mock('../../../src/services/document-lead-manager-correction.js', () => ({
  runDocumentLeadManagerCorrectionPass: async () => ({ corrected: [], olderWouldCorrect: [], differentFirm: [], failed: [] }),
}));
vi.mock('../../../src/services/date-sequence-heal.js', () => ({ runDateSequenceHeal: (...a: unknown[]) => dateHeal(...a) }));

let forceEmptyUnsafeSet = false;
vi.mock('../../../src/services/unsafe-link-slugs.js', async (importActual) => {
  const actual = await importActual<typeof import('../../../src/services/unsafe-link-slugs.js')>();
  return { ...actual, unsafeLinkSlugs: (c: Parameters<typeof actual.unsafeLinkSlugs>[0]) => (forceEmptyUnsafeSet ? new Set<string>() : actual.unsafeLinkSlugs(c)) };
});

import { runClosedRowReconcile, LINK_GUARDED_PASSES } from '../../../src/scheduler/closed-row-reconcile';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const records = Array.from({ length: 60 }, (_, i) => ({ Company: `<a href="/ipo/x-ipo/${i}/">X ${i} IPO</a>` }));
const linkResult = (over = {}) => ({ pages: 60, storedRows: 5, decisions: [], counts: { LINK: 1 }, linked: 1, linkedSlugs: ['a-ltd'], changedSinceRead: 0, failed: 0, failedSlugs: [], changes: [], missing: [], linkedChecks: [], ...over });
const datesResult = (over = {}) => ({ pages: 60, rows: 9, counts: { WRITE: 2 }, written: 1, writtenSlugs: ['a-ltd'], changedSinceRead: 0, failed: 0, failedSlugs: [], changes: [], ...over });
const sizeResult = (over = {}) => ({ rows: 7, counts: { WRITE: 1 }, written: 1, writtenSlugs: ['a-ltd'], held: 0, changedSinceRead: 0, failed: 0, failedSlugs: [], ...over });
const bandResult = (over = {}) => ({ rows: 7, counts: { FILL: 1 }, pagesRead: 2, written: 1, writtenSlugs: ['a-ltd'], changedSinceRead: 0, failed: 0, failedSlugs: [], readCapReached: false, unreadCandidates: 0, fetchFailed: 0, fetchFailedSlugs: [], fetchAborted: false, ...over });
const registrarResult = (over = {}) => ({ rows: 8, counts: { FILL: 2 }, pagesRead: 2, written: 2, writtenSlugs: ['a-ltd', 'b-ltd'], changedSinceRead: 0, failed: 0, failedSlugs: [], readCapReached: false, unreadCandidates: 0, fetchFailed: 0, fetchFailedSlugs: [], fetchAborted: false, ...over });
const healResult = (over = {}) => ({ rows: 40, counts: { COHERENT: 40 }, written: 0, writtenSlugs: [], changedSinceRead: 0, failed: 0, failedSlugs: [], ...over });
const deps = (over = {}) => ({ db: {} as never, redis: {}, fetchReport: async () => records, minReportRows: 50, today: '2026-12-13', fetchDetailHtml: async () => '', pageIsOwn: async () => true, pageGapMs: 0, logger, ...over });

describe('OD-187 closed-row reconcile step', () => {
  beforeEach(() => { pass.mockReset(); dates.mockReset(); sized.mockReset(); sized.mockResolvedValue(sizeResult()); banded.mockReset(); banded.mockResolvedValue(bandResult()); registrarFill.mockReset(); registrarFill.mockResolvedValue(registrarResult()); dateHeal.mockReset(); dateHeal.mockResolvedValue(healResult()); dates.mockResolvedValue(datesResult()); logger.info.mockReset(); logger.error.mockReset(); });

  it('runs the page link pass in apply mode on the list rows and reports the linked rows by slug', async () => {
    pass.mockResolvedValue(linkResult());
    const r = await runClosedRowReconcile(deps());
    expect(pass).toHaveBeenCalledTimes(1);
    expect(pass.mock.calls[0][0]).toMatchObject({ apply: true, records, boundBy: 'closed-row-reconcile' });
    expect(pass.mock.calls[0][0].onlyIpoIds).toBeUndefined();
    expect(r).toMatchObject({ success: true, errors: [], pageLink: { linked: 1, linkedSlugs: ['a-ltd'] } });
    expect(logger.info.mock.calls[0][0]).toMatchObject({ reportRows: 60, linkedSlugs: ['a-ltd'] });
  });

  it('the run record shows the chosen or held page score and the next one (requirement 3.8)', async () => {
    pass.mockImplementationOnce(async (d) => {
      const page = { pageId: '9' };
      d.onDecision({ row: { slug: 'new-ltd', openDate: '2026-12-10' }, verdict: 'SCORE_HELD', page, score: 7, nextScore: 3 });
      d.onDecision({ row: { slug: 'old-ltd', openDate: '2024-01-05' }, verdict: 'SCORE_HELD', page, score: 1, nextScore: 0 });
      return linkResult();
    });
    const r = await runClosedRowReconcile(deps());
    expect(r).toMatchObject({ pageLink: { linkScores: [{ slug: 'new-ltd', verdict: 'SCORE_HELD', pageId: '9', score: 7, next: 3 }] } });
  });

  it('judges nothing against a short read of the list', async () => {
    const r = await runClosedRowReconcile(deps({ fetchReport: async () => records.slice(0, 10) }));
    expect(pass).not.toHaveBeenCalled();
    expect(r.success).toBe(false);
    expect(r.errors[0]).toContain('10 rows (floor 50)');
  });

  it('fails the step and names the rows when a write threw, so the cadence stamp is withheld', async () => {
    pass.mockResolvedValue(linkResult({ linked: 0, linkedSlugs: [], failed: 2, failedSlugs: ['b-ltd', 'c-ltd'] }));
    const r = await runClosedRowReconcile(deps());
    expect(r.success).toBe(false);
    expect(r.errors).toEqual(['closed-row reconcile: page link write failed for b-ltd, c-ltd']);
  });

  it('a list read that throws fails the step with its cause (never a silent skip)', async () => {
    await expect(runClosedRowReconcile(deps({ fetchReport: async () => { throw new Error('HTTP 503'); } }))).rejects.toThrow('HTTP 503');
  });
});

describe('OD-187 closed-row reconcile, dates step (OD-183, OD-188)', () => {
  beforeEach(() => { pass.mockReset(); dates.mockReset(); sized.mockReset(); sized.mockResolvedValue(sizeResult()); logger.info.mockReset(); logger.error.mockReset(); pass.mockResolvedValue(linkResult()); });

  it('runs after the link step, in apply mode, as the job, with retired-website dates replaceable (owner 2026-12-13)', async () => {
    dates.mockResolvedValue(datesResult());
    const r = await runClosedRowReconcile(deps());
    expect(pass.mock.invocationCallOrder[0]).toBeLessThan(dates.mock.invocationCallOrder[0]);
    expect(dates.mock.calls[0][0]).toMatchObject({ apply: true, records, today: '2026-12-13', replaceRetiredWebsite: true, caller: 'closed-row-reconcile', writeProvenance: 'writer:closed-row-reconcile' });
    // OD-198 is the one-time tool's rule; the daily job never switches it on.
    expect(dates.mock.calls[0][0].replaceStaleOrUnsourced).toBeUndefined();
    expect(r).toMatchObject({ success: true, dates: { written: 1, writtenSlugs: ['a-ltd'] } });
    expect(logger.info.mock.calls.find((c) => c[1] === 'Closed-row reconcile: dates pass complete')).toEqual([expect.objectContaining({ writtenSlugs: ['a-ltd'], rows: 9 }), 'Closed-row reconcile: dates pass complete']);
  });

  it('a failed date write fails the step and names the rows', async () => {
    dates.mockResolvedValue(datesResult({ written: 0, writtenSlugs: [], failed: 1, failedSlugs: ['d-ltd'] }));
    const r = await runClosedRowReconcile(deps());
    expect(r.success).toBe(false);
    expect(r.errors).toEqual(['closed-row reconcile: date write failed for d-ltd']);
  });
});

describe('OD-187 closed-row reconcile, issue size step (OD-181)', () => {
  beforeEach(() => { pass.mockReset(); dates.mockReset(); sized.mockReset(); logger.info.mockReset(); logger.error.mockReset(); pass.mockResolvedValue(linkResult()); dates.mockResolvedValue(datesResult()); });

  it('runs after the dates step, as the job, CLOSED rows only unless the listed flag is on', async () => {
    sized.mockResolvedValue(sizeResult());
    const r = await runClosedRowReconcile(deps());
    expect(dates.mock.invocationCallOrder[0]).toBeLessThan(sized.mock.invocationCallOrder[0]);
    expect(sized.mock.calls[0][0]).toMatchObject({ apply: true, records, today: '2026-12-13', caller: 'closed-row-reconcile', includeListed: false });
    expect(r).toMatchObject({ success: true, issueSize: { written: 1, writtenSlugs: ['a-ltd'] } });
    await runClosedRowReconcile(deps({ recorrectListed: true }));
    expect(sized.mock.calls[1][0]).toMatchObject({ includeListed: true });
  });

  it('a failed issue size write fails the step and names the rows', async () => {
    sized.mockResolvedValue(sizeResult({ written: 0, writtenSlugs: [], failed: 1, failedSlugs: ['e-ltd'] }));
    const r = await runClosedRowReconcile(deps());
    expect(r.success).toBe(false);
    expect(r.errors).toEqual(['closed-row reconcile: issue size write failed for e-ltd']);
  });
});

describe('OD-187 closed-row reconcile wiring in the daily cycle', () => {
  const src = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src/index.ts'), 'utf8');
  const flags = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src/config/feature-flags.ts'), 'utf8');

  it('runs before the aggregator branch, on its own cadence key', () => {
    const step = src.indexOf("'aggregator:CHITTORGARH_CLOSED_ROW_RECONCILE'");
    const aggregators = src.indexOf('isChittorgarhListDue(now, chittorgarhListLastRun)');
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThan(aggregators);
    expect(src).toMatch(/if \(reconcileOk\) \{\s+await markCatchUpCadenceRan\(redis, CLOSED_ROW_RECONCILE_CADENCE_KEY[^\n]*\n\s+await clearAttemptGap\(redis, CLOSED_ROW_RECONCILE_JOB\)/);
  });

  it('is gated by its flag, which is off for production until the owner sets it (owner-gated-feature-flags)', () => {
    expect(flags).toMatch(/ENABLE_CLOSED_ROW_RECONCILE: slotAwareFlagDefault\('ENABLE_CLOSED_ROW_RECONCILE'\)/);
    const gate = src.indexOf('if (FEATURE_FLAGS.ENABLE_CLOSED_ROW_RECONCILE)');
    expect(gate).toBeGreaterThan(0);
    expect(src.indexOf("'aggregator:CHITTORGARH_CLOSED_ROW_RECONCILE'")).toBeGreaterThan(gate);
  });
  it('step 4 runs the price band pass in apply mode with the caller, the page reader and the flag, and reports it', async () => {
    pass.mockResolvedValue(linkResult());
    banded.mockReset(); banded.mockResolvedValue(bandResult()); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    const r = await runClosedRowReconcile(deps({ recorrectListed: true }));
    expect(banded).toHaveBeenCalledTimes(1);
    expect(banded.mock.calls[0][0]).toMatchObject({ apply: true, records, caller: 'closed-row-reconcile', includeListed: true, today: '2026-12-13' });
    expect(typeof banded.mock.calls[0][0].fetchDetailHtml).toBe('function');
    expect(r).toMatchObject({ success: true, priceBand: { written: 1, pagesRead: 2, writtenSlugs: ['a-ltd'] } });
  });

  it('a failed price band write fails the run by slug and review verdicts are collected for the log', async () => {
    pass.mockResolvedValue(linkResult());
    logger.info.mockReset(); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    banded.mockImplementation(async (d: { onDecision: (row: { slug: string }, v: { field: string; verdict: string; reference: number }) => void }) => {
      d.onDecision({ slug: 'b-ltd' }, { field: 'priceRangeMax', verdict: 'REVIEW_IMPLAUSIBLE', reference: 99 });
      return bandResult({ failed: 1, failedSlugs: ['b-ltd'] });
    });
    const r = await runClosedRowReconcile(deps());
    expect(r.success).toBe(false);
    expect(r.errors).toContain('closed-row reconcile: price band write failed for b-ltd');
    expect(JSON.stringify(logger.warn.mock.calls)).toContain('b-ltd:priceRangeMax:REVIEW_IMPLAUSIBLE:99');
  });
  it('E-band-xchg-3: a witness-kept NSE or BSE end is a review line, split by what the witness states', async () => {
    pass.mockResolvedValue(linkResult());
    logger.info.mockReset(); logger.warn.mockReset(); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    type Row = Record<string, unknown>;
    banded.mockImplementation(async (d: { onDecision: (row: Row, v: Row) => void }) => {
      const kept = (witness: { source: string; value: number }) => ({ field: 'priceRangeMax', verdict: 'KEEP_CREDIBLE_WITNESS', reason: 'r', reference: 305, witness });
      d.onDecision({ slug: 'a-ltd', priceRangeMax: 302, maxSource: 'NSE' }, kept({ source: 'DRHP', value: 302 }));
      d.onDecision({ slug: 'b-ltd', priceRangeMax: 302, maxSource: 'BSE' }, kept({ source: 'NSE', value: 300 }));
      d.onDecision({ slug: 'c-ltd', priceRangeMin: 280, minSource: 'NSE' }, { ...kept({ source: 'BSE', value: 279 }), field: 'priceRangeMin' });
      d.onDecision({ slug: 'd-ltd', priceRangeMax: 302, maxSource: 'CHITTORGARH' }, kept({ source: 'DRHP', value: 300 }));
      d.onDecision({ slug: 'e-ltd', priceRangeMax: null, maxSource: 'NSE' }, kept({ source: 'DRHP', value: 300 }));
      return bandResult();
    });
    await runClosedRowReconcile(deps());
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).toContain('a-ltd:priceRangeMax:EXCHANGE_END_WITNESS_CONFIRMS_STORED:305:DRHP=302');
    expect(logged).toContain('b-ltd:priceRangeMax:EXCHANGE_END_WITNESS_THIRD_FIGURE:305:NSE=300');
    expect(logged).toContain('c-ltd:priceRangeMin:EXCHANGE_END_WITNESS_THIRD_FIGURE:305:BSE=279');
    expect(logged).not.toContain('d-ltd');
    expect(logged).not.toContain('e-ltd');
  });
  it('a price band pass that stopped on failed page reads fails the run and names the slugs and the unread count', async () => {
    pass.mockResolvedValue(linkResult());
    logger.info.mockReset(); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    banded.mockReset(); banded.mockResolvedValue(bandResult({ fetchAborted: true, fetchFailed: 3, fetchFailedSlugs: ['a-ltd', 'b-ltd', 'c-ltd'], unreadCandidates: 40 }));
    const r = await runClosedRowReconcile(deps());
    expect(r.success).toBe(false);
    expect(r.errors.join(' ')).toContain('stopped after 3 failed page reads (a-ltd, b-ltd, c-ltd); 40 candidates unread');
  });
  it('announces every review verdict of every step once, by slug, and still reports success', async () => {
    logger.info.mockReset(); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    banded.mockReset(); banded.mockResolvedValue(bandResult());
    pass.mockImplementation(async (d: { onDecision: (x: { row: { slug: string }; verdict: string }) => void }) => {
      d.onDecision({ row: { slug: 'x-ltd' }, verdict: 'KEY_ON_ROW' });
      d.onDecision({ row: { slug: 'y-ltd' }, verdict: 'NO_NAME_MATCH' });
      return linkResult();
    });
    const notifyReview = vi.fn();
    const r = await runClosedRowReconcile(deps({ notifyReview }));
    expect(r.success).toBe(true);
    expect(r.review).toEqual(['x-ltd:pageLink:KEY_ON_ROW']);
    expect(notifyReview).toHaveBeenCalledTimes(1);
    expect(notifyReview.mock.calls[0][0]).toBe('Closed-row reconcile: 1 row need review');
    expect(notifyReview.mock.calls[0][1]).toContain('x-ltd:pageLink:KEY_ON_ROW');
  });
  it('says nothing when no verdict needs a person', async () => {
    pass.mockResolvedValue(linkResult());
    sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult()); banded.mockReset(); banded.mockResolvedValue(bandResult());
    const notifyReview = vi.fn();
    const r = await runClosedRowReconcile(deps({ notifyReview }));
    expect(r.review).toEqual([]);
    expect(notifyReview).not.toHaveBeenCalled();
  });

  it('names list pages that have no stored row: warn log by page id, a review item for each closed one', async () => {
    logger.warn.mockReset();
    pass.mockResolvedValue(linkResult({ missing: [
      { page: { pageId: '77', name: 'Zeta Ltd', url: 'u', openDate: '2026-01-01', closeDate: '2026-01-03' }, verdict: 'MISSING_CLOSED' },
      { page: { pageId: '78', name: 'Eta Ltd', url: 'u', openDate: '2027-01-01', closeDate: '2027-01-03' }, verdict: 'NOT_YET_CLOSED' },
    ] }));
    banded.mockResolvedValue(bandResult()); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    const notify = vi.fn();
    const r = await runClosedRowReconcile(deps({ notifyReview: notify }));
    expect(r.success).toBe(true);
    expect(r.review).toEqual([]);
    expect(r.missingPages).toEqual(['page-77']);
    const calls = (notify as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][2]).toMatch(/^closed-row-reconcile-missing:[0-9a-f]{16}$/);
    expect(calls[0][1]).toContain('77 Zeta Ltd');
    expect(JSON.stringify(logger.warn.mock.calls)).toContain('77:Zeta Ltd:MISSING_CLOSED');
    expect(pass.mock.calls.at(-1)?.[0]).toMatchObject({ today: '2026-12-13' });
  });
  it('creates the missing rows through the injected run only when closed list pages have no stored row', async () => {
    const create = vi.fn().mockResolvedValue({ iposProcessed: 2, iposFailed: 0, errors: [] });
    pass.mockResolvedValue(linkResult({ missing: [{ page: { pageId: '77', name: 'Zeta Ltd', url: 'u', openDate: '2026-01-01', closeDate: '2026-01-03' }, verdict: 'MISSING_CLOSED' }] }));
    banded.mockResolvedValue(bandResult()); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    const r = await runClosedRowReconcile(deps({ createMissingRows: create }));
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(['77']);
    expect(JSON.stringify(logger.info.mock.calls)).toContain('"pageIds":["77"]');
    expect(r).toMatchObject({ success: true, createdMissing: { iposProcessed: 2, iposFailed: 0 } });
    create.mockClear();
    pass.mockResolvedValue(linkResult({ missing: [] }));
    await runClosedRowReconcile(deps({ createMissingRows: create }));
    expect(create).not.toHaveBeenCalled();
  });
  it('creates the missing rows BEFORE the dates, issue size and price band steps read stored rows (a new row is filled in the same run)', async () => {
    const order: string[] = [];
    pass.mockResolvedValue(linkResult({ missing: [{ page: { pageId: '77', name: 'Zeta Ltd', url: 'u', openDate: '2026-01-01', closeDate: '2026-01-03' }, verdict: 'MISSING_CLOSED' }] }));
    dates.mockImplementation(async () => { order.push('dates'); return datesResult(); });
    sized.mockImplementation(async () => { order.push('size'); return sizeResult(); });
    banded.mockImplementation(async () => { order.push('band'); return bandResult(); });
    await runClosedRowReconcile(deps({ createMissingRows: async () => { order.push('create'); return { iposProcessed: 1, iposInserted: 1, iposFailed: 0, errors: [] }; } }));
    expect(order).toEqual(['create', 'dates', 'size', 'band']);
  });
  it('a stored link that disagrees with the list is named for review and never rewritten', async () => {
    const bad = { row: { slug: 'alpha' }, verdict: 'LINK_NAME_MISMATCH', reason: 'x', page: { pageId: '9' } };
    const ok = { row: { slug: 'beta' }, verdict: 'LINK_OK', reason: 'y' };
    pass.mockResolvedValue(linkResult({ linkedChecks: [bad, ok] }));
    banded.mockResolvedValue(bandResult()); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    const r = await runClosedRowReconcile(deps());
    expect(r.success).toBe(true);
    expect(r.review).toContain('alpha:pageLink:LINK_NAME_MISMATCH:page-9');
    expect(r.review?.join(' ')).not.toContain('beta');
  });
  it('OD-203: the dates step fills blanks, except for rows whose link may not be their own page (mismatch, shared, uncheckable)', async () => {
    const mk = (slug: string, verdict: string) => ({ row: { slug }, verdict, reason: 'x', page: { pageId: '9' } });
    pass.mockResolvedValue(linkResult({ linkedChecks: [mk('a', 'LINK_NAME_MISMATCH'), mk('b', 'LINK_PAGE_SHARED'), mk('c', 'NAME_UNCHECKABLE'), mk('d', 'LINK_OK'), mk('e', 'LINK_RENAMED')] }));
    banded.mockResolvedValue(bandResult()); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    await runClosedRowReconcile(deps());
    const skip = dates.mock.calls[dates.mock.calls.length - 1][0].blankFill.skipSlugs as Set<string>;
    expect([...skip].sort()).toEqual(['a', 'b', 'c']);
  });

  it('E1684: a LINK_NAMESAKE_WINDOW row is skipped by every step, named with its namesake page, and the derived set size agrees', async () => {
    const ns = { row: { slug: 'relaunch' }, verdict: 'LINK_NAMESAKE_WINDOW', reason: 'x', namesakePageIds: ['200'] };
    pass.mockResolvedValue(linkResult({ linkedChecks: [ns, { row: { slug: 'fine' }, verdict: 'LINK_OK', reason: 'x', page: { pageId: '9' } }] }));
    banded.mockResolvedValue(bandResult()); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    const r = await runClosedRowReconcile(deps());
    expect(r.review).toContain('relaunch:pageLink:LINK_NAMESAKE_WINDOW:page-200');
    expect([...(dates.mock.calls[dates.mock.calls.length - 1][0].skipSlugs as Set<string>)]).toEqual(['relaunch']);
    expect(r.errors?.join(' ') ?? '').not.toContain('unsafe-link set has');
  });

  describe('E1674: no step writes from a page whose link failed the check', () => {
    const mk = (slug: string, verdict: string) => ({ row: { slug }, verdict, reason: 'x', page: { pageId: '9' } });
    const checks = () => [mk('a', 'LINK_NAME_MISMATCH'), mk('b', 'LINK_PAGE_SHARED'), mk('c', 'NAME_UNCHECKABLE'), mk('d', 'LINK_OK'), mk('e', 'LINK_RENAMED'), mk('f', 'PAGE_NOT_IN_LIST')];
    const setup = () => { pass.mockResolvedValue(linkResult({ linkedChecks: checks() })); dates.mockResolvedValue(datesResult({ writtenSlugs: [] })); sized.mockResolvedValue(sizeResult({ writtenSlugs: [] })); banded.mockResolvedValue(bandResult({ writtenSlugs: [] })); registrarFill.mockResolvedValue(registrarResult({ writtenSlugs: [] })); };
    beforeEach(() => { forceEmptyUnsafeSet = false; logger.info.mockClear(); });
    afterEach(() => { sized.mockResolvedValue(sizeResult()); banded.mockResolvedValue(bandResult()); registrarFill.mockResolvedValue(registrarResult()); dates.mockResolvedValue(datesResult()); });

    it('gives the SAME set of three unsafe slugs to the dates, issue size, price band and registrar steps', async () => {
      setup();
      await runClosedRowReconcile(deps());
      const sets = [dates, sized, banded, registrarFill].map((m) => m.mock.calls[m.mock.calls.length - 1][0].skipSlugs as Set<string>);
      for (const set of sets) expect([...set].sort()).toEqual(['a', 'b', 'c']);
      expect(new Set(sets).size).toBe(1);
      expect(LINK_GUARDED_PASSES).toEqual(['dates', 'issueSize', 'priceBand', 'registrar', 'leadManagers']);
      expect(leadFill.mock.calls[leadFill.mock.calls.length - 1][0]).toMatchObject({ skipSlugs: sets[0], windowDays: 30 });
    });

    it('prints all six verdict counts and the skipped slugs in one log line', async () => {
      setup();
      await runClosedRowReconcile(deps());
      const line = logger.info.mock.calls.find((c) => c[1] === 'Closed-row reconcile: stored page link verdicts');
      expect(line?.[0]).toMatchObject({ verdictCounts: { LINK_OK: 1, LINK_RENAMED: 1, LINK_NAME_MISMATCH: 1, LINK_PAGE_SHARED: 1, NAME_UNCHECKABLE: 1, PAGE_NOT_IN_LIST: 1 }, unsafeLinkSkipped: 3 });
    });

    it('names a NAME_UNCHECKABLE row for review like the other two unsafe verdicts', async () => {
      setup();
      const r = await runClosedRowReconcile(deps());
      expect(r.review).toEqual(expect.arrayContaining(['a:pageLink:LINK_NAME_MISMATCH:page-9', 'b:pageLink:LINK_PAGE_SHARED:page-9', 'c:pageLink:NAME_UNCHECKABLE:page-9']));
    });

    it.each([['dates', 'a'], ['issueSize', 'b'], ['priceBand', 'c'], ['registrar', 'a']])('a write by the %s step on an unsafe slug fails the run and is announced on its own alert', async (stepName, slug) => {
      setup();
      const mocks = { dates, issueSize: sized, priceBand: banded, registrar: registrarFill } as const;
      const results = { dates: datesResult, issueSize: sizeResult, priceBand: bandResult, registrar: registrarResult } as const;
      (mocks[stepName as keyof typeof mocks] as ReturnType<typeof vi.fn>).mockResolvedValue((results[stepName as keyof typeof results] as (o: object) => object)({ writtenSlugs: [slug] }));
      const notify = vi.fn();
      const r = await runClosedRowReconcile(deps({ notifyReview: notify }));
      expect(r.success).toBe(false);
      expect(r.errors.join(' ')).toContain(`${stepName} wrote ${slug}`);
      const unsafeCall = notify.mock.calls.find((c) => String(c[2]).startsWith('closed-row-reconcile-unsafe-link:'));
      expect(unsafeCall?.[1]).toContain(`${slug}:${stepName}:UNSAFE_LINK_WRITE`);
    });

    it('fails closed when the set builder disagrees with the verdict counts: every linked row is skipped and the owner is told', async () => {
      setup();
      forceEmptyUnsafeSet = true;
      const notify = vi.fn();
      const r = await runClosedRowReconcile(deps({ notifyReview: notify }));
      const skip = dates.mock.calls[dates.mock.calls.length - 1][0].skipSlugs as Set<string>;
      expect([...skip].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
      expect(r.success).toBe(false);
      expect(r.errors.join(' ')).toContain('unsafe-link set has 0 rows but the verdict counts give 3');
      expect(notify.mock.calls.find((c) => String(c[2]).startsWith('closed-row-reconcile-unsafe-link:'))?.[1]).toContain('UNSAFE_SET_SIZE_MISMATCH');
    });

    it('a clean run sends no unsafe-link alert', async () => {
      setup();
      const notify = vi.fn();
      await runClosedRowReconcile(deps({ notifyReview: notify }));
      expect(notify.mock.calls.some((c) => String(c[2]).startsWith('closed-row-reconcile-unsafe-link:'))).toBe(false);
    });
  });

  it('OD-203: a blank the fill refused (admin-cleared, held, credible witness) is named for review; a stored date is not', async () => {
    pass.mockResolvedValue(linkResult());
    banded.mockResolvedValue(bandResult()); sized.mockResolvedValue(sizeResult());
    const field = (stored: string | null) => ({ stored, source: null, lineage: null, held: false });
    dates.mockImplementation(async (d: any) => {
      const row = { slug: 'x-ltd', status: 'CLOSED', dates: { openDate: field(null), closeDate: field('2025-11-25'), listingDate: field(null) } };
      d.onDecision(row, { field: 'openDate', verdict: 'KEEP_ADMIN', reason: 'r', reference: '2025-11-21' });
      d.onDecision(row, { field: 'closeDate', verdict: 'KEEP_HELD', reason: 'r', reference: '2025-11-26' });
      return datesResult();
    });
    const r = await runClosedRowReconcile(deps());
    expect(r.review).toContain('x-ltd:openDate:blank:KEEP_ADMIN');
    expect(r.review?.join(' ')).not.toContain('closeDate');
  });

  it('a failed or throwing create run fails the reconcile and says why', async () => {
    pass.mockResolvedValue(linkResult({ missing: [{ page: { pageId: '77', name: 'Zeta Ltd', url: 'u', openDate: '2026-01-01', closeDate: '2026-01-03' }, verdict: 'MISSING_CLOSED' }] }));
    banded.mockResolvedValue(bandResult()); sized.mockResolvedValue(sizeResult()); dates.mockResolvedValue(datesResult());
    const bad = await runClosedRowReconcile(deps({ createMissingRows: async () => { throw new Error('boom'); } }));
    expect(bad.success).toBe(false);
    expect(bad.errors.join(' ')).toContain('create-missing-rows run failed: boom');
    // A row that cannot be written is named for a person but does not fail the run (it would rerun every wake).
    const partial = await runClosedRowReconcile(deps({ createMissingRows: async () => ({ iposProcessed: 1, iposInserted: 0, iposFailed: 1, errors: ['x'] }) }));
    expect(partial.success).toBe(true);
    expect(partial.review).toContain('create-missing:failed:1');
    // More rows inserted than pages named is a defect and fails the run.
    const over = await runClosedRowReconcile(deps({ createMissingRows: async () => ({ iposInserted: 3, iposFailed: 0 }) }));
    expect(over.success).toBe(false);
    expect(over.errors.join(' ')).toContain('inserted 3 rows for 1 missing pages');
  });

  it('A17: runs the registrar fill in apply mode and reports it; an aborted read fails the run with the unread count', async () => {
    pass.mockResolvedValue(linkResult());
    const ok = await runClosedRowReconcile(deps());
    expect(registrarFill.mock.calls[0][0]).toMatchObject({ apply: true, caller: 'closed-row-reconcile' });
    expect(ok).toMatchObject({ success: true, registrar: { written: 2, writtenSlugs: ['a-ltd', 'b-ltd'] } });
    registrarFill.mockResolvedValue(registrarResult({ written: 0, writtenSlugs: [], fetchFailed: 3, fetchFailedSlugs: ['x', 'y', 'z'], fetchAborted: true, unreadCandidates: 4 }));
    const bad = await runClosedRowReconcile(deps());
    expect(bad.success).toBe(false);
    expect(bad.errors[0]).toContain('registrar pass stopped after 3 failed page reads (x, y, z); 4 candidates unread');
  });
});

describe('A12 / OD-238 step 6: stored date-sequence heal in the daily reconcile', () => {
  beforeEach(() => { pass.mockReset(); pass.mockResolvedValue(linkResult()); dates.mockReset(); dates.mockResolvedValue(datesResult()); sized.mockReset(); sized.mockResolvedValue(sizeResult()); banded.mockReset(); banded.mockResolvedValue(bandResult()); registrarFill.mockReset(); registrarFill.mockResolvedValue(registrarResult()); dateHeal.mockReset(); dateHeal.mockResolvedValue(healResult()); logger.info.mockReset(); logger.error.mockReset(); });

  it('runs after the dates pass in apply mode, and returns its counts', async () => {
    dateHeal.mockResolvedValue(healResult({ written: 1, writtenSlugs: ['ravita-engineering-services-ltd'], counts: { COHERENT: 39, NULL_ALLOTMENT: 1 } }));
    const r = await runClosedRowReconcile(deps());
    expect(dateHeal.mock.calls[0][0]).toMatchObject({ apply: true, caller: 'closed-row-reconcile' });
    expect(dateHeal.mock.invocationCallOrder[0]).toBeGreaterThan(dates.mock.invocationCallOrder[0]);
    expect(r.dateHeal).toMatchObject({ written: 1, writtenSlugs: ['ravita-engineering-services-ltd'] });
    expect(r.success).toBe(true);
  });
  it('names what it does not write, by slug and field, in the review list', async () => {
    dateHeal.mockImplementation(async (d: { onDecision: (row: { slug: string }, x: { verdict: string; changed: string[] }) => void }) => {
      d.onDecision({ slug: 'a-ltd' }, { verdict: 'REVIEW_OTHER_FIELD', changed: ['openDate', 'allotmentDate'] });
      d.onDecision({ slug: 'b-ltd' }, { verdict: 'NULL_ALLOTMENT', changed: ['allotmentDate'] });
      return healResult();
    });
    const r = await runClosedRowReconcile(deps());
    expect(r.review).toContain('a-ltd:dateSequence:REVIEW_OTHER_FIELD:openDate+allotmentDate');
    expect(r.review?.some((x) => x.startsWith('b-ltd:'))).toBe(false);
  });
  it('a failed write fails the run with the slug named', async () => {
    dateHeal.mockResolvedValue(healResult({ failed: 1, failedSlugs: ['c-ltd'] }));
    const r = await runClosedRowReconcile(deps());
    expect(r.success).toBe(false);
    expect(r.errors.join(' ')).toContain('date sequence heal failed for c-ltd');
  });
});
