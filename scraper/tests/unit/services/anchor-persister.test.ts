/**
 * T-434 W-51 — anchor allocation report persistence.
 *
 * The fixture is the DEEPA anchor report as the parser reads it: 15 investors,
 * 7,791,789 shares, Rs 137.91 Cr, names OCR-garbled, category Unknown except
 * three mutual funds. The gates are arithmetic — the rows must reconcile with
 * the printed totals — because the numbers are the only part of a scanned
 * report that can be checked at all.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../src/services/data-persister.js', () => ({
  createAnchorInvestors: vi.fn(async () => 'anchor-row-id'),
}));

import {
  persistAnchorReport,
  runAnchorChecks,
  isLowConfidenceName,
  type AnchorPersisterDeps,
} from '../../../src/services/anchor-persister';
import type { AnchorInvestorData } from '../../../src/scrapers/anchor-investors-scraper';

const IPO_ID = '0b7e81cd-3426-4376-9bc8-1b3b07fa9a93';
const COMPANY = 'Deepa Jewellers Limited';

const BID = new Date(Date.UTC(2026, 7, 31));
const LOCK50 = new Date(Date.UTC(2026, 8, 30));
const LOCKREST = new Date(Date.UTC(2026, 10, 29));

/**
 * 15 rows summing EXACTLY to 7,791,789 shares and 137.9147 Cr. Three carry real
 * mutual-fund names and three are the OCR shrapnel the parser actually returns
 * - 3 of 15 (20%), deliberately UNDER the W-81 `NAME_QUALITY_FLOOR`, so this
 * fixture exercises the tolerated-stray-row path. The gate itself (a read where
 * most names are shrapnel) has its own describe block below.
 */
function deepaAnchorFixture(): AnchorInvestorData {
  // Shares sum EXACTLY to the printed 7,791,789; each amount is the row's
  // shares at the Rs 177 cap, in crore (shares * 177 / 1e7).
  const rows = [
    { name: 'ICICI Prudential Mutual Fund', type: 'Mutual Fund', shares: 700000, amount: 12.39 },
    { name: 'SBI Mutual Fund', type: 'Mutual Fund', shares: 600000, amount: 10.62 },
    { name: 'HDFC Mutual Fund', type: 'Mutual Fund', shares: 400000, amount: 7.08 },
    { name: 'Aq u1la G1oba1 Fund L td', type: 'Unknown', shares: 700000, amount: 12.39 },
    { name: 'M0rgan V3ntures PCC', type: 'Unknown', shares: 650000, amount: 11.505 },
    { name: 'Saint Capital Partners', type: 'Unknown', shares: 600000, amount: 10.62 },
    { name: 'Nexus Opportunities', type: 'Unknown', shares: 550000, amount: 9.735 },
    { name: 'Bright$tone Invest', type: 'Unknown', shares: 500000, amount: 8.85 },
    { name: 'Vantage Asset Co', type: 'Unknown', shares: 480000, amount: 8.496 },
    { name: 'Orion Value Fund', type: 'Unknown', shares: 450000, amount: 7.965 },
    { name: 'Ke y st one Alpha', type: 'Unknown', shares: 420000, amount: 7.434 },
    { name: 'Ridgeline Partners', type: 'Unknown', shares: 400000, amount: 7.08 },
    { name: 'Sum mit Cap Ltd', type: 'Unknown', shares: 380000, amount: 6.726 },
    { name: 'Altitude Growth', type: 'Unknown', shares: 360000, amount: 6.372 },
    { name: 'Pinnacle Trust', type: 'Unknown', shares: 601789, amount: 10.6517 },
  ];

  const totalShares = rows.reduce((t, r) => t + r.shares, 0);
  const totalAmount = Number(rows.reduce((t, r) => t + r.amount, 0).toFixed(4));
  return {
    bidDate: BID,
    totalSharesOffered: totalShares,
    totalAmountRaised: totalAmount,
    anchorInvestorsCount: rows.length,
    // The letter's OWN printed figures, read off its Total row and prose —
    // independent of the summed rows, which is what makes the gates real.
    printedTotalShares: 7_791_789,
    printedTotalAmountRaised: 137.9147,
    printedCount: 15,
    percentageCheckPassed: true,
    sharesTimesPriceCheckPassed: true,
    lockIn50PercentDate: LOCK50,
    lockInRemainingDate: LOCKREST,
    investorList: rows.map((r) => ({
      ...r,
      percentOfIssue: Number(((r.shares / totalShares) * 100).toFixed(4)),
    })),
  } as AnchorInvestorData;
}

