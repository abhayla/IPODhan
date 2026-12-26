/**
 * E-bank-names-misread-reread: a bank name that fails the check is replaced from the same IPO's offer
 * document. Monomark's strings are the real ones (live page and advert re-read, 26 Dec 2026); the offer
 * names are what its RHP prints (scraper/tests/fixtures/monomark-rhp-banker-pages.json).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const IPO_ID = 'ab9a7204-3f27-49cc-ab65-e15c41c6059b';
const BRLM = 'Holani Consultants Private Limited';
const GARBLED_STORED = 'HDFC Bank Limited land HICICI Bank Limited';
const GARBLED_REREAD = 'HDFC BenkUnitad erd ICICIBenkUniled';

const row = (role: string, name: string) => ({
  id: `id-${role}-${name}`,
  ipoId: IPO_ID,
  role,
  name,
  normalizedName: name.toLowerCase(),
  sebiRegNo: null,
  contactPerson: null,
  phone: null,
  email: null,
  grievanceEmail: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

const receipt = (documentId: string, docType: string, role: string, name: string) => ({
  rowKey: `${role}:${name.toLowerCase()}`,
  fieldName: 'name',
  value: name,
  sourceText: 'TEXT',
  document: { documentId, docType, filingDate: null },
});
const advertReceipt = (role: string, name: string) => receipt('doc-ad', 'PRICE_BAND_AD', role, name);
const rhpReceipt = (role: string, name: string) => receipt('doc-rhp', 'RHP', role, name);

const banks = (...pairs: Array<[string, string]>) => ({
  value: pairs.map(([role, name]) => ({ role, name })),
  check: { passed: true, detail: 'banks' },
});

const RHP_BANKS = banks(
  ['SPONSOR_BANK', 'HDFC Bank Limited'],
  ['SPONSOR_BANK', 'ICICI Bank Limited'],
  ['ESCROW_BANK', 'HDFC Bank Limited'],
  ['PUBLIC_ISSUE_BANK', 'ICICI Bank Limited']
);

function deps(stored: ReturnType<typeof row>[], receipts: ReturnType<typeof receipt>[], openRefusals: unknown[] = []) {
  const replaceForIpo = vi.fn(async () => []);
  const d = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Monomark Engineering (India) Limited',
        segment: 'SME',
        offeringType: 'IPO',
        status: 'LISTED',
        listingExchanges: ['NSE'],
        registrar: null,
        leadManagers: [BRLM],
      })),
    },
    intermediaries: {
      replaceForIpo,
      listByIpoAndRole: vi.fn(async (_ipo: string, role: string) => stored.filter((r) => r.role === role)),
    },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async () => ({})) },
    financialData: { upsert: vi.fn(async () => ({})) },
    brlmTrackRecord: { upsert: vi.fn(async () => ({})) },
    ipoDetailsWriter: { upsert: vi.fn(async () => undefined) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    financialStatements: { upsert: vi.fn(async () => ({})), listByIpo: vi.fn(async () => []) },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => false),
      tableReceipts: vi.fn(async (_ipo: string, table: string) => (table === 'ipo_intermediaries' ? receipts : [])),
    },
    fieldExtractionFailures: {
      recordFailure: vi.fn(async () => ({})),
      markResolved: vi.fn(async () => undefined),
      findUnresolvedForIPO: vi.fn(async () => openRefusals),
    },
  } as unknown as FilingPersisterDeps;
  return { d, replaceForIpo };
}

async function run(docType: 'RHP' | 'PRICE_BAND_AD', fields: Record<string, unknown>, d: FilingPersisterDeps) {
  await persistFilingExtraction(
    IPO_ID,
    { doc_type: docType, fields } as unknown as FilingExtraction,
    { docType, documentId: docType === 'RHP' ? 'doc-rhp' : 'doc-ad', apply: true },
    d
  );
}

const written = (replaceForIpo: ReturnType<typeof vi.fn>) =>
  ((replaceForIpo.mock.calls[0]?.[1] ?? []) as Array<{ role: string; name: string }>).map((r) => `${r.role}:${r.name}`).sort();

/** What an advert read before 26 Dec left: a syndicate member the RHP read never prints. */
const advertStored = (sponsor: string) => [row('BRLM', BRLM), row('SYNDICATE', 'Holani Broking'), row('SPONSOR_BANK', sponsor)];
const advertPrinted = (sponsor: string) => [advertReceipt('SYNDICATE', 'Holani Broking'), advertReceipt('SPONSOR_BANK', sponsor)];

