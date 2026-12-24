/**
 * OD-332 / B5: with a share-figure notice on file, no filing of any type writes a share count, an issue
 * amount, a post-issue count or a market capitalisation. The check is on the column NAME over every write
 * and every field the persister reads, so a new column of this class fails here until it is held.
 */
import fs from 'node:fs';
import { describe, it, expect, vi } from 'vitest';

const upserts = vi.hoisted(() => [] as unknown[][]);
vi.mock('../../../src/services/data-persister.js', () => ({
  upsertIPO: vi.fn(async (...args: unknown[]) => {
    upserts.push(args.slice(1, 2));
    return 'ipo-id';
  }),
}));
vi.mock('../../../src/services/reread-answer-clear.js', async (original) => ({
  ...(await original<typeof import('../../../src/services/reread-answer-clear.js')>()),
  clearRereadAnswers: vi.fn(async () => ({ cleared: [], held: [], notOlderRead: [], keptHoldBack: [], reopenedPlanRowIds: [] })),
}));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistFilingExtraction, type FilingDocType, type FilingPersisterDeps } from '../../../src/services/filing-persister';
import { SHARE_FACT_SWITCHES, shareFactSwitches } from '../../../src/services/filing-share-facts';
import cells from '../../fixtures/issue-share-facts/cells.json';

const DOC_TYPES: FilingDocType[] = ['PRICE_BAND_AD', 'RHP', 'DRHP', 'PROSPECTUS'];
const OFFER_FIGURE = /shares|mcap|marketCap|^issueSize$|^freshIssue$|^ofsIssue$|^allocationPct$/i;
/** Holdings from before the offer: a notice about the offer does not revise them. */
const NOT_AN_OFFER_FIGURE = new Set(['promoterSharesHeld', 'sharesHeld']);

const source = ['filing-persister', 'filing-clearable-columns', 'filing-share-facts']
  .map((name) => fs.readFileSync(new URL(`../../../src/services/${name}.ts`, import.meta.url), 'utf8'))
  .join('\n');
const RESERVATION_CELLS = /^rsv_/;
const READ_NAMES = [
  ...source.matchAll(/\b(?:num|str|bool|trusted|read)\((?:extraction, )?'([a-z0-9_]+)'/g),
  ...source.matchAll(/\['(?:ipos|ipo_details|financial_data)', '\w+', '([a-z0-9_]+)'\]/g),
  ...source.matchAll(/\['(rsv_\w+)', '/g),
].map((m) => m[1]);

const field = (value: unknown) => ({ value, page: 1, quote: `printed ${value}`, source_text: 'TEXT', check: { passed: true, name: 'cover_arithmetic' } });
const FIELDS = {
  ...Object.fromEntries(READ_NAMES.filter((name) => !RESERVATION_CELLS.test(name)).map((name) => [name, field(1000)])),
  ...(cells as Record<string, Record<string, unknown>>)['paptech-corp-ltd-rhp'],
  price_band_floor: field(100),
  price_band_cap: field(100),
  lot_size: field(1200),
  qib_pct: field(1.03),
  nii_pct: field(34.98),
  retail_pct: field(63.99),
  fresh_issue_amount: field(3996),
  ofs_amount: field(0),
  ofs_amount_at_cap: field(0),
  ofs_shares: field(0),
  total_offer_amount_at_cap: field(3996),
  cin: field('U12345MH2010PLC123456'),
  promoter_holding_pre_pct: field(80),
  promoter_holding_post_pct: field(60),
  net_worth_by_fy: field({ 2025: 500 }),
};

/** A writer object whose every method records what it was given. */
const recorder = (log: unknown[][], own: Record<string, unknown> = {}) =>
  new Proxy(own, {
    get: (target, key: string) =>
      (target[key] ??= vi.fn(async (...args: unknown[]) => {
        if (!/^(find|list|get)/.test(key)) log.push(args);
        if (/^(list|findByCin)/.test(key)) return [];
        return /^(find|get)/.test(key) ? null : args[0];
      })),
  });

/** Every column of the class that was given a value, anywhere in the writes. */
function offerFigures(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => offerFigures(v, found));
  else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (OFFER_FIGURE.test(key) && !NOT_AN_OFFER_FIGURE.has(key) && v !== null && v !== undefined) found.add(key);
      offerFigures(v, found);
    }
  }
  return found;
}

async function written(docType: FilingDocType, corrigendum: boolean): Promise<Set<string>> {
  const log: unknown[][] = [];
  upserts.length = 0;
  const writer = () => recorder(log);
  const deps = {
    ipoRepository: recorder(log, {
      findById: vi.fn(async () => ({
        id: 'ipo', companyName: 'Paptech Corp Limited', slug: 'paptech-corp-ltd', segment: 'SME', offeringType: 'IPO',
        status: 'OPEN', priceRangeMin: 100, priceRangeMax: 100, lotSize: 1200, issueSize: null,
      })),
    }),
    financialStatements: writer(),
    ipoValuation: writer(),
    promoters: writer(),
    intermediaries: writer(),
    brlmTrackRecord: writer(),
    peerCompanies: writer(),
    financialData: writer(),
    reservation: writer(),
    sellingShareholders: writer(),
    shareholding: writer(),
    riskFactors: writer(),
    ipoDetailsWriter: recorder(log),
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    ocrPrecedence: { documentRef: vi.fn(async () => null), textReceipts: vi.fn(async () => []), tableReceipts: vi.fn(async () => []), storedDetails: vi.fn(async () => null), finalDocumentRead: vi.fn(async () => false), corrigendumOnFile: vi.fn(async () => corrigendum), splitCorrigendumOnFile: vi.fn(async () => corrigendum) },
    textFactSwitches: { about: true, strengths: true, sellingShareholders: true, objectsQuoted: true },
    shareFactSwitches: shareFactSwitches(Object.fromEntries(Object.values(SHARE_FACT_SWITCHES).map((name) => [name, 'true']))),
  } as unknown as FilingPersisterDeps;

  await persistFilingExtraction(
    'ipo',
    { doc_type: docType, source_doc: 'x.pdf', pages: 4, extraction_status: 'OK', unit: 'lakhs', fiscal_years: [2025, 2024], fields: FIELDS } as never,
    { docType, apply: true, documentId: 'newer' },
    deps
  );
  return offerFigures([log, upserts]);
}

// Hold and apply differ only in what the apply step does with stored rows; the persister holds in both.
describe('filing-persister: no offer figure while a correction notice is on file', () => {
  it.each(DOC_TYPES)('%s writes none', async (docType) => {
    const without = await written(docType, false);
    // Not vacuous: without a notice this document does write figures of the class.
    expect(without.size).toBeGreaterThan(0);
    console.log(docType, [...without].sort().join(' '));
    expect([...(await written(docType, true))]).toEqual([]);
  });
});
