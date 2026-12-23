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
  /\.(?:createSnapshot|writeDayPrices|writeChildRowFields|replaceForIpo)\(|\bcreateAnchorInvestors\(/g,
];

type Listed = { sites: number } & ({ check: string } | { none: string } | { pending: string });

const PR_B = 'E-W-new-field-gate-docs';
const R = 'packages/shared/src/repositories';
const S = 'scraper/src/services';
const WRITERS: Record<string, Listed> = {
  // Repository methods: the check is at their caller.
  [`${R}/financial-statements-repository.ts`]: { sites: 1, pending: PR_B },
  [`${R}/ipo-valuation-repository.ts`]: { sites: 1, pending: PR_B },
  [`${R}/subscription-repository.ts`]: { sites: 1, check: `${S}/data-persister.ts` },
  [`${R}/shareholding-repository.ts`]: { sites: 1, pending: PR_B },
  [`${R}/listing-performance-repository.ts`]: { sites: 4, check: `${R}/listing-performance-repository.ts` },
  [`${R}/ipo-repository.ts`]: { sites: 1, none: 'ipo_details.exchanges only, not a new field' },
  'scraper/src/repositories/anchor-investor-repository.ts': { sites: 2, check: `${S}/anchor-persister.ts` },
  'scraper/src/repositories/peer-company-repository.ts': { sites: 5, pending: PR_B },
  'scraper/src/repositories/reservation-repository.ts': { sites: 1, check: `${S}/filing-share-facts.ts` },
  'scraper/src/repositories/selling-shareholder-repository.ts': { sites: 1, check: `${S}/filing-text-facts.ts` },
  // Services.
  'packages/shared/src/services/admin-field-write.ts': { sites: 2, check: 'packages/shared/src/services/admin-field-write.ts' },
  'packages/shared/src/services/admin-list-write.ts': { sites: 1, check: 'packages/shared/src/services/admin-list-write.ts' },
  [`${S}/chittorgarh-issuer-contact-fill.ts`]: { sites: 1, check: `${S}/chittorgarh-issuer-contact-fill.ts` },
  [`${S}/daily-close-store.ts`]: { sites: 1, check: `${R}/listing-performance-repository.ts` },
  [`${S}/data-consolidation-orchestrator.ts`]: { sites: 1, check: `${S}/data-consolidation-orchestrator.ts` },
  [`${S}/data-persister.ts`]: { sites: 3, check: `${S}/data-persister.ts` },
  [`${S}/market-maker-fill.ts`]: { sites: 1, check: `${S}/market-maker-fill.ts` },
  [`${S}/filing-persist-deps.ts`]: { sites: 6, pending: PR_B },
  // The seller rows' and shareholding replaceForIpo write only what their readers passed.
  [`${S}/filing-persister.ts`]: { sites: 8, pending: PR_B },
  // Web copies and one-off code.
  'web/lib/repositories/anchor-investor-repository.ts': { sites: 3, none: 'the admin route writes totals and bid date only; no rule covers them' },
  'web/lib/repositories/ipo-details-repository.ts': { sites: 1, none: 'no caller writes through it' },
  'web/lib/repositories/listing-performance-repository.ts': { sites: 3, none: 'web only reads through it' },
  'web/lib/repositories/subscription-repository.ts': { sites: 1, none: 'web only reads through it' },
  'scraper/src/jobs/anchor-investors-job.ts': { sites: 2, none: 'not live: imported nowhere' },
  'scraper/src/scripts/scrape-coolcaps.ts': { sites: 1, none: 'not live: hand-run one-off script' },
};

const CHECK_CALL = /\b(?:gateNewFieldWrite|gateStoredNewFields|gateNewFields|gateWrite)\(/;

function sources(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return ['node_modules', 'dist', '.next', '__tests__', 'tests'].includes(e.name) ? [] : sources(rel);
    return /\.tsx?$/.test(e.name) && !/\.(test|spec)\.|\.d\.ts$/.test(e.name) ? [rel] : [];
  });
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<![:'"`\\])\/\/.*$/gm, '');
const read = (file: string) => stripComments(readFileSync(path.join(ROOT, file), 'utf8'));
const siteCount = (text: string) => WRITE_SITES.reduce((n, re) => n + (text.match(re)?.length ?? 0), 0);

describe('new-field writer ratchet (D56)', () => {
  const found = Object.fromEntries(TREES.flatMap(sources).map((f) => [f, siteCount(read(f))] as const).filter(([, n]) => n > 0));

  it('every write site of a new-field table is listed with its check', () => {
    expect(found).toEqual(Object.fromEntries(Object.entries(WRITERS).map(([f, w]) => [f, w.sites])));
  });

  it('every listed check file really calls a check', () => {
    const missing = Object.values(WRITERS).flatMap((w) => ('check' in w && !CHECK_CALL.test(read(w.check)) ? [w.check] : []));
    expect(missing).toEqual([]);
  });
});
