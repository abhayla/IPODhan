/**
 * OD-340: an advert read that finished and gave no complete promoter list marks that file's stored promoter
 * receipts STALE, so the RHP's fuller list can replace them. Nothing else marks anything.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const IPO_ID = '5a1e0c9d-3b2f-4e8a-9c7d-0f1e2d3c4b5a';
const FIXTURE = resolve(__dirname, '../../fixtures/ocr/steamhouse-price-band-ad.envelope.json');
const envelope = (): FilingExtraction => JSON.parse(readFileSync(FIXTURE, 'utf-8')) as FilingExtraction;

type Text = { value: string; docType: string; filingDate: string };

function makeDeps(opts: { stored?: Record<string, unknown>; text?: Record<string, Text[]>; unreadableText?: boolean; owners?: Record<string, string> } = {}) {
  const detailsUpsert = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'SteamHouse India Limited',
        slug: 'steamhouse-india-ltd',
        segment: 'MAINBOARD',
        offeringType: 'IPO',
        status: 'UPCOMING',
        listingExchanges: ['BSE', 'NSE'],
        ...(opts.stored ?? {}),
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
      findByField: vi.fn(async (_id: string, table: string, field: string) => {
        const source = opts.owners?.[`${table}.${field}`];
        return source ? { source } : null;
      }),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert: detailsUpsert },
    ocrPrecedence: {
      textReceipts: vi.fn(async (_id: string, table: string, field: string) => {
        if (opts.unreadableText) throw new Error('db down');
        return (opts.text?.[`${table}.${field}`] ?? []).map((t, i) => ({
          value: t.value,
          document: { id: `text-doc-${i}`, docType: t.docType, filingDate: t.filingDate, sha256: null },
        }));
      }),
      documentRef: vi.fn(async (id: string) => ({ id, docType: 'PRICE_BAND_AD', filingDate: '2026-09-05', sha256: null })),
      storedDetails: vi.fn(async () => null),
    },
  } as unknown as FilingPersisterDeps;
  return { deps, detailsUpsert };
}

const field = (value: unknown) => ({ value, state: value === null ? 'NOT_FOUND' : 'OK', check: { name: 'c', passed: value !== null } });

function advert(change: (e: any) => void = () => {}): FilingExtraction {
  const e = envelope() as any;
  delete e.fields.promoter_name;
  e.fields.promoter_names = field(null);
  change(e);
  return e as FilingExtraction;
}

async function marked(e: FilingExtraction, docType = 'PRICE_BAND_AD', apply = true) {
  const h = makeDeps();
  const markReceiptsStale = vi.fn(async () => undefined);
  (h.deps.ocrPrecedence as any).markReceiptsStale = markReceiptsStale;
  const summary = await persistFilingExtraction(IPO_ID, e, { docType: docType as never, documentId: 'ocr-doc', apply }, h.deps);
  return { markReceiptsStale, summary };
}

describe('OD-340 stale advert promoter list', () => {
  beforeEach(() => upsertIPOMock.mockClear());

  it('marks a finished advert read that gave no complete list', async () => {
    expect((await marked(advert())).markReceiptsStale).toHaveBeenCalledWith('ocr-doc', 'promoters');
  });

  // R-2262-B1: Paptech's band prints as "95/- TO 00/-", so the band check refuses it on a finished read.
  it.each([
    ['its band was refused', advert((e) => (e.fields.price_band_floor = { value: null, state: 'REFUSED', refused_value: 95 }))],
    ['its promoter statement was found', advert((e) => {
      delete e.fields.price_band_floor;
      e.fields.promoter_names = { ...field(null), page: 0 };
    })],
  ])('marks a finished read when %s', async (_name, e) => {
    expect((await marked(e)).markReceiptsStale).toHaveBeenCalledWith('ocr-doc', 'promoters');
  });

  it.each([
    ['a partial read', advert((e) => (e.unread_pages = [{ page: 2, reason: 'timeout' }]))],
    ['an empty-text read', advert((e) => delete e.fields.price_band_floor)],
    ['a reader that never looked for promoters', advert((e) => delete e.fields.promoter_names)],
  ])('marks nothing for %s', async (_name, e) => {
    expect((await marked(e)).markReceiptsStale).not.toHaveBeenCalled();
  });

  it('marks nothing for another document type or a dry run', async () => {
    expect((await marked(advert(), 'RHP')).markReceiptsStale).not.toHaveBeenCalled();
    expect((await marked(advert(), 'PRICE_BAND_AD', false)).markReceiptsStale).not.toHaveBeenCalled();
  });

  it('a later complete read marks nothing and files the names again, which overwrites the mark', async () => {
    const { markReceiptsStale, summary } = await marked(advert((e) => (e.fields.promoter_names = field(['Hardik Savla', 'Pritesh Shah']))));
    expect(markReceiptsStale).not.toHaveBeenCalled();
    const names = summary.receipt_fields?.filter((r) => r.tableName === 'promoters' && r.fieldName === 'name') ?? [];
    expect(names).toHaveLength(2);
    expect(names.map((r) => r.sourceText)).not.toContain('STALE');
  });
});
