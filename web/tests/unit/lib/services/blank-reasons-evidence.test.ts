import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankEvidence, fixedPriceStated, loadBlankReasons, typeNotApplicableFields, valueRules } from '@/lib/services/blank-reasons-read';
import { groupBlankReasons } from '@/lib/ipo-detail/blank-reason';
import { EXTRACTOR_VERSION } from '../../../../../scraper/src/services/extractor-version-floors';

vi.mock('@/lib/db', () => ({ db: { select: () => { throw new Error('relation is unreadable'); } } }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));

const absent = (over: Record<string, unknown> = {}) => ({
  tableName: 'peer_companies', fieldName: 'companyName', ruleId: 'NOT_PRINTED', documentId: 'rhp',
  cause: 'RHP peer_companies: peer_comparison_issuer_states_no_listed_peers', ...over,
});
const rhp = { id: 'rhp', type: 'RHP', extractionStatus: 'COMPLETED', isActive: true };
const current = { documentId: 'rhp', extractorVersion: EXTRACTOR_VERSION };
const evidence = (over: Record<string, unknown> = {}) =>
  blankEvidence({ failures: [absent()], documents: [rhp], reads: [current], plan: [], ...over } as Parameters<typeof blankEvidence>[0]);

describe('blankEvidence (OD-312)', () => {
  it('accepts an absence the current reader recorded from the offer document', () => {
    expect([...evidence().statedAbsent]).toEqual(['peers']);
    expect(evidence().unconfirmed.size).toBe(0);
  });

  it('does not accept an absence recorded by an older reader', () => {
    expect(evidence({ reads: [{ documentId: 'rhp', extractorVersion: 'extract_filing.py@2026-09-01' }] }).statedAbsent.size).toBe(0);
    expect(evidence({ reads: [] }).statedAbsent.size).toBe(0);
  });

  it('does not accept a reader miss, a draft, or an RHP once the prospectus is in', () => {
    expect(evidence({ failures: [absent({ cause: 'RHP peer_companies: peer_comparison_table_not_in_document' })] }).statedAbsent.size).toBe(0);
    expect(evidence({ documents: [{ ...rhp, type: 'DRHP' }] }).statedAbsent.size).toBe(0);
    expect(evidence({ documents: [rhp, { ...rhp, id: 'p', type: 'PROSPECTUS' }] }).statedAbsent.size).toBe(0);
  });

  it('judges a field by its newest record, and a refusal is unconfirmed', () => {
    const refused = absent({ ruleId: 'EXTRACTION_FAILED' });
    const e = evidence({ failures: [refused, absent()] });
    expect([e.statedAbsent.size, [...e.unconfirmed]]).toEqual([0, ['peers']]);
  });

  it('a value any source gave makes the field unconfirmed, never absent', () => {
    const plan = [
      { tableName: 'peer_companies', fieldName: 'company_name', state: 'NOT_AVAILABLE_YET', answers: [{ source: 'CHITTORGARH', outcome: 'SUPPLIED' }] },
      { tableName: 'ipos', fieldName: 'lot_size', state: 'SUPPLIED', answers: null },
    ];
    expect([...evidence({ plan }).unconfirmed].sort()).toEqual(['ipos.lotSize', 'ipos.minInvestment', 'peers']);
  });

  it('reads a pure offer for sale, a loss and no promoter as not applicable', () => {
    const failures = [
      absent({ tableName: 'promoters', fieldName: 'name', cause: 'RHP promoter_names: promoters_issuer_states_no_identifiable_promoter' }),
      absent({ tableName: 'ipo_details', fieldName: 'freshIssue', cause: 'RHP fresh_issue: no_fresh_issue_pure_offer_for_sale' }),
    ];
    expect([...evidence({ failures }).valueNotApplicable].sort()).toEqual(['ipo_details.freshIssue', 'promoterHolding', 'promoters']);
  });
});

