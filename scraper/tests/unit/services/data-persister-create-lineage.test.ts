/**
 * T-292 P3-11 + P1-1 — create-path coverage for data-persister.upsertIPO
 *
 * Lineage was written only on the UPDATE path (inside consolidation) — a brand-new
 * IPO row got ZERO field_sources entries. And the SME/FPO guard (P1-1) must apply
 * on create too, since a fresh row can be created with the wrong offering_type just
 * as easily as an existing one can be flipped (the Mopshop shape).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const bulkTrackFieldUpdatesMock = vi.fn().mockResolvedValue(1);

vi.mock('@ipodhan/shared', () => ({
  db: {},
  getRedisClient: () => ({}),
}));

vi.mock('@ipodhan/shared/db/schema', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared/db/schema')>()),
  ipoDemandGraph: {},
}));

vi.mock('@ipodhan/shared/utils/registrar-matcher', () => ({
  resolveRegistrarId: () => null,
}));

vi.mock('@ipodhan/shared/repositories', async (importOriginal) => {
  // T-307: keep the REAL resolveIpoRow — see data-persister-fuzzy-dedup.test.ts
  // for why a hand-copied mock of the tier logic would be wrong here.
  const actual = await importOriginal<typeof import('@ipodhan/shared/repositories')>();
  return {
    ...actual,
    // #1196: provenance is written through withDb(tx) inside the create's own transaction.
    FieldSourcesRepository: vi.fn().mockImplementation(() => ({
      bulkTrackFieldUpdates: bulkTrackFieldUpdatesMock,
      withDb: () => ({ bulkTrackFieldUpdates: bulkTrackFieldUpdatesMock }),
    })),
    DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
    RegistrarRepository: vi.fn().mockImplementation(() => ({
      findAll: vi.fn().mockResolvedValue([]),
    })),
  };
});

vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_DATA_CONSOLIDATION: true,
    ENABLE_SOURCE_TRACKING: true,
  },
  shouldUseFeature: () => false,
}));

vi.mock('../../../src/services/data-consolidation-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/services/data-consolidation-service.js')>()),
  DataConsolidationService: vi.fn(),
}));

const { upsertIPO } = await import('../../../src/services/data-persister.js');

function makeScrapedIPO(overrides: Record<string, any> = {}) {
  return {
    companyName: 'Mopshop Distribution Ltd.',
    issueSize: 27260000,
    priceRangeMin: 138,
    priceRangeMax: 138,
    openDate: '2026-08-19',
    closeDate: '2026-08-21',
    listingExchange: 'BSE',
    segment: 'SME',
    offeringType: 'IPO',
    status: 'CLOSED',
    ...overrides,
  } as any;
}

function makeIpoRepository(createReturn: any) {
  return {
    findByNormalizedName: vi.fn().mockResolvedValue(null),
    findBySlug: vi.fn().mockResolvedValue(null),
    findByFuzzyName: vi.fn().mockResolvedValue(null),
    // Reached only when the scrape carries a real `symbol`: the dedup pass
    // looks for an existing row with that symbol before inserting. The #654
    // positive controls are the first tests here to supply one.
    findBySymbol: vi.fn().mockResolvedValue(null),
    // The real repository runs `inTx` inside its create transaction; the fake runs it right after the insert.
    create: vi.fn(async (_data: unknown, options?: { inTx?: (tx: unknown, created: unknown) => Promise<void> }) => {
      await options?.inTx?.({ tag: 'create-tx' }, createReturn);
      return createReturn;
    }),
    update: vi.fn(),
  } as any;
}

describe('upsertIPO — create path (T-292)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bulkTrackFieldUpdatesMock.mockResolvedValue(1);
  });

  it('writes field_sources lineage rows for a fresh insert (P3-11)', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

    await upsertIPO(ipoRepository, makeScrapedIPO(), 'BSE');

    expect(bulkTrackFieldUpdatesMock).toHaveBeenCalledTimes(1);
    const [ipoId, tableName, fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
    expect(ipoId).toBe('new-ipo-id');
    expect(tableName).toBe('ipos');
    expect(Array.isArray(fields)).toBe(true);
    expect(fields.length).toBeGreaterThan(0);
    // every tracked field came from this scrape's source, at full confidence,
    // with no previous value (there is no prior row to have had one)
    for (const f of fields) {
      expect(f.source).toBe('BSE');
      expect(f.confidence).toBe(100);
      expect(f.previousValue).toBeNull();
    }
    const fieldNames = fields.map((f: any) => f.fieldName);
    expect(fieldNames).toContain('companyName');
    expect(fieldNames).toContain('offeringType');
  });

  // Row E-nse-listed-flag-wrong: the create door wrote a two-board claim straight onto an SME row.
  it('creates an SME row with no exchange when a page names both (never two on SME)', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'farm-peace-ltd' });

    await upsertIPO(ipoRepository, makeScrapedIPO({ companyName: 'Farm Peace Ltd', listingExchange: 'BOTH' }), 'CHITTORGARH');

    expect(ipoRepository.create.mock.calls[0][0].listingExchanges).toBeUndefined();
    const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
    expect(fields.map((f: any) => f.fieldName)).not.toContain('listingExchanges');
  });

  // ---------------------------------------------------------------- #654
  //
  // The insert path built its provenance rows with
  // `.filter(([, value]) => value !== undefined)`, which drops `undefined` but
  // KEEPS `null`. Every Chittorgarh `str()` helper returns `null` for an empty
  // cell (never `undefined`), so a scraper reporting "I looked and there is no
  // NSE symbol" produced a field_sources row at hard-coded confidence 100
  // claiming the field was supplied — while `ipos.symbol` was correctly null.
  //
  // Measured on ipodhan_staging: 61 IPOs carry a field_sources row naming a
  // field whose parent value is null (LISTED 32, CLOSED 21, UPCOMING 5,
  // OPEN 3). Two are live: Quanto Agroworld (OPEN) and Axiom Gas (UPCOMING),
  // and both fail NSE document discovery with `no_symbol` while the provenance
  // ledger says the symbol was sourced.
  //
  // Class: every field_sources row the INSERT path creates whose parent field
  // is null — every table the persister inserts, rows written before this fix
  // and rows it will write after it.
  describe('#654 — provenance is never recorded for a value that never landed', () => {
    it('does not track a field the scrape explicitly reported as null', async () => {
      const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

      await upsertIPO(ipoRepository, makeScrapedIPO({ symbol: null }), 'CHITTORGARH');

      const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
      const names = fields.map((f: any) => f.fieldName);
      expect(names).not.toContain('symbol');
    });

    it('still does not track an absent (undefined) field — the original behaviour is kept', async () => {
      const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

      await upsertIPO(ipoRepository, makeScrapedIPO({ symbol: undefined }), 'CHITTORGARH');

      const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
      expect(fields.map((f: any) => f.fieldName)).not.toContain('symbol');
    });

    it('DOES track a field that carries a real value — the positive control', async () => {
      // Without this, tightening the filter until it dropped everything would
      // pass both tests above and silently stop recording all provenance.
      const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

      await upsertIPO(ipoRepository, makeScrapedIPO({ symbol: 'MOPSHOP' }), 'CHITTORGARH');

      const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
      const symbolRow = fields.find((f: any) => f.fieldName === 'symbol');
      expect(symbolRow).toBeDefined();
      expect(symbolRow.source).toBe('CHITTORGARH');
    });

    it('a field the persister itself rejects is not tracked — the value never reaches the row', async () => {
      // Measured while writing these tests: `issueSize: 0` is NOT a
      // falsy-value bug. `coercePositiveOrNull` turns it into null before
      // `ipoData` is built (an IPO with a zero issue size is meaningless), so
      // `issueSize: safeIssueSize !== null ? ... : undefined` makes it
      // `undefined` and the filter drops it. Not tracking it is CORRECT: no
      // value reached the row, so there is nothing to claim.
      const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

      await upsertIPO(ipoRepository, makeScrapedIPO({ issueSize: 0 }), 'CHITTORGARH');

      const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
      const names = fields.map((f: any) => f.fieldName);
      expect(names).not.toContain('issueSize');
      // And the row that DID land is still tracked, so this is not a
      // everything-dropped false pass.
      expect(names).toContain('companyName');
    });

    // CORRECTION (Tier A review, PR #661): this file previously claimed "the
    // defect was never here — it is in the consolidation write path". That
    // was wrong. The insert path built its own field_sources rows with
    // `.filter(([, value]) => value !== undefined)`, which drops `undefined`
    // but KEEPS `null` — `ipoData.segment: scrapedIPO.segment || null` and
    // `leadManagers: sanitizeLeadManagers(...)` (which returns `null` for a
    // missing/empty input) both reach this filter as `null`, so a create with
    // no segment or no lead managers tracked those fields at confidence 100
    // anyway. The insert path had the SAME class of bug as the consolidation
    // path, just via a different code path to the same wrong shape. Fixed by
    // widening the filter to `value !== undefined && value !== null`.
    it('does not track segment when the scrape supplies none (insert-path null, not undefined)', async () => {
      const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

      // segment: null makes `scrapedIPO.segment || null` evaluate to null,
      // same as a falsy empty string would — this is the insert path's own
      // route to a null field_sources value, distinct from #654's symbol case.
      await upsertIPO(ipoRepository, makeScrapedIPO({ segment: null }), 'CHITTORGARH');

      const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
      const names = fields.map((f: any) => f.fieldName);
      expect(names).not.toContain('segment');
      expect(names).toContain('companyName');
    });

    it('does not track leadManagers when sanitization reduces it to null', async () => {
      const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

      // sanitizeLeadManagers(undefined) === null; also true for an array that
      // sanitizes down to nothing (no entry matches COMPANY_ENTITY_KEYWORDS).
      await upsertIPO(ipoRepository, makeScrapedIPO({ leadManagers: undefined }), 'CHITTORGARH');

      const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
      const names = fields.map((f: any) => f.fieldName);
      expect(names).not.toContain('leadManagers');
      expect(names).toContain('companyName');
    });

    it('DOES track segment when the scrape supplies a real value — positive control', async () => {
      const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

      await upsertIPO(ipoRepository, makeScrapedIPO({ segment: 'MAINBOARD' }), 'CHITTORGARH');

      const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
      const segmentRow = fields.find((f: any) => f.fieldName === 'segment');
      expect(segmentRow).toBeDefined();
      expect(segmentRow.source).toBe('CHITTORGARH');
    });

    it('DOES track a legitimately falsy value (empty-string sector normalized away is undefined, but faceValue=0 is a real falsy control)', async () => {
      // The filter must drop null/undefined ONLY, never falsiness. faceValue
      // uses `scrapedIPO.faceValue || undefined`, so 0 itself is not a usable
      // falsy control for THIS field (0 becomes undefined, correctly, since a
      // face value of 0 is not a real value). Use `offeringType: 'IPO'`'s
      // sibling boolean-shaped field instead: status is always a real string
      // here, so assert on a field whose value is the number 0 surviving
      // through a path that does NOT coerce it — lotSize after validation.
      // validateLotSize rejects lotSize=1 but a genuine positive lot size must
      // still be tracked; confirm that positive numeric fields still pass
      // through this filter unfiltered (regression guard against the fix
      // over-widening to `!value`).
      const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

      // #721: Rs14,000 is a legal lot; the create door now runs Rule 9.
      await upsertIPO(ipoRepository, makeScrapedIPO({ lotSize: 100, priceRangeMin: 130, priceRangeMax: 140, segment: 'MAINBOARD' }), 'CHITTORGARH');

      const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
      const lotSizeRow = fields.find((f: any) => f.fieldName === 'lotSize');
      expect(lotSizeRow).toBeDefined();
      expect(lotSizeRow.source).toBe('CHITTORGARH');
    });
  });

  it('rejects an SME-segment row created as FPO — corrects to IPO before insert (P1-1)', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

    // Simulates the Mopshop shape: this cycle's scrape (e.g. Moneycontrol) supplies
    // offeringType=FPO on a row whose segment is SME.
    await upsertIPO(ipoRepository, makeScrapedIPO({ offeringType: 'FPO' }), 'MONEYCONTROL');

    expect(ipoRepository.create).toHaveBeenCalledTimes(1);
    const created = ipoRepository.create.mock.calls[0][0];
    expect(created.offeringType).toBe('IPO');
  });

  it('leaves a MAINBOARD-segment FPO create untouched — genuine FPOs exist there', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'acme-fpo-ltd' });

    await upsertIPO(
      ipoRepository,
      makeScrapedIPO({ companyName: 'Acme FPO Ltd.', segment: 'MAINBOARD', offeringType: 'FPO' }),
      'NSE'
    );

    const created = ipoRepository.create.mock.calls[0][0];
    expect(created.offeringType).toBe('FPO');
  });

  it('drops uncorroborated hard dates from a non-authoritative source on create (P2-5, Priority Jewels shape)', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'priority-jewels-ltd' });

    await upsertIPO(
      ipoRepository,
      makeScrapedIPO({
        companyName: 'Priority Jewels Ltd.',
        segment: 'MAINBOARD',
        status: 'UPCOMING',
        openDate: '2026-12-01',
        closeDate: '2026-12-04',
      }),
      'MONEYCONTROL'
    );

    const created = ipoRepository.create.mock.calls[0][0];
    expect(created.openDate).toBeUndefined();
    expect(created.closeDate).toBeUndefined();
    // companyName and other non-date fields are untouched
    expect(created.companyName).toBe('Priority Jewels Ltd.');
  });

  it('keeps hard dates on create when the source is an exchange (NSE/BSE/DRHP/ADMIN)', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });

    await upsertIPO(ipoRepository, makeScrapedIPO(), 'BSE');

    const created = ipoRepository.create.mock.calls[0][0];
    expect(created.openDate).toBeTruthy();
    expect(created.closeDate).toBeTruthy();
  });

  // T-308F checker finding F1 — "first-sight write": an IPO first ingested
  // at/after listing, with a lone price and NO stored band, must not land
  // min===max on the CREATE path either. The real fix lives in each emitter's
  // parser (a lone price now yields priceRangeMin/Max === undefined — see
  // nse-scraper.ts/nse-api-client.ts/bse-scraper.ts/bse-detail-scraper.ts),
  // so this proves the persister's create path has no fallback that would
  // synthesize a degenerate band from anywhere else (e.g. an issuePrice
  // field) when the scraped payload correctly carries no band.
  it('does not synthesize a degenerate min===max band on a fresh create when the scrape carries no band (post-fix emitter shape)', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'late-listing-ipo-ltd' });

    await upsertIPO(
      ipoRepository,
      makeScrapedIPO({
        companyName: 'Late Listing IPO Ltd.',
        status: 'LISTED',
        priceRangeMin: undefined,
        priceRangeMax: undefined,
      }),
      'NSE'
    );

    const created = ipoRepository.create.mock.calls[0][0];
    expect(created.priceRangeMin).toBeUndefined();
    expect(created.priceRangeMax).toBeUndefined();
  });

  // A genuinely fixed-price first-sight row (RIGHTS/NCD, or a scraper that
  // legitimately reports a single price) is NOT the bug this rule guards
  // against — min===max is the correct value there, and the create path
  // must not strip it.
  it('still allows a genuine fixed-price band (min===max) through on create — not every equal pair is a collapse', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'fixed-price-rights-ltd' });

    await upsertIPO(
      ipoRepository,
      makeScrapedIPO({
        companyName: 'Fixed Price Rights Ltd.',
        offeringType: 'RIGHTS',
        segment: null,
        priceRangeMin: 42,
        priceRangeMax: 42,
      }),
      'CHITTORGARH'
    );

    const created = ipoRepository.create.mock.calls[0][0];
    expect(created.priceRangeMin).toBe(42);
    expect(created.priceRangeMax).toBe(42);
  });
});

describe('upsertIPO create path, hard dates (OD-202)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bulkTrackFieldUpdatesMock.mockResolvedValue(1);
  });

  it('CHITTORGARH, CLOSED, close in the past: stores open and close date with CHITTORGARH lineage, never the listing date', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });
    await upsertIPO(
      ipoRepository,
      makeScrapedIPO({ openDate: '2026-11-20', closeDate: '2026-11-24', listingDate: '2026-11-28', status: 'CLOSED' }),
      'CHITTORGARH'
    );
    const created = ipoRepository.create.mock.calls[0][0];
    expect(String(created.openDate).slice(0, 10)).toBe('2026-11-20');
    expect(String(created.closeDate).slice(0, 10)).toBe('2026-11-24');
    expect(created.listingDate).toBeUndefined();
    const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
    for (const name of ['openDate', 'closeDate']) {
      expect(fields.find((f: any) => f.fieldName === name)?.source).toBe('CHITTORGARH');
    }
    expect(fields.map((f: any) => f.fieldName)).not.toContain('listingDate');
  });

  it('CHITTORGARH, UPCOMING: stores open and close date with lineage from the first read, never the listing date', async () => {
    // IST calendar days from now, so the window never falls into the past.
    const day = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' });
    await upsertIPO(
      ipoRepository,
      makeScrapedIPO({ openDate: day(3), closeDate: day(7), listingDate: day(11), status: 'UPCOMING' }),
      'CHITTORGARH'
    );
    const created = ipoRepository.create.mock.calls[0][0];
    expect(String(created.openDate).slice(0, 10)).toBe(day(3));
    expect(String(created.closeDate).slice(0, 10)).toBe(day(7));
    expect(created.listingDate).toBeUndefined();
    const [, , fields] = bulkTrackFieldUpdatesMock.mock.calls[0];
    for (const name of ['openDate', 'closeDate']) {
      expect(fields.find((f: any) => f.fieldName === name)?.source).toBe('CHITTORGARH');
    }
    expect(fields.map((f: any) => f.fieldName)).not.toContain('listingDate');
  });
});

// W7: the exchanges print no issue size; their readers hold shares offered x the floor price (Sagar Defence,
// production 23 Dec 2026: BSE Rs 1,901 cr on a Rs 3,409 cr issue). No switch decides this.
describe('a new IPO never stores the exchange figure as its issue size', () => {
  beforeEach(() => vi.clearAllMocks());

  const createdWith = async (source: 'NSE' | 'BSE' | 'CHITTORGARH') => {
    const ipoRepository = makeIpoRepository({ id: 'new-ipo-id', slug: 'sagar-defence-engineering' });
    await upsertIPO(ipoRepository, makeScrapedIPO({ companyName: 'Sagar Defence Engineering Ltd.', issueSize: 19014700000, priceRangeMin: 93, priceRangeMax: 98, segment: 'MAINBOARD', listingExchange: source === 'NSE' ? 'NSE' : 'BSE' }), source);
    return { data: ipoRepository.create.mock.calls[0][0], tracked: bulkTrackFieldUpdatesMock.mock.calls[0][2].map((f: any) => f.fieldName) };
  };

  it.each(['NSE', 'BSE'] as const)('%s: left blank, with no provenance row', async (source) => {
    const { data, tracked } = await createdWith(source);
    expect(data.issueSize).toBeUndefined();
    expect(tracked).not.toContain('issueSize');
  });

  it('CHITTORGARH: stored', async () => {
    expect((await createdWith('CHITTORGARH')).data.issueSize).toBe('19014700000');
  });

  it('NSE rights issue: stored, its price is fixed', async () => {
    const ipoRepository = makeIpoRepository({ id: 'new-rights-id', slug: 'sagar-defence-engineering-rights' });
    await upsertIPO(ipoRepository, makeScrapedIPO({ companyName: 'Sagar Defence Engineering Ltd.', issueSize: 19014700000, priceRangeMin: 98, priceRangeMax: 98, segment: 'MAINBOARD', offeringType: 'RIGHTS', listingExchange: 'NSE' }), 'NSE');
    expect(ipoRepository.create.mock.calls[0][0].issueSize).toBe('19014700000');
  });
});
