/**
 * A document that prints another IPO's CIN is refused whole (class
 * `document-of-another-ipo-read-onto-this-ipo`).
 *
 * Real values, staging, read 2026-12-13 through provenance-readings.yml (run 49023553217):
 * Kanohar Electricals (CIN U31909UP1972PLC003635, band 601-632, lot 23) had a Glass Wall Systems
 * (India) price band advertisement (CIN U74999MH2010PLC207187, band 172-182, lot 82, document
 * sha256 acd5ae37...) read onto it. Both opened 2026-09-08.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
const loggerMocks = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({ default: loggerMocks }));

import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';
import {
  DocumentBelongsToAnotherIpoError,
  otherIpoOwningDocument,
  type GuardIpo,
} from '../../../src/services/document-other-ipo-guard';

const KANOHAR: GuardIpo = {
  id: 'a60482e5-19d0-4d0e-b1f9-6a39f8a8007e',
  cin: 'U31909UP1972PLC003635',
  slug: 'kanohar-electricals-ltd',
  companyName: 'Kanohar Electricals Limited',
  openDate: '2026-09-08',
};
const GLASS_WALL: GuardIpo = {
  id: '8cacbb2a-0c56-41c0-9ef4-89049c8f0137',
  cin: 'U74999MH2010PLC207187',
  slug: 'glass-wall-systems-india-ltd',
  companyName: 'Glass Wall Systems (India) Limited',
  openDate: '2026-09-08',
};

const holdersOf = (rows: GuardIpo[]) => async (cin: string) => rows.filter((r) => r.cin === cin);

describe('otherIpoOwningDocument', () => {
  it('names Glass Wall as the owner of a document printing its CIN on the Kanohar row', async () => {
    const owner = await otherIpoOwningDocument(KANOHAR, GLASS_WALL.cin, holdersOf([KANOHAR, GLASS_WALL]));
    expect(owner).toEqual({ id: GLASS_WALL.id, slug: GLASS_WALL.slug, companyName: GLASS_WALL.companyName, cin: GLASS_WALL.cin });
  });

  it('accepts the IPO own CIN, with spaces and lower case, without a lookup', async () => {
    const find = vi.fn(holdersOf([KANOHAR, GLASS_WALL]));
    expect(await otherIpoOwningDocument(KANOHAR, ' u31909up1972plc003635 ', find)).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it('accepts a CIN no IPO row owns (private-to-public conversion, an OCR misread, an intermediary)', async () => {
    const converted = 'U31909UP1972PTC003635';
    expect(await otherIpoOwningDocument(KANOHAR, converted, holdersOf([KANOHAR, GLASS_WALL]))).toBeNull();
  });

  it('accepts a document with no CIN or a malformed one', async () => {
    const find = vi.fn(holdersOf([GLASS_WALL]));
    expect(await otherIpoOwningDocument(KANOHAR, null, find)).toBeNull();
    expect(await otherIpoOwningDocument(KANOHAR, 'U74999MH2010', find)).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it('accepts a CIN this same IPO row also holds (an alias after an admin replaced it)', async () => {
    const find = async () => [{ ...KANOHAR }];
    expect(await otherIpoOwningDocument(KANOHAR, 'U99999UP1972PLC003635', find)).toBeNull();
  });

  it('accepts an intermediary CIN whose own IPO opened long ago (first CIN on the page was the registrar)', async () => {
    const registrar: GuardIpo = { id: 'kfin', cin: 'L72400TG2017PLC117649', slug: 'kfin-technologies-ltd', companyName: 'KFin Technologies Limited', openDate: '2022-12-19' };
    expect(await otherIpoOwningDocument(KANOHAR, registrar.cin, holdersOf([KANOHAR, registrar]))).toBeNull();
  });

  it('accepts a CIN held by an older row of the same company (pre-conversion CIN on a duplicate row)', async () => {
    const older: GuardIpo = { id: 'older', cin: 'U31909UP1972PTC003635', slug: 'kanohar-electricals', companyName: 'Kanohar Electricals Ltd.', openDate: '2026-09-08' };
    expect(await otherIpoOwningDocument(KANOHAR, older.cin, holdersOf([older]))).toBeNull();
  });

  it('refuses the same way when this IPO has no CIN stored yet', async () => {
    const owner = await otherIpoOwningDocument({ ...KANOHAR, cin: null }, GLASS_WALL.cin, holdersOf([GLASS_WALL]));
    expect(owner?.id).toBe(GLASS_WALL.id);
  });

  it('accepts when either open date is unknown (no positive evidence)', async () => {
    const undated: GuardIpo = { ...GLASS_WALL, openDate: null };
    expect(await otherIpoOwningDocument(KANOHAR, GLASS_WALL.cin, holdersOf([undated]))).toBeNull();
    expect(await otherIpoOwningDocument({ ...KANOHAR, openDate: null }, GLASS_WALL.cin, holdersOf([GLASS_WALL]))).toBeNull();
  });

  it('accepts the company own CIN with a changed industry code, without a lookup (E1680b)', async () => {
    const findByCin = vi.fn();
    const ipo = { id: 'm', cin: 'U29221RJ2005PLC021373', companyName: 'Monomark' };
    expect(await otherIpoOwningDocument(ipo, 'U33200RJ2005PLC021373', findByCin)).toBeNull();
    expect(findByCin).not.toHaveBeenCalled();
  });

  it('lets a lookup failure reach the caller (the read fails and is retried)', async () => {
    await expect(otherIpoOwningDocument(KANOHAR, GLASS_WALL.cin, async () => { throw new Error('db down'); })).rejects.toThrow('db down');
  });
});

function glassWallAdvert(): FilingExtraction {
  const values: Record<string, unknown> = {
    cin: GLASS_WALL.cin,
    issue_price_type: 'BOOK_BUILDING',
    price_band_floor: 172,
    price_band_cap: 182,
    lot_size: 82,
    face_value: 2,
  };
  const fields: FilingExtraction['fields'] = {};
  for (const [k, v] of Object.entries(values)) fields[k] = { value: v, page: 0, check: { name: `${k}_check`, passed: true } };
  return {
    doc_type: 'PRICE_BAND_AD',
    source_doc: 'PRICE_BAND_AD-acd5ae37.pdf',
    pages: 1,
    extraction_status: 'OK',
    unit: 'lakhs',
    fiscal_years: [],
    fields,
  } as FilingExtraction;
}

function makeDeps(findByCin?: (cin: string) => Promise<GuardIpo[]>) {
  const detailsUpsert = vi.fn(async () => undefined);
  const trackFieldUpdate = vi.fn(async () => ({}));
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        ...KANOHAR,
        segment: 'MAINBOARD',
        offeringType: 'IPO',
        status: 'OPEN',
        listingExchanges: ['NSE', 'BSE'],
      })),
      ...(findByCin ? { findByCin: vi.fn(findByCin) } : {}),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate },
    ipoDetailsWriter: { upsert: detailsUpsert },
  } as unknown as FilingPersisterDeps;
  return { deps, detailsUpsert, trackFieldUpdate };
}

describe('persistFilingExtraction refuses a document that is another IPO\'s', () => {
  beforeEach(() => {
    upsertIPOMock.mockClear();
    loggerMocks.error.mockClear();
  });

  it('throws before any write when the Glass Wall advert is read for Kanohar, and logs both names', async () => {
    const { deps, detailsUpsert, trackFieldUpdate } = makeDeps(holdersOf([KANOHAR, GLASS_WALL]));
    const run = persistFilingExtraction(KANOHAR.id, glassWallAdvert(), { docType: 'PRICE_BAND_AD', documentId: 'doc-1', apply: true }, deps);
    await expect(run).rejects.toBeInstanceOf(DocumentBelongsToAnotherIpoError);
    await expect(run).rejects.toThrow(/document_belongs_to_another_ipo: .*U74999MH2010PLC207187.*Glass Wall Systems \(India\) Limited.*Kanohar Electricals Limited.*U31909UP1972PLC003635/);

    expect(upsertIPOMock).not.toHaveBeenCalled();
    expect(detailsUpsert).not.toHaveBeenCalled();
    expect(trackFieldUpdate).not.toHaveBeenCalled();
    expect(loggerMocks.error).toHaveBeenCalledWith(
      expect.objectContaining({
        ipoId: KANOHAR.id,
        slug: KANOHAR.slug,
        documentId: 'doc-1',
        printedCin: GLASS_WALL.cin,
        ownerSlug: GLASS_WALL.slug,
        code: 'document_belongs_to_another_ipo',
      }),
      expect.stringContaining('entire document refused')
    );
  });

  it('refuses a dry run too, so no receipt list is returned for the document', async () => {
    const { deps, detailsUpsert } = makeDeps(holdersOf([KANOHAR, GLASS_WALL]));
    await expect(
      persistFilingExtraction(KANOHAR.id, glassWallAdvert(), { docType: 'PRICE_BAND_AD', apply: false }, deps)
    ).rejects.toBeInstanceOf(DocumentBelongsToAnotherIpoError);
    expect(upsertIPOMock).not.toHaveBeenCalled();
    expect(detailsUpsert).not.toHaveBeenCalled();
  });

  it('reads the document when the dependency set has no findByCin (pre-guard behaviour)', async () => {
    const { deps } = makeDeps();
    await persistFilingExtraction(KANOHAR.id, glassWallAdvert(), { docType: 'PRICE_BAND_AD', apply: true }, deps);
    expect(upsertIPOMock).toHaveBeenCalledTimes(1);
  });

  it('writes Kanohar\'s own advert (same shape, its own CIN and 601-632 / lot 23)', async () => {
    const { deps } = makeDeps(holdersOf([KANOHAR, GLASS_WALL]));
    const own = glassWallAdvert();
    own.fields.cin.value = KANOHAR.cin;
    own.fields.price_band_floor.value = 601;
    own.fields.price_band_cap.value = 632;
    own.fields.lot_size.value = 23;
    await persistFilingExtraction(KANOHAR.id, own, { docType: 'PRICE_BAND_AD', apply: true }, deps);
    expect(upsertIPOMock).toHaveBeenCalledTimes(1);
    const scraped = upsertIPOMock.mock.calls[0][1] as Record<string, unknown>;
    expect(scraped.priceRangeMax).toBe(632);
    expect(scraped.lotSize).toBe(23);
  });
});