describe('value and type rules', () => {
  it('a wholly fresh issue has no offer for sale, and the reverse', () => {
    expect([...valueRules({ issueSize: 100, fresh: 100, ofs: null })].sort()).toEqual(['ipo_details.ofsIssue', 'sellingShareholders']);
    // R2184-B2: an SME's fresh leg leaves out the market maker; its stored, sourced zero is the answer.
    expect([...valueRules({ issueSize: 100, fresh: 95, ofs: 0, sourcedZero: new Set(['ofsIssue']) })].sort()).toEqual(['ipo_details.ofsIssue', 'sellingShareholders']);
    expect([...valueRules({ issueSize: 100, fresh: 0, ofs: 95, sourcedZero: new Set(['freshIssue']) })]).toEqual(['ipo_details.freshIssue']);
    expect(valueRules({ issueSize: 100, fresh: 95, ofs: 0 }).size).toBe(0);
    expect([...valueRules({ issueSize: 100, fresh: null, ofs: 100 })]).toEqual(['ipo_details.freshIssue']);
    expect(valueRules({ issueSize: 100, fresh: 60, ofs: null }).size).toBe(0);
  });

  it('a mainboard IPO has no market maker and an SME IPO no employee discount', () => {
    const mainboard = typeNotApplicableFields({ segment: 'MAINBOARD', offeringType: 'IPO', listingExchanges: ['NSE', 'BSE'] });
    expect(mainboard.has('ipo_details.marketMakerName')).toBe(true);
    expect(mainboard.has('ipo_details.employeeDiscount')).toBe(false);
    expect(typeNotApplicableFields({ segment: 'SME', offeringType: 'IPO', listingExchanges: ['NSE'] }).has('ipo_details.employeeDiscount')).toBe(true);
  });
});

describe('fixedPriceStated (no anchor round)', () => {
  const nse = { source: 'NSE', witnesses: null };
  const at = (over: Record<string, unknown> = {}) =>
    fixedPriceStated({ issueType: 'FIXED_PRICE', priceMin: 100, priceMax: 100, provenance: nse, ...over });

  it('is true when the exchange says fixed price', () => {
    expect(at()).toBe(true);
    expect(at({ provenance: { source: 'DRHP', witnesses: [{ source: 'BSE', value: 'FIXED_PRICE', outcome: 'SUPPLIED' }] } })).toBe(true);
  });

  it('is true when an offer document gave the type and the prospectus or RHP is on file', () => {
    expect(at({ provenance: { source: 'DRHP', witnesses: null }, finalDocumentFiled: true })).toBe(true);
    expect(at({ provenance: { source: 'DRHP', witnesses: null }, finalDocumentFiled: false })).toBe(false);
    expect(at({ provenance: { source: 'CHITTORGARH', witnesses: null }, finalDocumentFiled: true })).toBe(false);
    expect(at({ provenance: { source: 'DRHP', witnesses: [{ source: 'NSE', value: 'BOOK_BUILDING' }] }, finalDocumentFiled: true })).toBe(false);
  });

  it('states nothing when the type is missing, not from an exchange, or doubtful', () => {
    expect(at({ issueType: null })).toBe(false);
    expect(at({ issueType: 'BOOK_BUILDING' })).toBe(false);
    expect(at({ provenance: null })).toBe(false);
    expect(at({ provenance: { source: 'CHITTORGARH', witnesses: null } })).toBe(false);
    expect(at({ priceMin: 95, priceMax: 100 })).toBe(false);
    expect(at({ provenance: { source: 'NSE', witnesses: [{ source: 'BSE', value: 'BOOK_BUILDING', outcome: 'SUPPLIED' }] } })).toBe(false);
  });
});

describe('loadBlankReasons', () => {
  it('R2184-W1: when the evidence cannot be read every blank is unconfirmed, never a stronger claim', async () => {
    const reasons = await loadBlankReasons(
      { id: '00000000-0000-4000-8000-000000000001', status: 'UPCOMING', segment: 'MAINBOARD', offeringType: 'IPO', listingExchanges: ['NSE'] },
      { financialData: null, statements: [] }
    );
    expect(reasons['ipos.priceRangeMax']).toBe('UNCONFIRMED');
    expect(new Set(Object.values(reasons))).toEqual(new Set(['UNCONFIRMED']));
  });
});

