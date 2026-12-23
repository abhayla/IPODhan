import { describe, it, expect, vi } from 'vitest';
import { doorGroupFor, evaluateWrite, type FieldEvidence, type FetchProvenance } from '@ipodhan/shared/write-path';
import {
  recordBseDiscoveryMetadata,
  updateIPOObjectives,
  writeDelistingState,
  writeOpeningDayIpoFields,
  writePostListingPrice,
  writePostListingState,
} from '../../../src/services/data-persister.js';
import { priceBandWriteOptions } from '../../../src/services/price-band-pass.js';
import { registrarFillWriteOptions } from '../../../src/services/detail-registrar-fill.js';
import { issueSizeReport82WriteOptions } from '../../../src/services/issue-size-report82-pass.js';
import fs from 'node:fs';
import path from 'node:path';
import { exchangeKeyFillWriteOptions, nseIsinBackfillWriteOptions, webClaim, withReadAttribution, CHITTORGARH_REPORT_82_URL } from '../../../src/services/write-source-claims.js';
import { BSE_FILL_TOOL } from '../../../src/services/identity-daily.js';
import { parseBseTrustUnits } from '../../../src/scrapers/bse-trust-units.js';

/**
 * E-W-scope-less-writers: every live writer must name its source and its door, so a door can be
 * switched to enforce without refusing a right value. Each case calls the real writer, captures what
 * it hands the repository, and judges that with the real gate. Values are real shapes from prod rows.
 */
type Options = {
  door?: string;
  honourProtection?: { source: string };
  claim?: { source: string; provenance?: FetchProvenance; evidence?: Record<string, FieldEvidence | undefined> };
};

function judge(fields: Record<string, unknown>, options: Options | undefined) {
  const door = options?.door ?? 'ipo-repository.update';
  const source = options?.claim?.source ?? options?.honourProtection?.source ?? 'update()';
  const verdict = evaluateWrite({ door, source, fields, provenance: options?.claim?.provenance, evidence: options?.claim?.evidence });
  return { door, group: doorGroupFor(door), source, issues: verdict.issues };
}

const repo = () => ({
  update: vi.fn().mockResolvedValue({}),
  updateReportingHolds: vi.fn().mockResolvedValue({ dropped: [] }),
  create: vi.fn(),
});

describe('each live writer names a grouped door and passes the gate', () => {
  it('post-listing price: fill-jobs door, exchange claim', async () => {
    const r = repo();
    await writePostListingPrice({ ipoRepository: r as never, fieldSources: { trackFieldUpdate: vi.fn() } as never, sourceTrackingEnabled: false,
      ipoId: 'i', existing: { currentPrice: null, currentPriceUpdatedAt: null }, price: 101, asOf: new Date('2026-12-18T09:30:00Z'), source: 'BSE' });
    const [, set, options] = r.updateReportingHolds.mock.calls[0];
    expect(judge(set, options)).toMatchObject({ group: 'fill-jobs', source: 'BSE', issues: [] });
  });

  it('post-listing state (NSE series): fill-jobs door', async () => {
    const r = repo();
    await writePostListingState({ ipoRepository: r as never, ipoId: 'i', patch: { nseSeries: 'EQ' } });
    const [, set, options] = r.update.mock.calls[0];
    expect(judge(set, options)).toMatchObject({ group: 'fill-jobs', source: 'NSE', issues: [] });
  });

  it('opening-day discovery update: main-merge door with the exchange named', async () => {
    const r = repo();
    await writeOpeningDayIpoFields({ ipoRepository: r as never, fieldSources: { trackFieldUpdate: vi.fn() } as never, sourceTrackingEnabled: false,
      source: 'NSE', existing: { id: 'i', openDate: null }, set: { openDate: '2026-12-23', closeDate: '2026-12-28' }, slug: 's', segment: 'SME',
      sourceKeys: null, boundBy: 'scraper:NSE', confidence: 95, alreadyTracked: [] });
    const [, set, options] = r.updateReportingHolds.mock.calls[0];
    expect(judge(set, options)).toMatchObject({ group: 'main-merge', source: 'NSE', issues: [] });
  });

  it('delisting counter reset states no exchange value, so it never reaches the status door', async () => {
    const r = repo();
    await writeDelistingState({ ipoRepository: r as never, ipoId: 'i', delistAt: null, next: { strikes: 0, reads: [] } });
    const [, set, options] = r.update.mock.calls[0];
    expect(judge(set, options).group).toBeNull();
  });

  it('BSE discovery metadata: fill-jobs door, BSE claim', async () => {
    const r = repo();
    await recordBseDiscoveryMetadata(r as never, 'i', { bsePayloadLeadManagerCount: 2 });
    const [, patch, options] = r.update.mock.calls[0];
    expect(judge(patch, options)).toMatchObject({ group: 'fill-jobs', source: 'BSE', issues: [] });
  });

  it('objectives from the Chittorgarh page: fill-jobs door with the page URL', async () => {
    const r = repo();
    await updateIPOObjectives(r as never, 'i', [{ sno: 1, description: 'Working capital', amount: 12.5 }],
      webClaim('CHITTORGARH', 'https://www.chittorgarh.com/ipo/a/1/', '2026-12-23T03:00:00.000Z'));
    const [, patch, options] = r.update.mock.calls[0];
    expect(judge(patch, options)).toMatchObject({ group: 'fill-jobs', source: 'CHITTORGARH', issues: [] });
  });

  it('objectives read from a document carry no quote yet: named DRHP and left ungrouped, never refused', async () => {
    const r = repo();
    await updateIPOObjectives(r as never, 'i', [{ sno: 1, description: 'Working capital', amount: 12.5 }], { source: 'DRHP' });
    const [, patch, options] = r.update.mock.calls[0];
    expect(judge(patch, options)).toMatchObject({ group: null, source: 'DRHP' });
  });

  it('price band catch-up: fill-jobs door', () => {
    const options = priceBandWriteOptions('workflow', [{ writeSource: 'NSE' }], 'https://www.chittorgarh.com/ipo/a/1/', '2026-12-23T03:00:00.000Z');
    expect(judge({ priceRangeMin: 95, priceRangeMax: 100 }, options)).toMatchObject({ group: 'fill-jobs', source: 'NSE', issues: [] });
  });

  it('registrar / lot fill: fill-jobs door', () => {
    const options = registrarFillWriteOptions('workflow', 'https://www.chittorgarh.com/ipo/a/1/', '2026-12-23T03:00:00.000Z');
    expect(judge({ registrar: 'KFin Technologies Ltd.', lotSize: 1200 }, options)).toMatchObject({ group: 'fill-jobs', source: 'CHITTORGARH', issues: [] });
  });

  it('issue size from report 82: fill-jobs door with the report URL', () => {
    const options = issueSizeReport82WriteOptions('2026-12-23T03:00:00.000Z');
    expect(options.claim.provenance.sourceUrl).toBe(CHITTORGARH_REPORT_82_URL);
    expect(judge({ issueSize: '1250000000' }, options)).toMatchObject({ group: 'fill-jobs', source: 'CHITTORGARH', issues: [] });
  });
});

