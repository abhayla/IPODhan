import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NEW_FIELDS } from './new-field-registry';

// D56: every writer of the new page fields runs the new-field check. This ratchet fails when a write
// of one of their tables appears that is not listed here with where its check is. The `ipos` columns
// are not scanned: `gateWrite` sees them and door-enforcement.test.ts ratchets its doors.

const ROOT = path.resolve(__dirname, '../../../..');
const TREES = ['packages/shared/src', 'scraper/src', 'web/app', 'web/lib'];
const TABLES = [...new Set(NEW_FIELDS.flatMap((f) => Object.keys(f.storage)))].filter((t) => t !== 'ipos');
const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

const WRITE_SITES = [
  new RegExp(String.raw`\.(?:insert|update)\(\s*(?:schema\.)?(?:${TABLES.map(camel).join('|')})\b`, 'g'),
  new RegExp(String.raw`\b(?:INSERT\s+INTO|UPDATE)\s+"?(?:${TABLES.join('|')})\b`, 'g'),
  /\.(?:createSnapshot|writeDayPrices|writeChildRowFields|writeShareAction|replaceForIpo)\(|\bcreateAnchorInvestors\(/g,
  /\b(?:financialStatements|ipoValuation|ipoDetailsWriter)\.upsert(?=\()/g,
];

type Listed = { writers: string[] } & ({ check: string } | { none: string });

const R = 'packages/shared/src/repositories';
const S = 'scraper/src/services';
const WRITERS: Record<string, Listed> = {
  // Repository methods: the check is at their caller.
  [`${R}/financial-statements-repository.ts`]: { writers: ['upsert > financialStatements'], check: `${S}/filing-persister.ts` },
  [`${R}/ipo-valuation-repository.ts`]: { writers: ['upsert > ipoValuation'], check: `${S}/filing-persister.ts` },
  [`${R}/subscription-repository.ts`]: { writers: ['createSnapshot > subscriptions'], check: `${S}/data-persister.ts` },
  [`${R}/shareholding-repository.ts`]: { writers: ['replaceForIpo > ipoShareholding'], check: `${S}/shareholding-persist.ts` },
  // writeShareAction is exempt from price_block: share_action_ex_date and share_action_note are a bonus or split
  // read from the exchanges' own corporate-action fields (share-action-store.ts), and that check is about the
  // day and since-listing prices only.
  [`${R}/listing-performance-repository.ts`]: {
    writers: ['upsert > listingPerformance', 'writeDayPrices > listingPerformance', 'writeShareAction > listingPerformance'],
    check: `${R}/listing-performance-repository.ts`,
  },
  [`${R}/ipo-repository.ts`]: { writers: ['mirrorListingExchangesToDetails > ipoDetails', 'writeDetailsExchanges > ipoDetails'], none: 'ipo_details.exchanges only, not a new field' },
  'scraper/src/repositories/anchor-investor-repository.ts': { writers: ['create > anchorInvestors', 'update > anchorInvestors'], check: `${S}/anchor-persister.ts` },
  'scraper/src/repositories/peer-company-repository.ts': {
    writers: ['batchCreate > peerCompanies', 'create > peerCompanies', 'replaceForIpo > peerCompanies'],
    check: `${S}/filing-persister.ts`,
  },
  'scraper/src/repositories/reservation-repository.ts': { writers: ['replaceForIpo > ipoReservation'], check: `${S}/filing-share-facts.ts` },
  'scraper/src/repositories/selling-shareholder-repository.ts': { writers: ['replaceForIpo > ipoSellingShareholders'], check: `${S}/filing-text-facts.ts` },
  // Services.
  'packages/shared/src/services/admin-field-write.ts': {
    writers: ['reworkListingGain > listingPerformance', 'writeAdminListingFigures > listingPerformance'],
    check: 'packages/shared/src/services/admin-field-write.ts',
  },
  // D233: listing price, open and gain from the exchange daily file.
  'packages/shared/src/services/exchange-override.ts': { writers: ['applyExchangeListingPrice > listingPerformance'], none: 'no new-field rule covers the listing price, open or gain' },
  'packages/shared/src/services/admin-list-write.ts': { writers: ['writeList > anchorInvestors'], check: 'packages/shared/src/services/admin-list-write.ts' },
  // D94: the plan is gated (`gatePlan`) before `apply` writes it.
  [`${S}/chittorgarh-offer-fill.ts`]: { writers: ['makeChittorgarhOfferFillDeps > writeChildRowFields'], check: `${S}/chittorgarh-offer-fill.ts` },
  // OD-319: blank categories only, each through the subscription check.
  [`${S}/chittorgarh-sme-category-fill.ts`]: { writers: ['makeChittorgarhSmeCategoryDeps > subscriptions'], check: `${S}/chittorgarh-sme-category-fill.ts` },
  // The anchor row holds totals only (no investor list): `planAnchorFill` checks shares times price.
  [`${S}/chittorgarh-issue-structure-fill.ts`]: { writers: ['makeIssueStructureFillDeps > anchorInvestors', 'makeIssueStructureFillDeps > ipoReservation', 'makeIssueStructureFillDeps > ipoSellingShareholders', 'makeIssueStructureFillDeps > writeChildRowFields'], check: `${S}/chittorgarh-issue-structure-fill.ts` },
  [`${S}/chittorgarh-issuer-contact-fill.ts`]: { writers: ['makeIssuerContactJobDeps > ipoDetails'], check: `${S}/chittorgarh-issuer-contact-fill.ts` },
  [`${S}/daily-close-store.ts`]: { writers: ['reworkDayPrices > writeDayPrices'], check: `${R}/listing-performance-repository.ts` },
  // A bonus or split from the exchanges' corporate actions: the exemption above.
  // A refused figure is only ever set to NULL, so there is no value to check.
  [`${S}/refused-valuation-clear.ts`]: { writers: ['clearRefusedValuation > ipo_valuation'], none: 'clear only, writes NULL' },
  // The intraday listing price, open, gain and close into blanks only: no column of price_block.
  [`${S}/listing-day-price-store.ts`]: { writers: ['listingDayQuoteWriter > listingPerformance'], none: 'no new-field rule covers the listing price, open, gain or close' },
  [`${S}/share-action-store.ts`]: { writers: ['shareActionDeps > writeShareAction'], none: 'no new-field rule covers share_action_*' },
  [`${S}/data-consolidation-orchestrator.ts`]: { writers: ['consolidatedUpsertChildRows > writeChildRowFields'], check: `${S}/data-consolidation-orchestrator.ts` },
  [`${S}/data-persister.ts`]: {
    writers: ['createAnchorInvestors > createAnchorInvestors', 'createPeerCompanies > replaceForIpo', 'createSubscriptionSnapshot > createSnapshot'],
    check: `${S}/data-persister.ts`,
  },
  // makeIpoDetailsWriter is called by the persister (checked there) or writes no new field (fresh/OFS, issue type).
  [`${S}/filing-persist-deps.ts`]: { writers: ['blankUnverifiedPair > ipoDetails', 'makeIpoDetailsWriter > ipoDetails'], check: `${S}/filing-persister.ts` },
  [`${S}/filing-persister.ts`]: { writers: ['persistFilingExtraction > replaceForIpo', 'persistFilingExtraction > upsert'], check: `${S}/filing-persister.ts` },
  [`${S}/market-maker-fill.ts`]: { writers: ['makeMarketMakerFillDeps > writeChildRowFields'], check: `${S}/market-maker-fill.ts` },
  // Web copies and one-off code.
  'web/lib/repositories/anchor-investor-repository.ts': {
    writers: ['create > anchorInvestors', 'upsert > anchorInvestors'],
    none: 'the admin route writes totals and bid date only; no rule covers them',
  },
  'web/lib/repositories/ipo-details-repository.ts': { writers: ['upsert > ipoDetails'], none: 'no caller writes through it' },
  'web/lib/repositories/listing-performance-repository.ts': {
    writers: ['batchUpsert > listingPerformance', 'upsert > listingPerformance', 'upsertUnmatched > listingPerformance'],
    none: 'web only reads through it',
  },
  'web/lib/repositories/subscription-repository.ts': { writers: ['createSnapshot > subscriptions'], none: 'web only reads through it' },
  'scraper/src/jobs/anchor-investors-job.ts': {
    writers: ['backfillAnchorInvestorForIPO > createAnchorInvestors', 'runAnchorInvestorsJob > createAnchorInvestors'],
    none: 'not live: imported nowhere',
  },
  'scraper/src/scripts/scrape-coolcaps.ts': { writers: ['scrapeCoolCaps > subscriptions'], none: 'not live: hand-run one-off script' },
};

const CHECK_CALL = /\b(?:gateNewFieldWrite|gateStoredNewFields|gateStoredChildColumns|gateNewFields|gateWrite|checkNewFieldValue)\(/;

function sources(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return ['node_modules', 'dist', '.next', '__tests__', 'tests'].includes(e.name) ? [] : sources(rel);
    return /\.tsx?$/.test(e.name) && !/\.(test|spec)\.|\.d\.ts$/.test(e.name) ? [rel] : [];
  });
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<![:'"`\\])\/\/.*$/gm, '');
const read = (file: string) => stripComments(readFileSync(path.join(ROOT, file), 'utf8'));
// A writer is named `function > what it writes`: the nearest top-level or class-level function or method
// above the write, and the table or repository method. More writes of the same thing in it add nothing.
const DECLARES = new RegExp(
  [
    String.raw`^(?:  )?(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)`,
    String.raw`^(?:export\s+)?(?:const|let)\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?\([^\n]*(?:=>|\($)`,
    String.raw`^(?:  )?(?:(?:private|public|protected|static)\s+)*(?:async\s+)?(?!(?:if|for|while|switch|catch|return)\b)([A-Za-z_]\w*)(?:<[^>\n]*>)?\([^\n]*\)(?::[^;=\n]*)?\s*\{[ \t]*$`,
    String.raw`^(?:  )?(?:(?:private|public|protected|static)\s+)*async\s+([A-Za-z_]\w*)\($`,
  ].join('|'),
  'gm'
);

const written = (match: string) => /(\w+)\W*$/.exec(match)![1];

function writerNames(text: string): string[] {
  const declared = [...text.matchAll(DECLARES)].map((m) => ({ at: m.index!, name: m.slice(1).find(Boolean)! }));
  const sites = WRITE_SITES.flatMap((re) => [...text.matchAll(re)].map((m) => ({ at: m.index!, what: written(m[0]) })));
  return [...new Set(sites.map((s) => `${declared.filter((d) => d.at < s.at).pop()?.name ?? '(module)'} > ${s.what}`))].sort();
}

describe('new-field writer ratchet (D56)', () => {
  const found = Object.fromEntries(TREES.flatMap(sources).map((f) => [f, writerNames(read(f))] as const).filter(([, names]) => names.length > 0));

  it('every function that writes a new-field table is listed with its check', () => {
    expect(found).toEqual(Object.fromEntries(Object.entries(WRITERS).map(([f, w]) => [f, [...w.writers].sort()])));
  });

  it('every listed check file really calls a check', () => {
    const missing = Object.values(WRITERS).flatMap((w) => ('check' in w && !CHECK_CALL.test(read(w.check)) ? [w.check] : []));
    expect(missing).toEqual([]);
  });
});