describe('blankEvidence: objects of the issue', () => {
  const row = (ruleId: string, cause: string) => ({ tableName: 'ipos', fieldName: 'objectives', ruleId, documentId: rhp.id, cause });
  it('a pure offer for sale makes the objects not applicable', () => {
    const e = evidence({ failures: [row('NOT_PRINTED', 'RHP objects_of_offer: no_fresh_issue_pure_offer_for_sale')] });
    expect([...e.valueNotApplicable]).toEqual(['ipos.objectives']);
    expect([...e.unconfirmed]).toEqual([]);
  });
  it('figures that differ in the filing carry the page', () => {
    const e = evidence({ failures: [row('EXTRACTION_FAILED', 'RHP objects_table: objects_figures_differ_between_pages (page 24)')] });
    expect([...e.filingDisagrees]).toEqual([['ipos.objectives', 24]]);
    expect([...e.unconfirmed]).toEqual([]);
  });
  it('an older reader proves nothing', () => {
    const e = evidence({ failures: [row('EXTRACTION_FAILED', 'RHP objects_table: objects_figures_differ_between_pages (page 24)')], reads: [] });
    expect(e.filingDisagrees.size).toBe(0);
    expect([...e.unconfirmed]).toEqual(['ipos.objectives']);
  });
});

describe('the note never names what the page shows (E-c38-untrue-page-statements)', () => {
  const ipo = {
    id: 'i', status: 'UPCOMING', segment: 'MAINBOARD', offeringType: 'IPO', openDate: '2026-12-28', priceRangeMax: 57,
    listingExchanges: ['NSE'], documents: [], ipoDetails: {},
  };
  const year = { epsBasic: '3.85', epsDiluted: '3.85', ronw: '20.02', roce: '15.11', debtToEquity: '0.92' };
  const load = (over: Record<string, unknown> = {}) =>
    loadBlankReasons(ipo as unknown as Parameters<typeof loadBlankReasons>[0], {
      financialData: null, statements: [year], ...over,
    } as Parameters<typeof loadBlankReasons>[1]);

  beforeEach(() => { vi.stubEnv('ENABLE_DOCUMENT_FINANCIAL_TABLES', 'true'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('drops ratios the yearly tables print, and price to book the valuation card prints', async () => {
    const reasons = await load({ priceToBook: 2.7 });
    for (const key of ['financial_data.eps', 'financial_data.roe', 'financial_data.roce', 'financial_data.debtToEquity', 'financial_data.priceToBook']) {
      expect(reasons).not.toHaveProperty([key]);
    }
  });

  it('keeps a ratio no table prints', async () => {
    const reasons = await load({ statements: [{ ...year, roce: null }] });
    expect(reasons['financial_data.roce']).toBe('UNCONFIRMED');
    expect(reasons['financial_data.priceToBook']).toBe('UNCONFIRMED');
  });

  it('keeps ROCE and debt to equity in the note where the document tables are switched off', async () => {
    vi.stubEnv('ENABLE_DOCUMENT_FINANCIAL_TABLES', 'false');
    const reasons = await load();
    expect(reasons).toHaveProperty(['financial_data.roce']);
    expect(reasons).toHaveProperty(['financial_data.debtToEquity']);
  });

  it('drops return on equity where the table works it out from profit and net worth', async () => {
    const worked = { fiscalYear: 2026, periodEnd: '2026-03-31', unit: 'CRORE', pat: '7.04', netWorth: '16.37', revenue: '50', ronw: null, roe: null };
    const reasons = await load({ statements: [worked] });
    expect(reasons).not.toHaveProperty(['financial_data.roe']);
  });

  it('drops return on equity where the key figures tile prints the stored RoNW', async () => {
    const reasons = await load({ statements: [], financialData: { ronw: '18.40' } });
    expect(reasons).not.toHaveProperty(['financial_data.roe']);
  });

  it('says only the holding after the issue is missing when the one before is shown', async () => {
    const reasons = await load({ financialData: { promoterHoldingPreIssue: '100.00', promoterHoldingPostIssue: null } });
    expect(reasons.onlyAfterIssue).toBe(true);
    expect(groupBlankReasons(reasons, new Set()).flatMap((g) => g.labels)).toContain('Promoter holding after the issue');
  });
});