// E-W12-isin-no-door: the two ISIN writers named no door, so they could never be blocked.
describe('the two ISIN writers name the fill door and pass the gate', () => {
  // Real row of BSE's daily equity file for 18 Dec 2026 (fixtures/PROVENANCE.md).
  const CSV = fs.readFileSync(path.join(__dirname, '../../fixtures/bse/bhavcopy-cm-20261218-trust-units.sample.csv'), 'utf8');

  it('daily BSE key fill: ISIN and scrip code from the file BSE served', () => {
    const url = 'https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_20261218_F_0000.CSV';
    const unit = parseBseTrustUnits(CSV, url).find((u) => u.scripCode === '544752')!;
    const options = exchangeKeyFillWriteOptions(BSE_FILL_TOOL, 'BSE', unit.sourceUrl, new Date('2026-12-23T03:00:00.000Z'));
    expect(options.honourProtection.source).toBe('identity-bse-key-fill');
    expect(judge({ isin: unit.isin, bseScripCode: unit.scripCode }, options)).toMatchObject({ door: 'ipo-repository.update:fill', group: 'fill-jobs', source: 'BSE', issues: [] });
  });

  it.each([
    ['api', 'https://www.nseindia.com/api/quote-equity?symbol=M%26M'],
    ['quote_page', 'https://www.nseindia.com/get-quotes/equity?symbol=M%26M'],
    ['ipo_page', 'https://www.nseindia.com/market-data/all-upcoming-issues-ipo'],
  ] as const)('hand-run NSE backfill (%s): NSE claim with the page it was read from', (via, url) => {
    const options = nseIsinBackfillWriteOptions('M&M', via, new Date('2026-12-23T03:00:00.000Z'));
    expect(options.claim.provenance).toMatchObject({ sourceUrl: url });
    expect(judge({ isin: 'INE101A01026' }, options)).toMatchObject({ group: 'fill-jobs', source: 'NSE', issues: [] });
  });
});

describe('a tool that stamps ADMIN over a value it read from a web page (reconcile-stuck-closed)', () => {
  const fields = { status: 'LISTED', listingDate: '2026-12-10' };

  it('is judged on the page URL and read time, not on a quote it never had', () => {
    expect(evaluateWrite({ door: 'data-persister.upsertIPO', source: 'ADMIN', fields }).wouldRefuse).toBe(true);
    const verdict = withReadAttribution('CHITTORGARH', CHITTORGARH_REPORT_82_URL, () =>
      evaluateWrite({ door: 'data-persister.upsertIPO', source: 'ADMIN', fields }));
    expect(verdict.issues).toEqual([]);
  });
});
