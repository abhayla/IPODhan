import { describe, expect, it } from 'vitest';
import { asReadDocument, storeType, withRatiosAdverts } from '../../../src/services/nse-ratios-advert.js';
import { selectPendingFilings, type CandidateDocument } from '../../../src/services/filing-auto-persist.js';
import { selectExtractionOnlyCandidates } from '../../../src/services/document-cycle.js';
import { documentPath } from '../../../src/services/document-store.js';

const URL = 'https://nsearchives.nseindia.com/content/ipo/RATIOS_AJPACK.zip';
const row = (over: Partial<CandidateDocument & { url: string }> = {}) => ({
  id: 'd1', type: 'RATIOS_BASIS_ISSUE_PRICE', url: URL, sha256: 'a'.repeat(64), extractionStatus: 'NOT_EXTRACTABLE',
  extractedAt: null, retryCount: 0, updatedAt: null, ...over,
});

describe('NSE ratios advert', () => {
  it('is read as the price band advert when the IPO has none', () => {
    const [doc] = withRatiosAdverts([row()]);
    expect(doc.type).toBe('PRICE_BAND_AD');
    expect(doc.extractionStatus).toBe('PENDING');
    expect(storeType(doc)).toBe('RATIOS_BASIS_ISSUE_PRICE');
  });

  it('is left alone when the IPO has a price band advert', () => {
    const docs = withRatiosAdverts([row(), row({ id: 'd2', type: 'PRICE_BAND_AD' })]);
    expect(docs[0].type).toBe('RATIOS_BASIS_ISSUE_PRICE');
  });

  it('leaves a company certificate on the basis of issue price alone', () => {
    const url = 'https://krishna.build/assets/docs/19F.%20Certificate%20on%20Basis%20of%20Issue%20Price.pdf';
    expect(asReadDocument(row({ url }), false).type).toBe('RATIOS_BASIS_ISSUE_PRICE');
  });

  it('is selected for reading from the file stored under its row type', () => {
    const seen: string[] = [];
    const { pending } = selectPendingFilings('ipo', withRatiosAdverts([row()]), [], {
      storeDir: '/s',
      fileExists: (p) => (seen.push(p), true),
    });
    expect(pending.map((d) => d.type)).toEqual(['PRICE_BAND_AD']);
    expect(seen).toEqual([documentPath('ipo', 'RATIOS_BASIS_ISSUE_PRICE', 'a'.repeat(64), '/s')]);
  });

  it('makes a listed IPO a reading candidate', () => {
    const [doc] = withRatiosAdverts([row()]);
    const seen: string[] = [];
    const picked = selectExtractionOnlyCandidates(
      [{ id: 'ipo', companyName: 'A', slug: 'a', segment: 'SME' }],
      new Map([['ipo', [{ ...doc, ipoId: 'ipo', purgedUnread: false }]]]),
      new Set(),
      { storeDir: "/s", hasStoredFile: (_i, type) => (seen.push(type), true) }
    );
    expect(picked).toHaveLength(1);
    expect(seen).toEqual(['RATIOS_BASIS_ISSUE_PRICE']);
  });
});
