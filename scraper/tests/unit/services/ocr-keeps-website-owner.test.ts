/**
 * E-ocr-date (OD-161(b) in the persister): an OCR-only or MIXED document value never replaces
 * a value a website source owns. Evidence: staging 15 Dec 2026, KSH International close
 * 2025-12-18 (CHITTORGARH) became 2025-12-19 from a price band advert read by OCR.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';
import { ocrValueKeepsWebsiteOwner } from '../../../src/services/ocr-value-mark';
import { CHITTORGARH_FILL_METHOD } from '@ipodhan/shared/utils/chittorgarh-fill';

describe('ocrValueKeepsWebsiteOwner (shared decision)', () => {
  const base = { ownerSource: 'CHITTORGARH', storedNormalized: '2025-12-18', incomingNormalized: '2025-12-19' };
  it('an OCR value that differs from a website-owned value is kept out (KSH case)', () => {
    expect(ocrValueKeepsWebsiteOwner({ ...base, incomingMark: { sourceText: 'OCR', confidence: 0.7 } })).toBe(true);
  });
  it('MIXED is kept out too', () => {
    expect(ocrValueKeepsWebsiteOwner({ ...base, incomingMark: { sourceText: 'MIXED', confidence: 0.7 } })).toBe(true);
  });
  it('a text-page read is not held', () => {
    expect(ocrValueKeepsWebsiteOwner({ ...base, incomingMark: { sourceText: 'TEXT', confidence: null } })).toBe(false);
  });
  it('ADMIN and DRHP owners are not website owners; an unknown owner holds only when unownedHolds is set', () => {
    expect(ocrValueKeepsWebsiteOwner({ ...base, ownerSource: null, incomingMark: { sourceText: 'OCR', confidence: 0.7 }, unownedHolds: true })).toBe(true);
    for (const o of ['ADMIN', 'DRHP', null]) {
      expect(ocrValueKeepsWebsiteOwner({ ...base, ownerSource: o, incomingMark: { sourceText: 'OCR', confidence: 0.7 } })).toBe(false);
    }
  });
  it('a blank stored value or an equal value is not held', () => {
    const m = { sourceText: 'OCR' as const, confidence: 0.7 };
    expect(ocrValueKeepsWebsiteOwner({ ...base, storedNormalized: null, incomingMark: m })).toBe(false);
    expect(ocrValueKeepsWebsiteOwner({ ...base, incomingNormalized: '2025-12-18', incomingMark: m })).toBe(false);
  });
  it('an unknown mark is held only when the caller says so', () => {
    expect(ocrValueKeepsWebsiteOwner({ ...base, incomingMark: null })).toBe(false);
    expect(ocrValueKeepsWebsiteOwner({ ...base, incomingMark: null, unknownMarkHolds: true })).toBe(true);
  });
});

const IPO_ID = '5a1e0c9d-3b2f-4e8a-9c7d-0f1e2d3c4b5a';
const FIXTURE = resolve(__dirname, '../../fixtures/ocr/steamhouse-price-band-ad.envelope.json');
const ocrEnvelope = () => JSON.parse(readFileSync(FIXTURE, 'utf-8')) as FilingExtraction;
function asTextRead(e: FilingExtraction): FilingExtraction {
  const fields: FilingExtraction['fields'] = {};
  for (const [k, f] of Object.entries(e.fields)) {
    const { source_text: _s, ocr_confidence: _c, ...rest } = f;
    fields[k] = rest;
  }
  return { ...e, extraction_status: 'OK', ocr_pages: [], fields };
}

function makeDeps(owner: string | null, lineage?: Record<string, unknown>) {
  const listForAdmin = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'SteamHouse India Limited', slug: 'steamhouse-india-ltd',
        segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', listingExchanges: ['BSE', 'NSE'],
        priceRangeMax: '83.00', priceRangeMin: '77.00', closeDate: '2026-09-12',
      })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: {
      findByField: vi.fn(async (_i: string, t: string, c: string) =>
        owner && t === 'ipos' && (c === 'priceRangeMax' || c === 'closeDate') ? { source: owner, dataLineage: lineage } : null),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert: vi.fn(async () => undefined) },
    adminListing: { listForAdmin },
  } as unknown as FilingPersisterDeps;
  return { deps, listForAdmin };
}
const run = (e: FilingExtraction, deps: FilingPersisterDeps) =>
  persistFilingExtraction(IPO_ID, e, { docType: 'PRICE_BAND_AD', documentId: 'ocr-doc', apply: true }, deps);
const written = () => upsertIPOMock.mock.calls[0][1] as Record<string, unknown>;

describe('persister: OCR never replaces a website-owned value', () => {
  beforeEach(() => upsertIPOMock.mockClear());

  it('keeps the website value, reports it skipped and lists it for the admin', async () => {
    const { deps, listForAdmin } = makeDeps('CHITTORGARH');
    const summary = await run(ocrEnvelope(), deps);
    expect(written().priceRangeMax).toBeUndefined();
    expect(written().priceRangeMin).toBe(77); // equal value is not a conflict
    expect(summary.skipped_lower_priority_source.join('\n')).toContain('ipos.priceRangeMax (OCR value');
    expect(listForAdmin).toHaveBeenCalledTimes(1);
  });

  it('a close date read by OCR never replaces the website close date (the KSH case)', async () => {
    const { deps } = makeDeps('CHITTORGARH');
    await run(ocrEnvelope(), deps);
    expect(written().closeDate).toBe('2026-09-12'); // the stored value rides as context, never the OCR 2026-09-11
  });

  it('a text-page read of the same value still writes', async () => {
    const { deps } = makeDeps('CHITTORGARH');
    await run(asTextRead(ocrEnvelope()), deps);
    expect(written().priceRangeMax).toBe(81);
  });

  it('an ADMIN-owned stored value is unchanged behaviour (OCR still goes to the matrix)', async () => {
    const { deps, listForAdmin } = makeDeps('ADMIN');
    await run(ocrEnvelope(), deps);
    expect(written().priceRangeMax).toBe(81);
    expect(listForAdmin).not.toHaveBeenCalled();
  });

  it('OD-224: a stored value with no provenance row is kept against an OCR read and listed', async () => {
    const { deps, listForAdmin } = makeDeps(null);
    const summary = await run(ocrEnvelope(), deps);
    expect(written().priceRangeMax).toBeUndefined();
    expect(written().closeDate).toBe('2026-09-12');
    expect(summary.skipped_lower_priority_source.join('\n')).toContain('unowned value');
    expect(listForAdmin).toHaveBeenCalled();
  });

  it('OD-224: a blank stored value is not held (F-240 follow-up E-ocr-blank-hold)', () => {
    expect(ocrValueKeepsWebsiteOwner({ ...{ ownerSource: null, storedNormalized: null, incomingNormalized: '81' }, incomingMark: { sourceText: 'OCR', confidence: 0.7 }, unownedHolds: true })).toBe(false);
  });

  it('an unreadable owner fails closed: the OCR value is withheld', async () => {
    const { deps } = makeDeps('CHITTORGARH');
    (deps.fieldSources as { findByField: unknown }).findByField = async () => { throw new Error('db down'); };
    const summary = await run(ocrEnvelope(), deps);
    expect(written().priceRangeMax).toBeUndefined();
    expect(summary.skipped_lower_priority_source.join('\n')).toContain('ipos.priceRangeMax');
  });

  it('D94: a value the Chittorgarh blank fill wrote is replaced by the document, OCR or not', async () => {
    const { deps, listForAdmin } = makeDeps('CHITTORGARH', { method: CHITTORGARH_FILL_METHOD, value: '83' });
    await run(ocrEnvelope(), deps);
    expect(written().priceRangeMax).toBe(81);
    expect(listForAdmin).not.toHaveBeenCalledWith(expect.objectContaining({ fieldName: 'priceRangeMax' }));
  });

  it('D94: a fill mark whose value no longer matches the stored one is not the fill\'s value', async () => {
    const { deps } = makeDeps('CHITTORGARH', { method: CHITTORGARH_FILL_METHOD, value: '90' });
    await run(ocrEnvelope(), deps);
    expect(written().priceRangeMax).toBeUndefined();
  });
});