function makeDeps(
  data: AnchorInvestorData | null,
  ipoRow: { companyName?: string; scraperLocked?: boolean } | null = {
    companyName: COMPANY,
    scraperLocked: false,
  }
): {
  deps: AnchorPersisterDeps;
  persist: ReturnType<typeof vi.fn>;
  scrape: ReturnType<typeof vi.fn>;
} {
  const persist = vi.fn(async () => 'anchor-row-id');
  const scrape = vi.fn(async () => data);
  return {
    persist,
    scrape,
    deps: {
      scrapeAnchorReport: scrape as unknown as AnchorPersisterDeps['scrapeAnchorReport'],
      anchorInvestorRepository: { findByIPOId: vi.fn(), create: vi.fn(), update: vi.fn() },
      ipoRepository: { findById: vi.fn(async () => ipoRow) },
      persist: persist as unknown as AnchorPersisterDeps['persist'],
    },
  };
}

describe('anchor-persister — the DEEPA report', () => {
  beforeEach(() => vi.clearAllMocks());

  it('has a fixture that matches the printed totals', () => {
    const d = deepaAnchorFixture();
    expect(d.investorList).toHaveLength(15);
    expect(d.totalSharesOffered).toBe(7_791_789);
    expect(d.totalAmountRaised).toBeCloseTo(137.9147, 4);
  });

  it('writes all 15 investors with the totals intact', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(summary.refusedReason).toBeNull();
    expect(summary.written).toBe(1);
    expect(summary.investorsWritten).toBe(15);
    expect(summary.totals).toEqual({
      shares: 7_791_789,
      amountCrore: 137.9147,
      count: 15,
    });

    expect(persist).toHaveBeenCalledTimes(1);
    const [, id, payload] = persist.mock.calls[0] as unknown as [
      unknown,
      string,
      Record<string, unknown>,
    ];
    expect(id).toBe(IPO_ID);
    expect(payload.totalSharesOffered).toBe(7_791_789);
    expect(payload.anchorInvestorsCount).toBe(15);
    expect(payload.bidDate).toBe(BID);
    expect(payload.lockIn50PercentDate).toBe(LOCK50);
    expect(payload.lockInRemainingDate).toBe(LOCKREST);
    expect((payload.investorList as unknown[]).length).toBe(15);
  });

  it('stores garbled names verbatim and reports them, never cleaning them up', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    // anchor_investors has no name-confidence column and investor_list is a
    // typed jsonb the web layer reads, so the marker lives in the summary.
    expect(summary.lowConfidenceNames.length).toBeGreaterThan(0);
    expect(summary.lowConfidenceNames).toContain('Aq u1la G1oba1 Fund L td');
    expect(summary.lowConfidenceNames).not.toContain('SBI Mutual Fund');

    const payload = (persist.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>])[2];
    const names = (payload.investorList as Array<{ name: string }>).map((r) => r.name);
    expect(names).toContain('Aq u1la G1oba1 Fund L td');
  });

  it('flags OCR shrapnel and passes clean names', () => {
    expect(isLowConfidenceName('SBI Mutual Fund')).toBe(false);
    expect(isLowConfidenceName('ICICI Prudential Mutual Fund')).toBe(false);
    expect(isLowConfidenceName('S a i n t C a p i t a l')).toBe(true);
    expect(isLowConfidenceName('Bright$tone Invest')).toBe(true);
    expect(isLowConfidenceName('Ab')).toBe(true);
  });

  /**
   * W-89b — the 15 real DEEPA (commit 792f5387) strings, LOW verdicts, plus
   * the CLEAN abbreviated/normal names that must NOT be flagged. Mirrors the
   * same 26-case table in scripts/test_anchor_report_text.py (port fidelity).
   */
  const W89B_LOW_CONFIDENCE_NAMES = [
    'M OTI LA FI NV E ST LI M ITE D',
    'CA PITA 心 EQUITY FUND',
    'NOMURA SINGAPORE LIMITED GI RI K M LTI CA P G RO WTH EQUITY FUND- 1 INVESTMENT',
    'ACCOU NT',
    'SERIES 1',
    'INVESTMENT TRUST PLC HIGH CO N VI CTI 0 N FUND',
    'ALCHEMY LONG TERM VENTURES FUND SERIES 3 AS 0 KA',
    '360 ONE EQ UITY OPPORTUNITIES FUND - SERIES',
    '',
  ];

  const W89B_CLEAN_NAMES = [
    'CP CAPITAL LTD',
    'LRSD SECURITIES PVT LTD',
    'MAYBANK SECURITIES PTE LTD ODI',
    'FLEXI CAP FUND',
    'TATA INDIA CONSUMER FUND TATA DIVIDEND YIELD FUND MUTUAL FUND',
    'GROUP MAURITIUS PRIVATE LIMITED',
    'Motilal Oswal Finvest Limited',
    'WhiteOak Capital Equity Fund',
    '360 ONE Equity Opportunities Fund - Series 2',
    'HDFC Mutual Fund',
    'SBI Life Insurance Co Ltd',
    'Kotak Mahindra (International) Ltd',
    'ICICI Prudential Life Insurance Company Limited',
    'Abu Dhabi Investment Authority - Behave',
    'Goldman Sachs (Singapore) Pte',
    'LIC of India',
    'Fund 2 Ltd',
  ];

  it('W-89b: flags every real DEEPA shrapnel name and passes every clean name', () => {
    for (const name of W89B_LOW_CONFIDENCE_NAMES) {
      expect(isLowConfidenceName(name)).toBe(true);
    }
    for (const name of W89B_CLEAN_NAMES) {
      expect(isLowConfidenceName(name)).toBe(false);
    }
  });

  it('writes nothing in dry-run mode but still reports the plan', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY }, deps);
    expect(persist).not.toHaveBeenCalled();
    expect(summary.applied).toBe(false);
    expect(summary.investorsWritten).toBe(15);
  });
});

