/**
 * E-ocr-share-sum-proof (OD-383): an OCR-read "shares after the issue" leaves OD-307's hold only when
 * the offer document's text-layer counts add up to it. Input is the real OCR envelope of Oswal Cables'
 * price band advertisement; the text reads are the figures its RHP prints.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const IPO_ID = '6238beb5-0b91-4cc4-b341-fb554dfc350c';
const FIXTURE = resolve(__dirname, '../../fixtures/ocr/oswal-cables-price-band-ad.envelope.json');
type Envelope = FilingExtraction & { fields: Record<string, { value: unknown }> };
const envelope = (): Envelope => JSON.parse(readFileSync(FIXTURE, 'utf-8')) as Envelope;

type Text = { value: string; docType: string };
const rhp = (value: string): Text[] => [{ value, docType: 'RHP' }];
const OSWAL_TEXT = { sharesPreIssue: rhp('189000000'), freshIssue: rhp('3000000000') };

interface Opts {
  text?: Record<string, Text[]>;
  stored?: Record<string, unknown>;
  corrigendum?: boolean;
  noCorrigendumReader?: boolean;
  storedShares?: number;
}

async function run(e: Envelope, opts: Opts = {}) {
  const text = opts.text ?? OSWAL_TEXT;
  const detailsUpsert = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Oswal Cables Limited',
        slug: 'oswal-cables',
        segment: 'MAINBOARD',
        offeringType: 'IPO',
        status: 'UPCOMING',
        listingExchanges: ['BSE', 'NSE'],
        priceRangeMin: 100,
        priceRangeMax: 106,
        lotSize: 141,
        faceValue: 5,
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
    // A count a document wrote is owned by that document, so OD-161(b) and OD-224 leave it to this rule.
    fieldSources: {
      findByField: vi.fn(async () => (opts.storedShares === undefined ? null : { source: 'DRHP' })),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert: detailsUpsert },
    ocrPrecedence: {
      textReceipts: vi.fn(async (_id: string, _table: string, field: string) =>
        (text[field] ?? []).map((t, i) => ({
          value: t.value,
          document: { id: `${field}-${i}`, docType: t.docType, filingDate: '2026-12-21', sha256: null },
        }))
      ),
      ...(opts.noCorrigendumReader ? {} : { corrigendumOnFile: vi.fn(async () => opts.corrigendum ?? false) }),
      documentRef: vi.fn(async (id: string) => ({ id, docType: 'PRICE_BAND_AD', filingDate: '2026-12-22', sha256: null })),
      storedDetails: vi.fn(async () => (opts.storedShares === undefined ? null : { sharesPostIssue: opts.storedShares })),
    },
  } as unknown as FilingPersisterDeps;
  const summary = await persistFilingExtraction(IPO_ID, e, { docType: 'PRICE_BAND_AD', documentId: 'ad', apply: true }, deps);
  const written = (detailsUpsert.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>;
  return { summary, written };
}

const released = async (e: Envelope, opts?: Opts) => (await run(e, opts)).written.sharesPostIssue;
const withField = (name: string, value: unknown): Envelope => {
  const e = envelope();
  e.fields[name].value = value;
  return e;
};

describe('E-ocr-share-sum-proof — OCR-read shares after the issue proven by text reads', () => {
  it('releases Oswal: 189,000,000 (RHP) + Rs 300 crore / 106 = 217,301,886', async () => {
    expect(await released(envelope())).toBe(217301886);
  });

  it('releases only the share count: no other OCR figure leaves the hold', async () => {
    const { written } = await run(envelope());
    expect(Object.keys(written)).not.toContain('promoterSharesHeld');
  });

  it('holds one wrong digit in the advert count', async () => {
    expect(await released(withField('post_offer_shares_at_cap', 217301885))).toBeUndefined();
  });

  it('holds one wrong digit in the text count before the issue', async () => {
    expect(await released(envelope(), { text: { ...OSWAL_TEXT, sharesPreIssue: rhp('189000001') } })).toBeUndefined();
  });

  it('holds when the printed market cap is not the count times the cap price', async () => {
    expect(await released(withField('market_cap_at_cap', 23043.0))).toBeUndefined();
    expect(await released(withField('market_cap_at_cap', null))).toBeUndefined();
  });

  it('holds while a correction notice is unresolved, or when that cannot be asked', async () => {
    expect(await released(envelope(), { corrigendum: true })).toBeUndefined();
    expect(await released(envelope(), { noCorrigendumReader: true })).toBeUndefined();
  });

  it('holds with no text-layer count before the issue, or no text-layer fresh issue amount', async () => {
    expect(await released(envelope(), { text: { freshIssue: rhp('3000000000') } })).toBeUndefined();
    expect(await released(envelope(), { text: { sharesPreIssue: rhp('189000000') } })).toBeUndefined();
  });

  it('takes the two figures from a red herring prospectus or prospectus only', async () => {
    const advert = [{ value: '189000000', docType: 'PRICE_BAND_AD' }];
    expect(await released(envelope(), { text: { ...OSWAL_TEXT, sharesPreIssue: advert } })).toBeUndefined();
    const drhp = [{ value: '189000000', docType: 'DRHP' }];
    expect(await released(envelope(), { text: { ...OSWAL_TEXT, sharesPreIssue: drhp } })).toBeUndefined();
  });

  it('holds when part of the fresh issue is sold at a discount price', async () => {
    // 2,83,49,000 shares: what Rs 300 crore buys when a part is priced below Rs 106.
    const e = withField('post_offer_shares_at_cap', 217349000);
    e.fields.market_cap_at_cap.value = 23038.994;
    expect(await released(e)).toBeUndefined();
  });

  it('holds when the upper price the IPO holds is not the one the advert prints', async () => {
    expect(await released(envelope(), { stored: { priceRangeMax: 108 } })).toBeUndefined();
    expect(await released(envelope(), { stored: { priceRangeMax: null } })).toBeUndefined();
  });

  it('never replaces a stored count with a different OCR count the arithmetic does not prove', async () => {
    const e = withField('post_offer_shares_at_cap', 217381886);
    e.fields.market_cap_at_cap.value = 23042.48;
    expect(await released(e, { storedShares: 217301886 })).toBeUndefined();
  });

  it('corrects a stored count when the OCR count is the proven one', async () => {
    expect(await released(envelope(), { storedShares: 217381886 })).toBe(217301886);
  });

});
