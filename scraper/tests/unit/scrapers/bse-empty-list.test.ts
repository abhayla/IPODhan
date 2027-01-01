import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NseIssueRecord } from '../../../src/services/nse-quiet-list.js';

const scrapeBSEViaAPIMock = vi.fn();
const readRecordsMock = vi.fn();

vi.mock('../../../src/scrapers/bse-api-scraper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/scrapers/bse-api-scraper.js')>()),
  scrapeBSEViaAPI: scrapeBSEViaAPIMock,
}));
vi.mock('../../../src/services/nse-issue-records.js', () => ({ readNseIssueRecords: readRecordsMock }));

function record(overrides: Partial<NseIssueRecord>): NseIssueRecord {
  return {
    companyName: 'Acme Ltd',
    offeringType: 'IPO',
    status: 'OPEN',
    listingExchanges: ['BSE'],
    openDate: '2026-12-29',
    closeDate: '2027-01-05',
    nseGaveOpenDate: false,
    ...overrides,
  };
}

async function readBse(api: { ipos?: unknown[]; errors?: string[] } = {}) {
  const { FEATURE_FLAGS } = await import('../../../src/config/feature-flags.js');
  (FEATURE_FLAGS as { ENABLE_BSE_API: boolean }).ENABLE_BSE_API = true;
  scrapeBSEViaAPIMock.mockResolvedValue({ ipos: api.ipos ?? [], subscriptions: [], errors: api.errors ?? [] });
  const { BSEScraperOrchestratorV2 } = await import('../../../src/scrapers/bse-scraper-orchestrator-v2.js');
  // scrapeData() reads no instance state beyond the two counters it sets.
  return (BSEScraperOrchestratorV2.prototype as any).scrapeData.call({});
}

describe('BSE empty board: quiet day or failed read', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T02:30:00Z')); // 08:00 IST
  });

  it('confirms the empty board when no BSE issue on our record is bidding', async () => {
    readRecordsMock.mockResolvedValue([
      record({ companyName: 'Later Ltd', status: 'UPCOMING', openDate: '2027-01-07', closeDate: '2027-01-11' }),
      record({ companyName: 'NSE Only Ltd', listingExchanges: ['NSE'] }),
      record({ companyName: 'Pulled Ltd', status: 'WITHDRAWN' }),
    ]);

    const data = await readBse();

    expect(data.confirmedEmpty).toBe(true);
    expect(data.readFailures ?? []).toEqual([]);
  }, 20000);

  it('fails the read when an issue is open on BSE, naming only that issue', async () => {
    readRecordsMock.mockResolvedValue([
      record({}),
      record({ companyName: 'Later Ltd', status: 'UPCOMING', openDate: '2027-01-07', closeDate: '2027-01-11' }),
    ]);

    const data = await readBse();

    expect(data.confirmedEmpty).toBe(false);
    expect(data.readFailures).toEqual(['BSE returned no IPO rows, though it should be listing: Acme Ltd']);
  });

  it('fails the read when every BSE detail read failed', async () => {
    const data = await readBse({ errors: ['IPO_NO 8174: timeout'] });

    expect(data.confirmedEmpty).toBe(false);
    expect(data.readFailures).toEqual(['IPO_NO 8174: timeout']);
    expect(readRecordsMock).not.toHaveBeenCalled();
  });

  it('fails the read when our own record cannot be checked', async () => {
    readRecordsMock.mockRejectedValue(new Error('db down'));

    const data = await readBse();

    expect(data.confirmedEmpty).toBe(false);
    expect(data.readFailures).toEqual(['BSE returned no IPO rows, and our record could not be checked: db down']);
  });
});

describe('BSE board row whose detail is empty', () => {
  it('is an error, so a board with rows is never taken for a quiet day', async () => {
    vi.doMock('../../../src/scrapers/nse-host-guard.js', async (importOriginal) => ({
      ...(await importOriginal<object>()),
      bseFetch: vi.fn(async (url: string) => ({
        ok: true,
        json: async () => (url.includes('IPO_HomePageDetail') ? [{ IPO_NO: 9001, Scrip_name: 'New Ltd', IR_flag: 'IPO' }] : []),
      })),
    }));
    vi.resetModules();
    const { scrapeBSEViaAPI } = await vi.importActual<typeof import('../../../src/scrapers/bse-api-scraper.js')>(
      '../../../src/scrapers/bse-api-scraper.js',
    );

    const result = await scrapeBSEViaAPI();

    expect(result.ipos).toEqual([]);
    expect(result.errors).toEqual(['IPO_NO=9001 New Ltd: BSE detail is empty']);
  }, 20000);
});