describe('anchor-persister — a report whose arithmetic does not close writes NOTHING', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refuses when the investor shares do not sum to the printed total', async () => {
    const bad = deepaAnchorFixture();
    // One digit mis-read by the OCR: 601,789 -> 501,789.
    bad.investorList[14].shares = 501_789;
    const { deps, persist } = makeDeps(bad);

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.investorsWritten).toBe(0);
    expect(summary.totals).toBeNull();
    expect(summary.refusedReason).toContain('shares_sum_to_printed_total');
    // The summed rows and the letter's PRINTED total, side by side.
    expect(summary.refusedReason).toContain('7691789');
    expect(summary.refusedReason).toContain('7791789');
  });

  it('refuses when the printed count disagrees with the number of rows', async () => {
    const bad = deepaAnchorFixture();
    (bad as unknown as { printedCount: number }).printedCount = 16;
    const { deps, persist } = makeDeps(bad);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(persist).not.toHaveBeenCalled();
    expect(summary.refusedReason).toContain('count_matches_printed');
  });

  it('refuses when the amounts do not reconcile with the printed total', async () => {
    const bad = deepaAnchorFixture();
    (bad as unknown as { printedTotalAmountRaised: number }).printedTotalAmountRaised = 140.0;
    const { deps, persist } = makeDeps(bad);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(persist).not.toHaveBeenCalled();
    expect(summary.refusedReason).toContain('amounts_sum_to_printed_total');
  });

  it('refuses when a NOT NULL date is missing rather than letting the insert throw', async () => {
    const bad = deepaAnchorFixture();
    bad.bidDate = null;
    const { deps, persist } = makeDeps(bad);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(persist).not.toHaveBeenCalled();
    expect(summary.refusedReason).toContain('required_dates_present');
  });

  it('writes the anchor book with no lock-in dates: they run from allotment and are computed at read', async () => {
    const report = deepaAnchorFixture();
    report.lockIn50PercentDate = null;
    report.lockInRemainingDate = null;
    const { deps, persist } = makeDeps(report);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(summary.refusedReason).toBeFalsy();
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('reports a missing report instead of throwing', async () => {
    const { deps, persist } = makeDeps(null);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.refusedReason).toContain('no anchor allocation report');
  });

  it('names every failing gate, so a refusal is diagnosable', () => {
    const bad = deepaAnchorFixture();
    bad.investorList[0].shares += 1;
    const failed = runAnchorChecks(bad).filter((c) => !c.passed);
    // Only the printed-vs-summed shares gate fails; the amount still ties out
    // because the row's amount was not touched.
    expect(failed.map((c) => c.name)).toContain('shares_sum_to_printed_total');
  });
});

