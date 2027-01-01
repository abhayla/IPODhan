import { shareCountProven } from '../../../src/services/chittorgarh-filing-proof.js';
/**
 * E-cg-fill-structure / D94: the page parser on real captured pages, the write decision, and the job.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { readChittorgarhIssueStructure, pickCompanyWebsite } from '../../../src/scrapers/chittorgarh-detail-issue-structure.js';
import { planIssueStructureFill, reservationFingerprint, type StoredStructure, type LastWritten } from '../../../src/services/chittorgarh-issue-structure-plan.js';
import { runIssueStructureFillJob, type StructureFillDeps } from '../../../src/services/chittorgarh-issue-structure-fill.js';

const page = (name: string) => readFileSync(join(__dirname, '../../fixtures/chittorgarh', name), 'utf8');
const RUNWAL = page('chittorgarh-runwal-enterprises-detail-2026-10-02.html');
const KWICK = page('chittorgarh-kwick-forensic-solutions-detail.html');

const empty = (): StoredStructure => ({ ipos: { objectives: null, companyName: 'Runwal Enterprises Ltd.', companyWebsite: null }, details: null, valuation: null, reservation: [] });
const nothingMine: LastWritten = () => undefined;

describe('readChittorgarhIssueStructure (real pages)', () => {
  it('reads a mainboard page: shares, reservation with max allottees, dates', () => {
    const r = readChittorgarhIssueStructure(RUNWAL);
    expect([r.totalShares, r.freshShares, r.ofsShares]).toEqual([16398962, 16398962, 0]);
    expect([r.sharesPreIssue, r.sharesPostIssue]).toEqual([131391436, 147790398]);
    expect(Object.fromEntries(r.reservation.map((x) => [x.category, [x.shares, x.maxAllottees]]))).toEqual({
      QIB: [8139343, null], ANCHOR: [4883605, null], QIB_EX_ANCHOR: [3255738, null], NII: [2441804, null],
      SNII: [813935, 1186], BNII: [1627869, 2372], RETAIL: [5697541, 116276], EMPLOYEE: [120274, null],
    });
    expect([r.refundDate, r.creditDate]).toEqual(['2026-10-01', '2026-10-01']);
    expect(r.objectAmounts.map((o) => o.amountCrore)).toEqual([100, 225, 117.12, 57.88]);
    expect([r.marketMakerName, r.marketMakerShares]).toEqual([null, null]);
    expect(r.refused).toEqual([]);
  });

  it('reads an SME page: market maker and the offer for sale split', () => {
    const r = readChittorgarhIssueStructure(KWICK);
    expect([r.totalShares, r.freshShares, r.ofsShares]).toEqual([5641600, 4561600, 1080000]);
    expect([r.marketMakerName, r.marketMakerShares]).toEqual(['R.K.Stock Holding Pvt.Ltd.', 283200]);
  });

  it('leaves out a split, a reservation and a shareholding that do not add up', () => {
    const wrong = KWICK.replace(/(ttl_issue_size_ofs_in_shares\\?":)1080000/g, '$1999000')
      .replace(/(total_shareholding_post_issue\\?":)21436440/g, '$112000')
      .replace(/(shares_offered_rii\\?":)1878400/g, '$11878');
    const r = readChittorgarhIssueStructure(wrong);
    expect([r.freshShares, r.ofsShares, r.sharesPreIssue, r.sharesPostIssue]).toEqual([null, null, null, null]);
    expect(r.reservation).toEqual([]);
    expect(r.refused).toHaveLength(3);
  });

  it('leaves out shares after issue unless post minus pre is the fresh issue', () => {
    const r = readChittorgarhIssueStructure(RUNWAL.replace(/(total_shareholding_post_issue\\?":)147790398/g, '$1167790398'));
    expect([r.sharesPreIssue, r.sharesPostIssue]).toEqual([131391436, null]);
  });

  it('leaves out the issue size in shares unless shares times the upper price is the issue size', () => {
    const r = readChittorgarhIssueStructure(RUNWAL.replace(/(issue_price_upper\\?":)305/g, '$1340'));
    expect(r.totalShares).toBeNull();
    expect(r.freshShares).toBe(16398962);
  });

  it('refuses a date whose printed weekday is not that date, and reads nothing from a page without a record', () => {
    expect(readChittorgarhIssueStructure(RUNWAL.replace(/Thursday, October 1, 2026/g, 'Friday, October 1, 2026')).refundDate).toBeNull();
    const none = readChittorgarhIssueStructure('<html><body>Total Issue Size 100 shares</body></html>');
    expect([none.totalShares, none.reservation.length, none.marketMakerName, none.refundDate]).toEqual([null, 0, null, null]);
  });
});

describe('company website', () => {
  it('takes the one link whose domain carries the company name, not the lead managers\' or registrar\'s', () => {
    expect(pickCompanyWebsite(readChittorgarhIssueStructure(RUNWAL).websites, 'Runwal Enterprises Ltd.')).toBe('https://runwalenterprises.com/');
  });

  it('refuses another company\'s domain, a plain http link, two different matches, and a name made of generic words', () => {
    expect(pickCompanyWebsite(['https://www.jefferies.com'], 'Runwal Enterprises Ltd.')).toBeNull();
    expect(pickCompanyWebsite(['http://runwalenterprises.com/'], 'Runwal Enterprises Ltd.')).toBeNull();
    expect(pickCompanyWebsite(['https://runwal.com/', 'https://runwalgroup.in/'], 'Runwal Enterprises Ltd.')).toBeNull();
    expect(pickCompanyWebsite(['https://indiaenterprises.com/'], 'India Enterprises Ltd.')).toBeNull();
  });

  it('accepts a domain made of the initials', () => {
    expect(pickCompanyWebsite(['https://www.kfsl.co.in'], 'Kwick Forensic Solutions Ltd.')).toBe('https://www.kfsl.co.in');
  });

  it('fills a blank website, follows the page for its own value, and keeps anyone else\'s', () => {
    const page = readChittorgarhIssueStructure(RUNWAL);
    const site = 'https://runwalenterprises.com/';
    const at = (companyWebsite: string | null, mine?: string) =>
      planIssueStructureFill(page, { ...empty(), ipos: { ...empty().ipos, companyWebsite } }, (t, f) => (f === 'companyWebsite' ? mine : undefined)).ipos.companyWebsite;
    expect(at(null)).toBe(site);
    expect(at('https://old.runwalenterprises.com/', 'https://old.runwalenterprises.com/')).toBe(site);
    expect(at('https://document.runwalenterprises.com/')).toBeUndefined();
  });
});

describe('planIssueStructureFill', () => {
  const kwick = readChittorgarhIssueStructure(KWICK);

  it('fills blanks', () => {
    const p = planIssueStructureFill(kwick, empty(), nothingMine);
    expect(p.ipo_details).toMatchObject({ initiationOfRefundsDate: '2026-09-02' });
    // D103: no share count is written, the reservation rows included.
    expect(p.ipo_valuation).toEqual({});
    for (const c of ['sharesPreIssue', 'sharesPostIssue', 'marketMakerShares', 'retailSharesOffered', 'qibSharesOffered']) {
      expect(p.ipo_details, c).not.toHaveProperty(c);
    }
    expect(p.pricingEvent).toBe('PRICE_BAND_AD');
    expect(p.reservationSet).toBeNull();
  });

  it('keeps another source\'s value and drops the whole group it disagrees with', () => {
    const stored = { ...empty(), details: { sharesPreIssue: 16000000, marketMakerName: 'Printed In The Document' } };
    const p = planIssueStructureFill(kwick, stored, nothingMine);
    expect(p.ipo_details.sharesPreIssue).toBeUndefined();
    expect(p.ipo_details.sharesPostIssue).toBeUndefined();
    expect(p.ipo_details.marketMakerName).toBeUndefined();
    expect(p.disagreements[0]).toContain('shares before and after');
  });

  it('follows the page for a value this job wrote, and writes nothing when the page is unchanged', () => {
    const stored = { ...empty(), details: { sharesPreIssue: 16000000 } };
    const mine: LastWritten = (t, f) => (t === 'ipo_details' && f === 'sharesPreIssue' ? '16000000' : undefined);
    // D103: a share count this job wrote is taken back, not refreshed.
    expect(planIssueStructureFill(kwick, stored, mine).ipo_details.sharesPreIssue).toBeNull();
    const rows = kwick.reservation.map((r, i) => ({ id: `r${i}`, ...r }));
    const own: LastWritten = (t) => (t === 'ipo_reservation' ? reservationFingerprint(rows) : undefined);
    expect(planIssueStructureFill(kwick, { ...empty(), reservation: rows }, own).reservationSet).toEqual([]);
  });

  it('does not treat a value a document also printed as its own (R-PR2166 B1)', () => {
    const stored: StoredStructure = {
      ...empty(),
      valuation: { pricingEvent: 'PRICE_BAND_AD', totalSharesAtCap: 5641600, freshSharesAtCap: 4561600, ofsShares: 1080000 },
      receipts: [{ table: 'ipo_valuation', field: 'totalSharesAtCap', value: '5641600' }],
    };
    const mine: LastWritten = (t, f) => (t === 'ipo_valuation' ? String(stored.valuation![f]) : undefined);
    const changed = { ...kwick, totalShares: 5000000, freshShares: 3920000 };
    const p = planIssueStructureFill(changed, stored, mine);
    expect(p.ipo_valuation.totalSharesAtCap).toBeUndefined();
    expect(p.ipo_valuation).toEqual({ freshSharesAtCap: null, ofsShares: null });
  });

  it('clears its own share counts when they can no longer add up (R-PR2166 B4)', () => {
    const own = { pricingEvent: 'PRICE_BAND_AD', totalSharesAtCap: 5641600, freshSharesAtCap: 4561600, ofsShares: 1080000 };
    const mine: LastWritten = (t, f) => (t === 'ipo_valuation' ? String(own[f as 'ofsShares']) : undefined);
    // The page's share counts moved before its rupee amount did: no total to check them against.
    const noTotal = planIssueStructureFill({ ...kwick, totalShares: null, freshShares: 3920000 }, { ...empty(), valuation: own }, mine);
    expect(noTotal.ipo_valuation).toEqual({ totalSharesAtCap: null, freshSharesAtCap: null, ofsShares: null });
    // A document wrote the split; the fill's total no longer matches it.
    const doc = { ...own, freshSharesAtCap: 4000000, ofsShares: 1000000 };
    const total: LastWritten = (t, f) => (t === 'ipo_valuation' && f === 'totalSharesAtCap' ? '5641600' : undefined);
    expect(planIssueStructureFill(kwick, { ...empty(), valuation: doc }, total).ipo_valuation).toEqual({ totalSharesAtCap: null });
    // A document total the page cannot confirm: nothing is written beside it.
    const docTotal = planIssueStructureFill({ ...kwick, totalShares: null }, { ...empty(), valuation: { pricingEvent: 'PRICE_BAND_AD', totalSharesAtCap: 6000000 } }, nothingMine);
    expect(docTotal.ipo_valuation).toEqual({});
  });

  it('adds only max allottees to a document\'s reservation rows, where the share count matches', () => {
    const runwal = readChittorgarhIssueStructure(RUNWAL);
    const rows = [
      { id: 'a', category: 'RETAIL', shares: 5697541, maxAllottees: null },
      { id: 'b', category: 'SNII', shares: 999, maxAllottees: null },
    ];
    const p = planIssueStructureFill(runwal, { ...empty(), reservation: rows }, nothingMine);
    expect(p.reservationSet).toBeNull();
    expect(p.reservationAllottees).toEqual([{ id: 'a', category: 'RETAIL', maxAllottees: 116276 }]);
  });

  it('puts an amount on the document\'s own objective line and never stores the page\'s wording', () => {
    const runwal = readChittorgarhIssueStructure(RUNWAL);
    const own = 'Repayment/ pre-payment, in full or in part, of certain outstanding borrowings availed by the Company';
    const objectives = [{ sno: 1, description: own, amount: null }, { sno: 2, description: 'A line the page does not print', amount: null }];
    const withFresh = (freshIssue: string | null) => ({ ...empty(), ipos: { ...empty().ipos, objectives }, details: { freshIssue } });
    const p = planIssueStructureFill(runwal, withFresh('5000000000.00'), nothingMine);
    // The amounts must add up to the fresh issue: unknown or another figure leaves the line blank.
    expect(planIssueStructureFill(runwal, withFresh(null), nothingMine).ipos.objectives).toBeUndefined();
    const off = planIssueStructureFill(runwal, withFresh('6000000000.00'), nothingMine);
    expect(off.ipos.objectives).toBeUndefined();
    expect(off.disagreements.join()).toMatch(/do not add up to the fresh issue/);
    expect(p.ipos.objectives).toEqual([{ sno: 1, description: own, amount: 100 }, objectives[1]]);
    const stated = [{ sno: 1, description: own, amount: 90 }];
    expect(planIssueStructureFill(runwal, { ...empty(), ipos: { ...empty().ipos, objectives: stated } }, nothingMine).ipos.objectives).toBeUndefined();
  });
});

describe('runIssueStructureFillJob', () => {
  const deps = (html: string, over: Partial<StructureFillDeps> = {}): StructureFillDeps => ({
    loadCandidates: async () => [{ id: '1', slug: 'kwick', companyName: 'Kwick Forensic Solutions Limited', verifierUrl: 'https://www.chittorgarh.com/ipo/x/1/' }],
    lastTriedAt: async () => null,
    markTried: async () => undefined,
    fetchHtml: async () => html,
    pageIsOwn: async () => true,
    loadFilingPages: async () => [],
    loadNewestFilingPages: async () => [],
    loadStored: async () => ({ stored: empty(), last: nothingMine, anchor: { stored: null, lastWritten: undefined, priceMin: null, priceMax: null, openDate: null } }),
    apply: vi.fn(async () => ['ipo_details.sharesPreIssue']),
    logger: { info: () => undefined, warn: () => undefined },
    ...over,
  });

  it('writes from the IPO\'s own page and counts what it wrote', async () => {
    const s = await runIssueStructureFillJob(deps(KWICK));
    expect(s.written).toEqual({ 'ipo_details.sharesPreIssue': 1 });
  });

  describe('refund and credit dates are judged against the stored close date', () => {
    const run = async (closeDate: string) => {
      const apply = vi.fn(async (..._args: Parameters<StructureFillDeps['apply']>) => [] as string[]);
      const stored: StoredStructure = { ...empty(), ipos: { ...empty().ipos, closeDate } };
      const s = await runIssueStructureFillJob(deps(KWICK, {
        loadStored: async () => ({ stored, last: nothingMine, anchor: { stored: null, lastWritten: undefined, priceMin: null, priceMax: null, openDate: null } }),
        apply,
      }));
      return { refused: s.refused.map((r) => r.reason).filter((r) => /Date/.test(r)), details: apply.mock.calls[0][1].ipo_details as Record<string, unknown> };
    };
    afterEach(() => { delete process.env.WRITE_GATE_ENFORCE_NEW_FIELDS; });

    it.each(['off', 'enforce'])('refuses a page date on or before the close date, switch %s (E-late-chittorgarh-date)', async (mode) => {
      if (mode === 'enforce') process.env.WRITE_GATE_ENFORCE_NEW_FIELDS = 'enforce';
      const { refused, details } = await run('2099-01-01');
      expect(refused.join(' ')).toContain('initiationOfRefundsDate');
      expect(refused.join(' ')).toContain('creditOfSharesDate');
      expect(details).not.toHaveProperty('initiationOfRefundsDate');
      expect(details).not.toHaveProperty('creditOfSharesDate');
    });

    it('keeps right dates, after close', async () => {
      process.env.WRITE_GATE_ENFORCE_NEW_FIELDS = 'enforce';
      const { refused, details } = await run('2000-01-01');
      expect(refused).toEqual([]);
      expect(details.initiationOfRefundsDate).toBeDefined();
    });
  });

  // The stored dates are this job's own, so the page would replace them.
  describe.each(['off', 'enforce'])('a later page date against a good stored one, switch %s', (mode) => {
    afterEach(() => { delete process.env.WRITE_GATE_ENFORCE_NEW_FIELDS; });
    const run = async (ipos: { closeDate: string; allotmentDate: string | null }) => {
      if (mode === 'enforce') process.env.WRITE_GATE_ENFORCE_NEW_FIELDS = 'enforce';
      const apply = vi.fn(async (..._args: Parameters<StructureFillDeps['apply']>) => [] as string[]);
      const held = { initiationOfRefundsDate: '2099-02-01', creditOfSharesDate: '2099-02-01' };
      const stored: StoredStructure = { ...empty(), ipos: { ...empty().ipos, ...ipos }, details: held };
      const last: LastWritten = (_t, column) => (held as Record<string, string>)[column];
      const s = await runIssueStructureFillJob(deps(KWICK, {
        loadStored: async () => ({ stored, last, anchor: { stored: null, lastWritten: undefined, priceMin: null, priceMax: null, openDate: null } }),
        apply,
      }));
      return { refused: s.refused.map((r) => r.reason).join(' '), details: apply.mock.calls[0][1].ipo_details as Record<string, unknown> };
    };

    it('leaves the stored date when the page date is before the close date', async () => {
      const { refused, details } = await run({ closeDate: '2099-01-01', allotmentDate: null });
      expect(details).not.toHaveProperty('initiationOfRefundsDate');
      expect(details).not.toHaveProperty('creditOfSharesDate');
      expect(refused).toContain('is not after close 2099-01-01');
    });

    it('leaves the stored date when the page date is before the allotment date', async () => {
      const { refused, details } = await run({ closeDate: '2000-01-01', allotmentDate: '2099-01-01' });
      expect(details).not.toHaveProperty('initiationOfRefundsDate');
      expect(refused).toContain('is before allotment 2099-01-01');
    });

    it('still saves a real later correction', async () => {
      const { details } = await run({ closeDate: '2000-01-01', allotmentDate: '2000-01-03' });
      expect(details.initiationOfRefundsDate).toMatch(/^20\d\d-/);
      expect(details.initiationOfRefundsDate).not.toBe('2099-02-01');
      expect(details.creditOfSharesDate).not.toBe('2099-02-01');
    });
  });

  it('writes nothing from another company\'s page', async () => {
    const d = deps(RUNWAL);
    const s = await runIssueStructureFillJob(d);
    expect(s.identityMismatch).toHaveLength(1);
    expect(d.apply).not.toHaveBeenCalled();
  });
});

describe('readChittorgarhIssueStructure (fixed price page)', () => {
  it('checks the issue size against the single issue price when there is no band', () => {
    const r = readChittorgarhIssueStructure(page('chittorgarh-utazzo-services-fixed-price-detail-2026-12-24.html'));
    expect([r.totalShares, r.freshShares, r.ofsShares]).toEqual([2776000, 2776000, 0]);
    expect([r.sharesPreIssue, r.sharesPostIssue]).toEqual([7648318, 10424318]);
    expect(r.refused).toEqual([]);
  });
});

describe('share counts on another offer size than our document (apar-advertisers, 24 Dec 2026)', () => {
  const kwick = readChittorgarhIssueStructure(KWICK);
  const receipts = (value: number, docType = 'RHP') => [{ table: 'ipo_valuation', field: 'totalSharesAtCap', value: String(value), docType }];
  const counts = (p: ReturnType<typeof planIssueStructureFill>) =>
    ['sharesPostIssue', 'marketMakerShares', 'qibSharesOffered', 'retailSharesOffered'].map((c) => p.ipo_details[c]);

  it('leaves them blank and takes back its own', () => {
    const resized = { ...empty(), receipts: receipts(kwick.totalShares! - 8000) };
    const p = planIssueStructureFill(kwick, resized, nothingMine);
    expect(counts(p)).toEqual([undefined, undefined, undefined, undefined]);
    expect(p.reservationSet ?? []).toEqual([]);
    expect(p.disagreements.join()).toMatch(/our document prints an offer/);

    const own = { ...resized, details: { marketMakerShares: kwick.marketMakerShares } };
    const mine: LastWritten = (_t, f) => (f === 'marketMakerShares' ? String(kwick.marketMakerShares) : undefined);
    expect(planIssueStructureFill(kwick, own, mine).ipo_details.marketMakerShares).toBeNull();
  });

  it('writes no share count even where the document agrees, and takes back its own reservation rows (D103, Apar)', () => {
    const p = planIssueStructureFill(kwick, { ...empty(), receipts: receipts(kwick.totalShares!) }, nothingMine);
    expect(counts(p)).toEqual([undefined, undefined, undefined, undefined]);
    const rows = kwick.reservation.map((r, i) => ({ id: `r${i}`, ...r }));
    const own: LastWritten = (t) => (t === 'ipo_reservation' ? reservationFingerprint(rows) : undefined);
    expect(planIssueStructureFill(kwick, { ...empty(), reservation: rows }, own).reservationSet).toEqual([]);
  });
});

// D106: the plan lets a category count through without the filing's printed number only on the dots checks.
describe('share counts a filing prints as dots (D106)', () => {
  const runwal = readChittorgarhIssueStructure(RUNWAL);
  const net = 16398962 - 120274;
  const dots = {
    printedBlank: true, finalProspectus: false, uncheckedCorrigendum: false,
    percentages: { qib: 50, nii: 15, retail: 35 }, exchangeOffered: 16398962 - 4883605, exchangeEmployee: 120274,
  };
  const fill = (over: Partial<typeof dots>) =>
    planIssueStructureFill(runwal, empty(), nothingMine, undefined, [], { ...dots, ...over }).ipo_details;

  it('writes the page counts when the checks hold', () => {
    expect(Math.abs((8139343 / net) * 100 - 50)).toBeLessThan(0.1);
    expect(fill({})).toMatchObject({ qibSharesOffered: 8139343, niiSharesOffered: 2441804, retailSharesOffered: 5697541 });
  });

  it('writes none of them when one check fails, and says which', () => {
    expect(fill({ exchangeOffered: 1 })).not.toHaveProperty('qibSharesOffered');
    const plan = planIssueStructureFill(runwal, empty(), nothingMine, undefined, [], { ...dots, exchangeOffered: 1 });
    expect(plan.disagreements.join()).toMatch(/filing leaves blank: the total 16398962/);
  });

  it('writes no count the filing prints while a corrigendum is unchecked, and takes back its own', () => {
    const printed = ['QIB Portion Not more than 81,39,343 Equity Shares of face value of Rs 10 each'];
    const stored = { ...empty(), details: { qibSharesOffered: 8139343 } };
    const mine: LastWritten = (t, f) => (f === 'qibSharesOffered' ? '8139343' : undefined);
    const run = (uncheckedCorrigendum: boolean) =>
      planIssueStructureFill(runwal, stored, mine, undefined, printed, { ...dots, printedBlank: false, uncheckedCorrigendum }).ipo_details.qibSharesOffered;
    expect(run(false)).not.toBeNull();
    expect(run(true)).toBeNull();
  });

  it('takes back its own count once a prospectus is on file', () => {
    const stored = { ...empty(), details: { qibSharesOffered: 8139343 } };
    const mine: LastWritten = (t, f) => (f === 'qibSharesOffered' ? '8139343' : undefined);
    const plan = planIssueStructureFill(runwal, stored, mine, undefined, [], { ...dots, finalProspectus: true });
    expect(plan.ipo_details.qibSharesOffered).toBeNull();
  });
});

// D108: counts the filing does not print are written only when the page's figures prove each other and tie
// to an exchange's offered total or the filing's rupee size.
describe('share counts a filing does not print (D108)', () => {
  const page = { ...readChittorgarhIssueStructure(RUNWAL), sharesPreIssue: 100_000_000, sharesPostIssue: 110_000_000, totalShares: 15_000_000, freshShares: 10_000_000, ofsShares: 5_000_000, marketMakerShares: null, reservation: [] };
  const printed = ['Equity Shares outstanding prior to the Issue 10,00,00,000 Equity Shares\nFresh Issue [●] Equity Shares'];
  const context = { printedBlank: false, finalProspectus: false, uncheckedCorrigendum: false, percentages: null, exchangeOffered: 15_000_000, exchangeEmployee: null, priceCap: 100, lotSize: 100 };
  const run = (over: Partial<typeof context> = {}, figures: Partial<typeof page> = {}, pages = printed, receipts: NonNullable<StoredStructure['receipts']> = []) =>
    planIssueStructureFill({ ...page, ...figures }, { ...empty(), receipts }, nothingMine, undefined, pages, { ...context, ...over });

  it('writes total, fresh, sold and after when every check holds', () => {
    const plan = run();
    expect(plan.ipo_valuation).toMatchObject({ totalSharesAtCap: 15_000_000, freshSharesAtCap: 10_000_000, ofsShares: 5_000_000 });
    expect(plan.ipo_details).toMatchObject({ sharesPreIssue: 100_000_000, sharesPostIssue: 110_000_000 });
  });

  it('ties the total to the filing rupee size within one lot when no exchange total fits', () => {
    const size = (value: string) => [{ table: 'ipos', field: 'issueSize', value, docType: 'RHP' }];
    expect(run({ exchangeOffered: null }, {}, printed, size('1500000000')).ipo_valuation.totalSharesAtCap).toBe(15_000_000);
    expect(run({ exchangeOffered: null }, {}, printed, size('1500020000')).ipo_valuation).not.toHaveProperty('totalSharesAtCap');
  });

  it.each([
    ['the total ties to nothing', { exchangeOffered: 1 }, {}, printed],
    ['a prospectus is on file', { finalProspectus: true }, {}, printed],
    ['a corrigendum is unchecked', { uncheckedCorrigendum: true }, {}, printed],
    ['before plus fresh is not after', {}, { sharesPostIssue: 110_000_001 }, printed],
    ['fresh plus sold is not the total', {}, { ofsShares: 5_000_001 }, printed],
    ['the filing prints no pre-issue count', {}, {}, ['nothing here']],
    ['the filing prints another number', {}, {}, [...printed, 'Fresh Issue of 99,00,000 Equity Shares']],
    ['no filing text is stored', {}, {}, []],
    ['the cover sentence states another total', {}, {}, [...printed, 'INITIAL PUBLIC OFFER OF UP TO 1,60,00,000 EQUITY SHARES OF FACE VALUE OF ₹10']],
    ['the cover sentence states another fresh issue', {}, {}, [...printed, 'comprising a FRESH ISSUE OF UP TO\n1,10,00,000 EQUITY SHARES']],
  ])('writes none of them when %s', (_why, over, figures, pages) => {
    const plan = run(over, figures, pages);
    expect(plan.ipo_valuation).not.toHaveProperty('totalSharesAtCap');
    expect(plan.ipo_details).not.toHaveProperty('sharesPostIssue');
  });

  it('lets a disagreeing exchange total win over a fitting size, and takes back its own counts', () => {
    const size = [{ table: 'ipos', field: 'issueSize', value: '1500000000', docType: 'RHP' }];
    const stored = { ...empty(), receipts: size, valuation: { pricingEvent: 'PRICE_BAND_AD', totalSharesAtCap: 15_000_000 } };
    const mine: LastWritten = (t, f) => (f === 'totalSharesAtCap' ? '15000000' : undefined);
    const plan = planIssueStructureFill(page, stored, mine, undefined, printed, { ...context, exchangeOffered: 14_999_950 });
    expect(plan.ipo_valuation.totalSharesAtCap).toBeNull();
    expect(plan.ipo_valuation).not.toHaveProperty('freshSharesAtCap');
  });

  it.each([
    ['fresh', { valuation: { pricingEvent: 'PRICE_BAND_AD', freshSharesAtCap: 9_000_000 } }],
    ['sold', { valuation: { pricingEvent: 'PRICE_BAND_AD', ofsShares: 6_000_000 } }],
    ['after-issue', { details: { sharesPostIssue: 109_000_000 } }],
  ])("proves none beside another writer's different %s count", (_name, over) => {
    const plan = planIssueStructureFill(page, { ...empty(), ...over }, nothingMine, undefined, printed, context);
    expect(plan.ipo_valuation).not.toHaveProperty('totalSharesAtCap');
    expect(plan.ipo_valuation).not.toHaveProperty('freshSharesAtCap');
    expect(plan.ipo_details).not.toHaveProperty('sharesPostIssue');
  });
});

// OD-306(2) as amended 31 Dec 2026. Real fault: maharaja-polyfab's page total is 56,52,800, its prospectus prints
// 56,51,200, and the fill took back the 5,44,000 market maker shares that the prospectus itself prints.
describe.each([
  {
    type: 'mainboard (runwal-enterprises)', column: 'qibSharesOffered', total: 16398962, label: 'QIB Portion Not more than',
    counts: { qibSharesOffered: 8139343, niiSharesOffered: 2441804, retailSharesOffered: 5697541, employeeSharesOffered: 120274, marketMakerShares: null as number | null },
  },
  {
    type: 'NSE SME (conceptia-technologies)', column: 'marketMakerShares', total: 2601600, label: 'Market Maker Reservation Portion',
    counts: { qibSharesOffered: 1228800, niiSharesOffered: 374400, retailSharesOffered: 867200, employeeSharesOffered: null, marketMakerShares: 131200 },
  },
  {
    type: 'BSE SME (maharaja-polyfab)', column: 'marketMakerShares', total: 5651200, label: 'Market Maker Reservation Portion',
    counts: { qibSharesOffered: null, niiSharesOffered: 2547200, retailSharesOffered: 2560000, employeeSharesOffered: null, marketMakerShares: 544000 },
  },
])('a page on another offer total: $type', ({ column, total, label, counts }) => {
  const CATEGORIES = [['QIB', 'qibSharesOffered'], ['NII', 'niiSharesOffered'], ['RETAIL', 'retailSharesOffered'], ['EMPLOYEE', 'employeeSharesOffered']] as const;
  const page = {
    ...readChittorgarhIssueStructure(RUNWAL),
    totalShares: total + 1600, freshShares: total + 1600, ofsShares: 0, sharesPreIssue: null, sharesPostIssue: total * 3 + 1600,
    marketMakerShares: counts.marketMakerShares, marketMakerName: null,
    reservation: CATEGORIES.flatMap(([category, c]) => (counts[c] === null ? [] : [{ category, shares: counts[c]!, maxAllottees: 100 }])),
  };
  const value = (counts as Record<string, number | null>)[column]!;
  const row = (n: number, words = label) => `${words} ${n.toLocaleString('en-IN')} Equity Shares of face value of Rs 10 each`;
  const receipts = [{ table: 'ipo_valuation', field: 'totalSharesAtCap', value: String(total), docType: 'PROSPECTUS' }];
  const context = { printedBlank: false, finalProspectus: true, uncheckedCorrigendum: false, percentages: null, exchangeOffered: null, exchangeEmployee: null, priceCap: null, lotSize: null };
  const own = () => ({ ...empty(), receipts, details: { [column]: value } as Record<string, unknown> });
  const mine: LastWritten = (t, f) => (t === 'ipo_details' && f === column ? String(value) : undefined);
  const run = (o: { stored?: StoredStructure; newest?: string[]; all?: string[]; notice?: boolean } = {}) => {
    const newest = o.newest ?? [row(value)];
    return planIssueStructureFill(page, o.stored ?? own(), mine, undefined, o.all ?? newest, { ...context, uncheckedCorrigendum: o.notice ?? false }, newest);
  };

  it('keeps its own count that the newest filing prints on that row, and fills it when blank', () => {
    expect(run().ipo_details).not.toHaveProperty(column);
    expect(run({ stored: { ...empty(), receipts } }).ipo_details[column]).toBe(value);
    expect(run().withheld).not.toHaveProperty(column);
  });

  it('takes it back, with the reason, when the number stands only on another row', () => {
    const p = run({ newest: [row(value, 'Anchor Investor Portion')] });
    expect(p.ipo_details[column]).toBeNull();
    expect(p.withheld[column]).toMatch(/does not print it on its row/);
    expect(p.disagreements.join()).toContain(`${column} withheld`);
  });

  it('takes it back when its row carries two different figures', () => {
    expect(run({ newest: [row(value), row(value + 1600)] }).ipo_details[column]).toBeNull();
  });

  it('takes it back when the newest filing has another figure than an older one', () => {
    const p = run({ newest: [row(value + 1600)], all: [row(value), row(value + 1600)] });
    expect(p.ipo_details[column]).toBeNull();
  });

  it('takes it back when only an older filing prints it, or an older filing prints another figure', () => {
    expect(run({ newest: ['nothing on this page'], all: [row(value)] }).ipo_details[column]).toBeNull();
    const p = run({ newest: [row(value)], all: [row(value + 1600), row(value)] });
    expect(p.ipo_details[column]).toBeNull();
    expect(p.withheld[column]).toMatch(/another filing/);
  });

  it('takes it back while a correction notice is unchecked', () => {
    const p = run({ notice: true });
    expect(p.ipo_details[column]).toBeNull();
    expect(p.withheld[column]).toMatch(/correction notice/);
  });

  it('keeps nothing else from the page: not the after-issue count, the applicant counts or an unprinted count', () => {
    const p = run({ stored: { ...empty(), receipts } });
    expect(Object.keys(p.ipo_details).filter((c) => /SharesOffered|sharesPostIssue|marketMakerShares|Allottees/.test(c))).toEqual([column]);
  });

  it('shows no parts that add to more than the filing total', () => {
    const other = column === 'qibSharesOffered' ? 'niiSharesOffered' : 'qibSharesOffered';
    const stored = own();
    stored.details![other] = total;
    const p = run({ stored });
    expect(p.ipo_details[column]).toBeNull();
    expect(p.withheld[column]).toMatch(/more than the filing/);
  });
});

describe('the fresh share count is not the offer total', () => {
  const sme = readChittorgarhIssueStructure(KWICK);
  const page = { ...sme, totalShares: 5641600, freshShares: 4641600, ofsShares: 1000000 };
  const receipt = (field: string, value: number) => ({ table: 'ipo_valuation', field, value: String(value), docType: 'PROSPECTUS' });

  it('raises no clash when the document read only the fresh count and it agrees', () => {
    const p = planIssueStructureFill(page, { ...empty(), receipts: [receipt('sharesAtCap', 4641600)] }, nothingMine);
    expect(p.disagreements.join()).not.toMatch(/our document prints an offer/);
  });

  it('raises the clash, naming the total, when both are read and the total differs', () => {
    const p = planIssueStructureFill(page, { ...empty(), receipts: [receipt('sharesAtCap', 4640000), receipt('totalSharesAtCap', 5640000)] }, nothingMine);
    expect(p.disagreements[0]).toMatch(/offer of 5640000/);
  });

  // An offer for sale: the fresh count can agree while the page's total is wrong.
  it('raises the clash when the fresh count agrees and the total differs, and takes back its own counts', () => {
    const stored = { ...empty(), receipts: [receipt('sharesAtCap', 4641600), receipt('totalSharesAtCap', 5600000)], details: { marketMakerShares: 283200 } };
    const mine: LastWritten = (t, f) => (t === 'ipo_details' && f === 'marketMakerShares' ? '283200' : undefined);
    const p = planIssueStructureFill({ ...page, marketMakerShares: 283200 }, stored, mine);
    expect(p.disagreements[0]).toMatch(/offer of 5600000/);
    expect(p.ipo_details.marketMakerShares).toBeNull();
  });

  it("takes the prospectus total over an RHP total equal to the page's", () => {
    const rhp = { ...receipt('totalSharesAtCap', 5641600), docType: 'RHP' };
    const p = planIssueStructureFill(page, { ...empty(), receipts: [rhp, receipt('totalSharesAtCap', 5600000)] }, nothingMine);
    expect(p.disagreements[0]).toMatch(/offer of 5600000/);
  });

  it("lets an agreeing prospectus fresh count outrank an older total only when nothing is offered for sale", () => {
    const older = { ...receipt('totalSharesAtCap', 5600000), docType: 'RHP' };
    const stored = { ...empty(), receipts: [older, receipt('sharesAtCap', 5641600)] };
    const freshOnly = { ...page, freshShares: 5641600, ofsShares: 0 };
    expect(planIssueStructureFill(freshOnly, stored, nothingMine).disagreements.join()).not.toMatch(/our document prints an offer/);
    const withSale = { ...stored, receipts: [older, receipt('sharesAtCap', 4641600)] };
    expect(planIssueStructureFill(page, withSale, nothingMine).disagreements[0]).toMatch(/offer of 5600000/);
  });

  it("does not let a superseded prospectus total unsettle the current one", () => {
    const current = { ...receipt('totalSharesAtCap', 5641600), isActive: true };
    const superseded = { ...receipt('totalSharesAtCap', 5600000), isActive: false };
    const p = planIssueStructureFill(page, { ...empty(), receipts: [current, superseded] }, nothingMine);
    expect(p.disagreements.join()).not.toMatch(/our document prints/);
    const both = planIssueStructureFill(page, { ...empty(), receipts: [current, { ...superseded, isActive: true }] }, nothingMine);
    expect(both.disagreements[0]).toMatch(/two different offer totals/);
  });

  it.each([
    ['the page split is unread', { freshShares: null, ofsShares: null }, []],
    ['an older filing read an offer for sale', { freshShares: 5641600, ofsShares: 0 }, [{ ...receipt('ofsShares', 1080000), docType: 'RHP' }]],
  ])('keeps the older total when %s', (_why, split, extra) => {
    const receipts = [{ ...receipt('totalSharesAtCap', 6721600), docType: 'RHP' }, receipt('sharesAtCap', 5641600), ...extra];
    const p = planIssueStructureFill({ ...page, ...split }, { ...empty(), receipts }, nothingMine);
    expect(p.disagreements[0]).toMatch(/offer of 6721600/);
  });
});

describe.each([
  ['mainboard', 'qibSharesOffered', 'niiSharesOffered', 'QIB Portion', 'Non-Institutional Portion'],
  ['NSE SME and BSE SME', 'niiSharesOffered', 'retailSharesOffered', 'Non-Institutional Portion', 'Retail Portion'],
] as const)("a row label with no number (%s)", (_type, field, neighbour, label, other) => {
  it("does not take the number of the next category's row", () => {
    const pages = [`${label}\n${other} 15,00,000 Equity Shares`];
    expect(shareCountProven(pages, field, 1500000)).toBe(false);
    expect(shareCountProven(pages, neighbour, 1500000)).toBe(true);
  });

  it.each([`of which: Anchor Investor Portion`, `\u2022 ${other}`, `Fresh Issue`, `Equity Shares outstanding after the Issue`])('does not read past a row opened by "%s"', (opener) => {
    expect(shareCountProven([`${label}\n${opener} 15,00,000 Equity Shares`], field, 1500000)).toBe(false);
  });

  it('still takes a number that wraps to the next line', () => {
    expect(shareCountProven([`${label} Not less than\n15,00,000 Equity Shares`], field, 1500000)).toBe(true);
    expect(shareCountProven([`${label} 15,00,000\nEquity Shares`], field, 1500000)).toBe(true);
  });
});