describe('bank role fill from the offer document', () => {
  it('Monomark: the RHP replaces the joined stored sponsor bank with its two banks, every other row as stored', async () => {
    const { d, replaceForIpo } = deps(advertStored(GARBLED_STORED), advertPrinted(GARBLED_STORED));
    await run('RHP', { offer_document_banks: RHP_BANKS }, d);
    expect(written(replaceForIpo)).toEqual([
      `BRLM:${BRLM}`,
      'SPONSOR_BANK:HDFC Bank Limited',
      'SPONSOR_BANK:ICICI Bank Limited',
      'SYNDICATE:Holani Broking',
    ]);
  });

  it('an IPO whose stored names pass is not touched by its RHP', async () => {
    const good = 'Kotak Mahindra Bank Limited';
    const { d, replaceForIpo } = deps(advertStored(good), advertPrinted(good));
    await run('RHP', { offer_document_banks: RHP_BANKS }, d);
    expect(replaceForIpo).not.toHaveBeenCalled();
  });

  it('an advert whose name fails takes the names the RHP printed earlier', async () => {
    const { d, replaceForIpo } = deps(
      [row('BRLM', BRLM)],
      [rhpReceipt('SPONSOR_BANK', 'HDFC Bank Limited'), rhpReceipt('SPONSOR_BANK', 'ICICI Bank Limited'), rhpReceipt('ESCROW_BANK', 'HDFC Bank Limited')]
    );
    await run('PRICE_BAND_AD', { issue_banks: banks(['SPONSOR_BANK', GARBLED_REREAD]) }, d);
    expect(written(replaceForIpo)).toEqual([`BRLM:${BRLM}`, 'SPONSOR_BANK:HDFC Bank Limited', 'SPONSOR_BANK:ICICI Bank Limited']);
  });

  it('an advert whose name fails keeps the good stored names', async () => {
    const stored = [row('BRLM', BRLM), row('SPONSOR_BANK', 'HDFC Bank Limited')];
    const { d, replaceForIpo } = deps(stored, []);
    await run('PRICE_BAND_AD', { issue_banks: banks(['SPONSOR_BANK', GARBLED_REREAD]) }, d);
    expect(written(replaceForIpo)).toEqual([`BRLM:${BRLM}`, 'SPONSOR_BANK:HDFC Bank Limited']);
  });

  it('with no offer document names the failed role stays blank', async () => {
    const { d, replaceForIpo } = deps(advertStored(GARBLED_STORED), advertPrinted(GARBLED_STORED));
    await run('PRICE_BAND_AD', { issue_banks: banks(['SPONSOR_BANK', GARBLED_REREAD]) }, d);
    expect(written(replaceForIpo)).toEqual([`BRLM:${BRLM}`]);
  });

  it('a role left blank by a refused advert name is filled by a later RHP read', async () => {
    const stored = [row('BRLM', BRLM), row('SYNDICATE', 'Holani Broking')];
    const open = [{ tableName: 'ipo_intermediaries', fieldName: 'SPONSOR_BANK', ruleId: 'DOC_HOLD:BANK_NAME' }];
    const { d, replaceForIpo } = deps(stored, [advertReceipt('SYNDICATE', 'Holani Broking')], open);
    await run('RHP', { offer_document_banks: RHP_BANKS }, d);
    expect(written(replaceForIpo)).toEqual([
      `BRLM:${BRLM}`,
      'SPONSOR_BANK:HDFC Bank Limited',
      'SPONSOR_BANK:ICICI Bank Limited',
      'SYNDICATE:Holani Broking',
    ]);
  });

  it('a protected (admin) list is not written', async () => {
    const { d, replaceForIpo } = deps(advertStored(GARBLED_STORED), advertPrinted(GARBLED_STORED));
    d.protectionFilter = vi.fn(async (_ipo, table: string, data: Record<string, unknown>) => ({
      filtered: table === 'ipo_intermediaries' ? {} : data,
    })) as never;
    await run('RHP', { offer_document_banks: RHP_BANKS }, d);
    expect(replaceForIpo).not.toHaveBeenCalled();
  });
});