describe('anchor-persister — a PARTIALLY read letter (rowErrors > 0) is never persisted (round 2, Hole 1)', () => {
  beforeEach(() => vi.clearAllMocks());

  /** DEEPA minus its last row, standing in for a row the parser SKIPPED (not deleted from the letter — the sum below is understated by construction). */
  function partialFixture(): AnchorInvestorData {
    const full = deepaAnchorFixture();
    const kept = full.investorList.slice(0, -1);
    const understatedShares = kept.reduce((t, r) => t + r.shares, 0);
    const understatedAmount = Number(kept.reduce((t, r) => t + r.amount, 0).toFixed(4));
    return {
      ...full,
      investorList: kept,
      anchorInvestorsCount: kept.length,
      totalSharesOffered: understatedShares,
      totalAmountRaised: understatedAmount,
      rowErrors: 1,
    } as AnchorInvestorData;
  }

  it('refuses when printed totals are unreadable — "rows unreadable, totals not corroborated", never persisted', async () => {
    const partial = partialFixture();
    (partial as unknown as { printedTotalShares: null; printedTotalAmountRaised: null; printedCount: null }).printedTotalShares = null;
    (partial as unknown as { printedTotalAmountRaised: null }).printedTotalAmountRaised = null;
    (partial as unknown as { printedCount: null }).printedCount = null;
    const { deps, persist } = makeDeps(partial);

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.refusedReason).toContain('no_row_errors');
    expect(summary.refusedReason).toContain('1 rows unreadable, totals not corroborated');
  });

  it('refuses even when the printed totals are READABLE and agree with the understated sum — agreement with an understated total is not corroboration', async () => {
    const partial = partialFixture();
    // The printed totals "happen" to equal the UNDERSTATED sum, as they
    // would if the scan's own Total row were itself misread down to the
    // 14-row figure — plausible OCR damage, and exactly the trap: this must
    // still refuse, because these are not the letter's TRUE totals.
    (partial as unknown as { printedTotalShares: number }).printedTotalShares = partial.totalSharesOffered;
    (partial as unknown as { printedTotalAmountRaised: number }).printedTotalAmountRaised =
      partial.totalAmountRaised;
    (partial as unknown as { printedCount: number }).printedCount = partial.investorList.length;
    const { deps, persist } = makeDeps(partial);

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.refusedReason).toContain('no_row_errors');
  });

  it('a CLEAN letter (rowErrors: 0) is unaffected — the DEEPA fixture still writes', async () => {
    const clean = deepaAnchorFixture();
    (clean as unknown as { rowErrors: number }).rowErrors = 0;
    const checks = runAnchorChecks(clean);
    const rowErrorCheck = checks.find((c) => c.name === 'no_row_errors');
    expect(rowErrorCheck).toBeDefined();
    expect(rowErrorCheck!.passed).toBe(true);
    const { deps, persist } = makeDeps(clean);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(persist).toHaveBeenCalled();
    expect(summary.refusedReason).toBeNull();
  });
});

describe('anchor-persister — the gates compare against the PRINTED figures (MAJOR-2)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('fails when the letter prints a different total from the rows it lists', async () => {
    const bad = deepaAnchorFixture();
    // Rows unchanged and self-consistent; the LETTER's total row says otherwise.
    // Round 3 compared the summed rows with themselves and could never see this.
    (bad as unknown as { printedTotalShares: number }).printedTotalShares = 7_691_789;
    const { deps, persist } = makeDeps(bad);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.refusedReason).toContain('shares_sum_to_printed_total');
    expect(summary.refusedReason).toContain('7791789');
    expect(summary.refusedReason).toContain('7691789');
  });

  it('accepts an unreadable printed total ONLY when both parser cross-checks passed', async () => {
    const d = deepaAnchorFixture();
    (d as unknown as { printedTotalShares: number | null }).printedTotalShares = null;
    (d as unknown as { printedTotalAmountRaised: number | null }).printedTotalAmountRaised = null;
    (d as unknown as { printedCount: number | null }).printedCount = null;
    const { deps, persist } = makeDeps(d);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(summary.refusedReason).toBeNull();
    expect(persist).toHaveBeenCalledTimes(1);
    // The three gates are reported as not-checkable, never as clean passes.
    expect(summary.notCheckable.sort()).toEqual([
      'amounts_sum_to_printed_total',
      'count_matches_printed',
      'shares_sum_to_printed_total',
    ]);
  });

  it('refuses an unreadable printed total when a parser cross-check did not pass', async () => {
    const d = deepaAnchorFixture();
    (d as unknown as { printedTotalShares: number | null }).printedTotalShares = null;
    (d as unknown as { printedTotalAmountRaised: number | null }).printedTotalAmountRaised = null;
    (d as unknown as { printedCount: number | null }).printedCount = null;
    (d as unknown as { percentageCheckPassed: boolean }).percentageCheckPassed = false;
    const { deps, persist } = makeDeps(d);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.refusedReason).toContain('REFUSED because the parser cross-checks');
  });

  it('treats a missing printed figure as not-checkable, never as agreement', () => {
    const d = deepaAnchorFixture();
    (d as unknown as { printedTotalShares: number | null }).printedTotalShares = null;
    const check = runAnchorChecks(d).find((c) => c.name === 'shares_sum_to_printed_total')!;
    expect(check.notCheckable).toBe(true);
    expect(check.detail).toContain('could not be read');
  });
});

