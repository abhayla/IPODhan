/**
 * E-ocr-blank-hold (OD-307, F-240 at the persister door): a value read only by OCR (or MIXED) is not written
 * into an EMPTY ipos / ipo_details column unless the IPO's best text-page read prints the same value.
 * Input is the real OCR envelope of SteamHouse India's price band advertisement.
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

const run = (e: FilingExtraction, h: ReturnType<typeof makeDeps>) =>
  persistFilingExtraction(IPO_ID, e, { docType: 'PRICE_BAND_AD', documentId: 'ocr-doc', apply: true }, h.deps);
const ipos = () => (upsertIPOMock.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
const details = (h: ReturnType<typeof makeDeps>) => (h.detailsUpsert.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
const rhp = (value: string): Text => ({ value, docType: 'RHP', filingDate: '2026-09-01' });

describe('E-ocr-blank-hold — an unproven OCR value leaves an empty column blank', () => {
  beforeEach(() => upsertIPOMock.mockClear());

  it('holds OCR-only values out of empty ipos and ipo_details columns, and keeps the receipt', async () => {
    const h = makeDeps();
    const summary = await run(envelope(), h);
    expect(ipos().priceRangeMax).toBeUndefined();
    expect(ipos().lotSize).toBeUndefined();
    expect(details(h).lotMultiple).toBeUndefined();
    expect(summary.skipped_lower_priority_source.join('\n')).toContain('ipos.lotSize (OCR value');
    expect(summary.receipt_fields?.find((x) => x.fieldName === 'lotSize')).toMatchObject({ value: '185', sourceText: 'OCR' });
  });

  it('writes the value when a text-page read prints the same one (the second source)', async () => {
    const h = makeDeps({ text: { 'ipos.lotSize': [rhp('185')], 'ipo_details.lotMultiple': [rhp('185')] } });
    await run(envelope(), h);
    expect(ipos().lotSize).toBe(185);
    expect(details(h).lotMultiple).toBe(185);
    expect(ipos().priceRangeMax).toBeUndefined();
  });

  it('holds when the best text read prints something else, even if an older draft agrees', async () => {
    const h = makeDeps({
      text: { 'ipos.lotSize': [{ value: '185', docType: 'DRHP', filingDate: '2026-05-01' }, rhp('180')] },
    });
    await run(envelope(), h);
    expect(ipos().lotSize).toBeUndefined();
  });

  it('holds a MIXED value the same way', async () => {
    const e = envelope();
    e.ocr_pages = [0];
    for (const f of Object.values(e.fields)) {
      (f as { pages?: number[] }).pages = [0, 2];
    }
    const h = makeDeps();
    const summary = await run(e, h);
    expect(summary.receipt_fields?.find((x) => x.fieldName === 'lotSize')?.sourceText).toBe('MIXED');
    expect(ipos().lotSize).toBeUndefined();
  });

  it('a text-layer read still fills the empty column', async () => {
    const e = envelope();
    e.ocr_pages = [];
    for (const f of Object.values(e.fields)) delete (f as { source_text?: unknown }).source_text;
    const h = makeDeps();
    await run(e, h);
    expect(ipos().lotSize).toBe(185);
  });

  it('holds when the text reads cannot be read (fail closed)', async () => {
    const h = makeDeps({ unreadableText: true });
    await run(envelope(), h);
    expect(ipos().lotSize).toBeUndefined();
    expect(details(h).lotMultiple).toBeUndefined();
  });

  it("takes the IPO's own exchange value as the second source for face value and lot multiple", async () => {
    const h = makeDeps({ stored: { faceValue: 2, lotSize: 185 }, owners: { 'ipos.faceValue': 'BSE', 'ipos.lotSize': 'NSE' } });
    await run(envelope(), h);
    expect(details(h).faceValue).toBe('2');
    expect(details(h).lotMultiple).toBe(185);
  });

  it('a sibling value no website wrote, or a different one, proves nothing', async () => {
    const h = makeDeps({ stored: { faceValue: 2, lotSize: 200 }, owners: { 'ipos.faceValue': 'DRHP', 'ipos.lotSize': 'NSE' } });
    await run(envelope(), h);
    expect(details(h).faceValue).toBeUndefined();
    expect(details(h).lotMultiple).toBeUndefined();
  });
});