describe('anchor-persister — a mangled printed total must not refuse a good report (round 6)', () => {
  beforeEach(() => vi.clearAllMocks());

  /** What the parser now emits for DEEPA: the mangled totals nulled out. */
  function deepaWithMangledPrintedTotals() {
    const d = deepaAnchorFixture();
    const x = d as unknown as Record<string, unknown>;
    // The scan printed "77 9 749" / "1 7 9 653.OO"; neither is plausible against
    // the summed rows, so the parser reports them as unreadable rather than as a
    // figure that disagrees.
    x.printedTotalShares = null;
    x.printedTotalAmountRaised = null;
    return d;
  }

  it('(1) accepts DEEPA: printed gates not_checkable, both cross-checks passed', async () => {
    const { deps, persist } = makeDeps(deepaWithMangledPrintedTotals());
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(summary.refusedReason).toBeNull();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(summary.investorsWritten).toBe(15);
    expect(summary.notCheckable.sort()).toEqual([
      'amounts_sum_to_printed_total',
      'shares_sum_to_printed_total',
    ]);
    // Not-checkable is never reported as a clean pass.
    const shares = summary.checks.find((c) => c.name === 'shares_sum_to_printed_total')!;
    expect(shares.notCheckable).toBe(true);
    expect(shares.detail).toContain('could not be read');
  });

  it('(2) refuses the same report when a parser cross-check did not pass', async () => {
    const d = deepaWithMangledPrintedTotals();
    (d as unknown as Record<string, unknown>).percentageCheckPassed = false;
    const { deps, persist } = makeDeps(d);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.refusedReason).toContain('REFUSED because the parser cross-checks');
  });

  it('(3) still hard-FAILS a READABLE printed total that is off by 3%', async () => {
    const d = deepaAnchorFixture();
    // 8,025,542 is plausible (same digit count, well inside a factor of 2) and
    // therefore a real disagreement — exactly the corroboration this mechanism
    // exists for. Loosening this would restore the round-3 x === x hole.
    (d as unknown as Record<string, unknown>).printedTotalShares = 8_025_542;
    const { deps, persist } = makeDeps(d);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.refusedReason).toContain('shares_sum_to_printed_total');
    expect(summary.notCheckable).not.toContain('shares_sum_to_printed_total');
    expect(summary.refusedReason).toContain('8025542');
  });

  it('(4) passes a readable printed total that matches the summed rows', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(summary.refusedReason).toBeNull();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(summary.notCheckable).toEqual([]);
    const shares = summary.checks.find((c) => c.name === 'shares_sum_to_printed_total')!;
    expect(shares.passed).toBe(true);
    expect(shares.notCheckable).toBeUndefined();
  });
});

describe('anchor-persister — admin field protection (MAJOR-2)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refuses the write when an admin has protected a field', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    // anchor_investors is admin-editable (web/lib/admin/table-map-generator.ts).
    deps.protectionFilter = vi.fn(async (_id, _t, data: Record<string, unknown>) => {
      const filtered = { ...data };
      delete filtered.totalAmountRaised;
      return { filtered };
    });

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    // createAnchorInvestors rewrites the single anchor row whole, so a protected
    // field cannot survive a partial write - nothing is written at all.
    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.investorsWritten).toBe(0);
    expect(summary.refusedReason).toContain('anchor_investors write refused');
    expect(summary.refusedReason).toContain('totalAmountRaised');
  });

  it('asks the gate about the anchor_investors table by name', async () => {
    const { deps } = makeDeps(deepaAnchorFixture());
    deps.protectionFilter = vi.fn(async (_id, _t, data: Record<string, unknown>) => ({
      filtered: data,
    }));
    await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(deps.protectionFilter).toHaveBeenCalledWith(
      IPO_ID,
      'anchor_investors',
      expect.objectContaining({ totalSharesOffered: 7791789 }),
      'DRHP'
    );
  });

  it('writes normally when nothing is protected', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    deps.protectionFilter = vi.fn(async (_id, _t, data: Record<string, unknown>) => ({
      filtered: data,
    }));
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(summary.refusedReason).toBeNull();
  });

  it('refuses BEFORE writing even when the arithmetic gates all pass', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    deps.protectionFilter = vi.fn(async (_id, _t, data: Record<string, unknown>) => {
      const filtered = { ...data };
      delete filtered.investorList;
      return { filtered };
    });
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(summary.checks.every((c) => c.passed)).toBe(true);
    expect(persist).not.toHaveBeenCalled();
    expect(summary.refusedReason).toContain('investorList');
  });
});

describe('anchor-persister — ipos.scraper_locked (CRITICAL-2)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refuses the whole anchor write for a locked IPO, before it even reads the report', async () => {
    // persistFilingExtraction refuses a locked IPO outright; this door did not
    // check the flag at all, so --doc-type ANCHOR_ALLOCATION_REPORT wrote through
    // an admin lock. The check lives in the persister, not the CLI.
    const { deps, persist, scrape } = makeDeps(deepaAnchorFixture(), {
      companyName: COMPANY,
      scraperLocked: true,
    });

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(scrape).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.investorsWritten).toBe(0);
    expect(summary.refusedReason).toContain('scraper-write-blocked');
    // Same refusal shape as every other refusal on this path — the CLI turns a
    // non-null refusedReason into exit code 1.
    expect(summary.refusedReason).toContain(IPO_ID);
  });

  it('refuses a HIDDEN IPO the same way (§9.2 item 23: scraperWriteBlocked = locked OR hidden)', async () => {
    const { deps, persist, scrape } = makeDeps(deepaAnchorFixture(), {
      companyName: COMPANY,
      scraperLocked: false,
      hiddenAt: new Date('2026-09-30T08:00:00Z'),
    } as never);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(persist).not.toHaveBeenCalled();
    expect(scrape).not.toHaveBeenCalled();
    expect(summary.refusedKind).toBe('scraper_write_blocked');
  });

  it('refuses when the IPO row does not exist', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture(), null);
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(persist).not.toHaveBeenCalled();
    expect(summary.refusedReason).toContain('no IPO row');
  });

  it('writes normally when the row is not locked', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(summary.refusedReason).toBeNull();
  });
});

describe('anchor-persister — blank investor names (W-54)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps a blank-name row with its figures and counts it, without touching the arithmetic gates', async () => {
    const bad = deepaAnchorFixture();
    // A whitespace-only OCR read on one row's name. Shares/amount untouched, so
    // the printed-total gates (computed from the fixture's original sums) still
    // agree — names are not an arithmetic gate.
    bad.investorList[5].name = '   ';
    const { deps, persist } = makeDeps(bad);

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(summary.refusedReason).toBeNull();
    expect(summary.checks.every((c) => c.passed || c.notCheckable)).toBe(true);
    expect(summary.skippedBlankNames).toBe(1);
    expect(summary.investorsWritten).toBe(15);
    // Totals still reflect the letter's verified printed figures — unaffected
    // by one row having no name.
    expect(summary.totals).toEqual({ shares: 7_791_789, amountCrore: 137.9147, count: 15 });

    expect(persist).toHaveBeenCalledTimes(1);
    const payload = (persist.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>])[2];
    const names = (payload.investorList as Array<{ name: string }>).map((r) => r.name);
    expect(names).toHaveLength(15);
    expect(names[5]).toBe('');
    expect(names.filter((n) => n.trim().length > 0)).toHaveLength(14);
  });

  it('also keeps the row of a truly empty-string name (not just whitespace)', async () => {
    const bad = deepaAnchorFixture();
    bad.investorList[10].name = '';
    const { deps, persist } = makeDeps(bad);

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(summary.refusedReason).toBeNull();
    expect(summary.skippedBlankNames).toBe(1);
    expect(summary.investorsWritten).toBe(15);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('refuses the ENTIRE write when every investor row has a blank name — nothing to publish', async () => {
    const bad = deepaAnchorFixture();
    bad.investorList.forEach((r) => {
      r.name = '  ';
    });
    const { deps, persist } = makeDeps(bad);

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.investorsWritten).toBe(0);
    expect(summary.totals).toBeNull();
    expect(summary.skippedBlankNames).toBe(15);
    expect(summary.refusedReason).toContain('blank name');
    expect(summary.refusedReason).toContain('nothing to publish');
  });

  it('still writes a garbled-but-present name as-is and lists it under lowConfidenceNames', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(summary.skippedBlankNames).toBe(0);
    expect(summary.lowConfidenceNames).toContain('Aq u1la G1oba1 Fund L td');

    const payload = (persist.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>])[2];
    const names = (payload.investorList as Array<{ name: string }>).map((r) => r.name);
    expect(names).toContain('Aq u1la G1oba1 Fund L td');
  });

  it('leaves normal, fully-named reports unchanged (no blanks, nothing skipped)', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());
    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(summary.skippedBlankNames).toBe(0);
    expect(summary.investorsWritten).toBe(15);
    expect(persist).toHaveBeenCalledTimes(1);
    const payload = (persist.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>])[2];
    expect((payload.investorList as unknown[]).length).toBe(15);
  });
});

describe('anchor-persister — the name-quality gate (W-81)', () => {
  beforeEach(() => vi.clearAllMocks());

  /**
   * The DEEPA report as it actually reached the live page: the PDF's own
   * embedded OCR text layer substituted glyphs (M -> "N4", I -> "]", W -> "I\4"),
   * so most investor names are shrapnel. Every number still reconciles, which is
   * exactly why the arithmetic gates let it through before this gate existed.
   */
  function garbledNameFixture() {
    const bad = deepaAnchorFixture();
    const garbled = [
      'N4 OT] LAL OSWAL FINVEST LI I\\4ITE D',
      'WH]TEOAK CAPITAL EQUITY FUND',
      'TAT TATA UNIFI I D N I MUTUAL D I I D A EN C o D N Y S FUND',
      'LRS D S EC U R I TI ES PVT LTD',
      '[4AYBANK SECURITIES PTE LTD . ODI',
      'GIR EQUITY N o N4 IK U RA FUND- S MULTICAP I N GA III PO RE',
      'SERIES 1',
      'NT ACCOU',
    ];
    garbled.forEach((name, i) => {
      bad.investorList[i].name = name;
    });
    return bad;
  }

  it('refuses the ENTIRE write when more than 30% of the investor names are unreadable', async () => {
    const { deps, persist } = makeDeps(garbledNameFixture());

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    // The arithmetic still closes — this is a NAME failure, and it must still stop the write.
    expect(summary.checks.every((c) => c.passed || c.notCheckable)).toBe(true);
    expect(persist).not.toHaveBeenCalled();
    expect(summary.written).toBe(0);
    expect(summary.investorsWritten).toBe(0);
    expect(summary.refusedReason).toContain('unreadable');
    expect(summary.lowConfidenceNames).toContain('N4 OT] LAL OSWAL FINVEST LI I\\4ITE D');
  });

  it('counts a blank name as an unreadable one, not as a free pass', async () => {
    const bad = garbledNameFixture();
    // Blank the shrapnel rows: dropping them silently would otherwise leave the
    // published list looking clean while most of the letter was never read.
    bad.investorList.slice(0, 8).forEach((r) => {
      r.name = '   ';
    });
    const { deps, persist } = makeDeps(bad);

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(persist).not.toHaveBeenCalled();
    expect(summary.skippedBlankNames).toBe(8);
    expect(summary.refusedReason).toContain('unreadable');
  });

  it('still publishes a report whose stray garbled names stay under the floor', async () => {
    const { deps, persist } = makeDeps(deepaAnchorFixture());

    const summary = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);

    expect(summary.refusedReason).toBeNull();
    expect(summary.lowConfidenceNames).toHaveLength(3);
    expect(summary.investorsWritten).toBe(15);
    expect(persist).toHaveBeenCalledTimes(1);
  });
});

describe('anchor-persister with the new-field switch on: a bad row never publishes a short list', () => {
  it('writes nothing, so the stored list stays', async () => {
    vi.stubEnv('WRITE_GATE_ENFORCE_NEW_FIELDS', 'enforce');
    const data = deepaAnchorFixture();
    data.investorList = data.investorList!.map((r, i) => (i === 0 ? { ...r, name: 'Q' } : r));
    const { deps, persist } = makeDeps(data);
    const result = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, deps);
    vi.unstubAllEnvs();
    expect(result.refusedKind).toBe('field_check');
    expect(persist).not.toHaveBeenCalled();
  });
});

/**
 * E-anchor-reports-never-reread: a stored report read again replaces the figures, but never an investor name
 * already stored: the same letters read today give different names on 104 of 747 stored rows, some cut short
 * ("LIMITED A/C AXIS MUTUAL FUND" for "... A/C AXIS INNOVATION FUND"). Decided from the stored row, so a
 * retried or interrupted re-read keeps them too.
 */
describe('a re-read keeps the stored investor names', () => {
  type Stored = Array<{ name: string; type: string; shares: number }>;
  const run = async (stored: Stored | null, read = deepaAnchorFixture()) => {
    const persist = vi.fn(async () => 'anchor-row-id');
    const result = await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, {
      scrapeAnchorReport: async () => read,
      anchorInvestorRepository: { findByIPOId: async () => (stored ? { investorList: stored } : null) },
      ipoRepository: { findById: async () => ({ companyName: COMPANY }) },
      persist: persist as never,
    });
    return { written: (persist.mock.calls[0] as any)?.[2].investorList, read: read.investorList!, result };
  };
  const storedRows = () => deepaAnchorFixture().investorList!.map((r, i) => ({ name: `Stored Name ${i}`, type: 'FII', shares: r.shares }));

  it('keeps each stored name and type where the row holds the same shares, and takes the new figures', async () => {
    const { written, read } = await run(storedRows());
    expect(written[0]).toEqual({ ...read[0], name: 'Stored Name 0', type: 'FII' });
    expect(written).toHaveLength(read.length);
  });

  it('takes the new name when the shares of a row differ, or nothing is stored', async () => {
    const moved = storedRows();
    moved[0].shares += 1;
    const one = await run(moved);
    expect(one.written[0].name).toBe(one.read[0].name);
    const first = await run(null);
    expect(first.written[0].name).toBe(first.read[0].name);
  });

  it('fills a name read blank from the stored row, so no stored investor is dropped', async () => {
    const data = deepaAnchorFixture();
    data.investorList![0].name = '  ';
    const { written } = await run(storedRows(), data);
    expect(written).toHaveLength(data.investorList!.length);
    expect(written[0].name).toBe('Stored Name 0');
    expect(written[1].name).toBe('Stored Name 1');
  });

  it('writes nothing when a blank name would leave fewer investors than are stored', async () => {
    const data = deepaAnchorFixture();
    data.investorList![0].name = '';
    const moved = storedRows();
    moved[0].shares += 1;
    const { written, result } = await run(moved, data);
    expect(written).toBeUndefined();
    expect(result.refusedKind).toBe('blank_names');
  });
});

describe('a re-read never moves the stored bid date back', () => {
  // gujarat-victory-forgings-ltd: the letter is undated and the only date printed in it is the advert's (2 Dec);
  // the stored bid date is 4 Dec. A misread is always an earlier date (advert, RHP), never a later one.
  const run = async (storedDate: string | null, ) => {
    const persist = vi.fn(async () => 'anchor-row-id');
    const data = deepaAnchorFixture();
    await persistAnchorReport(IPO_ID, { companyName: COMPANY, apply: true }, {
      scrapeAnchorReport: async () => data,
      anchorInvestorRepository: { findByIPOId: async () => ({ bidDate: storedDate, investorList: [] }) },
      ipoRepository: { findById: async () => ({ companyName: COMPANY }) },
      persist: persist as never,
    });
    return { written: (persist.mock.calls[0] as any)[2].bidDate as Date, read: data.bidDate! };
  };
  const shift = (d: Date, days: number) => new Date(d.getTime() + days * 86400000).toISOString().slice(0, 10);

  it('keeps a later stored date, takes a later read date, and takes the read date when none is stored', async () => {
    const read = deepaAnchorFixture().bidDate!;
    const later = shift(read, 2);
    expect((await run(later)).written.toISOString().slice(0, 10)).toBe(later);
    expect((await run(shift(read, -2))).written).toEqual(read);
    expect((await run(null)).written).toEqual(read);
  });
});
