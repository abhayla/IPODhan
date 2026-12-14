import { describe, it, expect } from 'vitest';
import {
  classifyFailure,
  documentExtractionBlocked,
  markUnfinished,
  parkedByEnvironmentUnderOldRule,
  unreadReasonsAreEnvironmental,
  unreadReasonsFromError,
  withFailedVersion,
  ENV_UNAVAILABLE_MARKER,
  UNFINISHED_READ_CAPS,
} from '../../../src/services/filing-auto-persist.js';

const V = 'extract_filing.py@2026-10-04';
const SHA = 'a'.repeat(64);
const ENV_RAW = '4 page(s) never read [3,185,305,311] (ocr_backend_unavailable:rapidocr)';

// What the 26 stored rows look like today (staging wake log, 13 Dec 2026).
const OLD_PARKED = withFailedVersion(
  `UNFINISHED_EXHAUSTED: 2/2 INCOMPLETE_PAGES: INCOMPLETE_PAGES:2@1796723269187:${ENV_RAW}`,
  V,
  SHA
);

describe('A18: environment-caused unread pages heal on their own', () => {
  it('only ocr_backend_unavailable reasons are environmental', () => {
    expect(unreadReasonsAreEnvironmental(['ocr_backend_unavailable:rapidocr'])).toBe(true);
    expect(unreadReasonsAreEnvironmental(['ocr_backend_unavailable:rapidocr [x]'])).toBe(true);
    expect(unreadReasonsAreEnvironmental(['ceiling_reached'])).toBe(false);
    expect(unreadReasonsAreEnvironmental(['ocr_backend_unavailable:rapidocr', 'corrupt_page'])).toBe(false);
    expect(unreadReasonsAreEnvironmental([])).toBe(false);
  });

  it('a row parked by the old rule for an environment cause is re-read at the same identity', () => {
    expect(parkedByEnvironmentUnderOldRule(OLD_PARKED)).toBe(true);
    const gate = documentExtractionBlocked(
      { extractionStatus: 'FAILED', extractionError: OLD_PARKED, retryCount: 2, updatedAt: null, sha256: SHA },
      V
    );
    expect(gate.blocked).toBe(false);
  });

  it('an old-rule park for a document cause stays parked', () => {
    const err = withFailedVersion(
      'UNFINISHED_EXHAUSTED: 2/2 INCOMPLETE_PAGES: INCOMPLETE_PAGES:2@1:3 page(s) never read [1,2,3] (ceiling_reached)',
      V,
      SHA
    );
    expect(parkedByEnvironmentUnderOldRule(err)).toBe(false);
    const gate = documentExtractionBlocked(
      { extractionStatus: 'FAILED', extractionError: err, retryCount: 2, updatedAt: null, sha256: SHA },
      V
    );
    expect(gate.blocked).toBe(true);
  });

  it('a row parked for MIXED reasons (environment and document) is not readmitted', () => {
    const err = withFailedVersion(
      'UNFINISHED_EXHAUSTED: 2/2 INCOMPLETE_PAGES: INCOMPLETE_PAGES:2@1:3 page(s) never read [1,2,3] (ocr_backend_unavailable:rapidocr,ceiling_reached)',
      V,
      SHA
    );
    expect(parkedByEnvironmentUnderOldRule(err)).toBe(false);
    expect(
      documentExtractionBlocked(
        { extractionStatus: 'FAILED', extractionError: err, retryCount: 2, updatedAt: null, sha256: SHA },
        V
      ).blocked
    ).toBe(true);
  });

  it('the reason survives the 1000-character cap on a long page list (reasons come before the pages)', () => {
    const pages = Array.from({ length: 600 }, (_, i) => i + 1);
    const raw = `${pages.length} page(s) never read (ocr_backend_unavailable:rapidocr) pages [${pages.join(',')}]`;
    const marked = markUnfinished(ENV_UNAVAILABLE_MARKER, null, raw, V, SHA);
    const stored = withFailedVersion(marked, V, SHA).slice(0, 1000);
    expect(unreadReasonsFromError(stored)).toEqual(['ocr_backend_unavailable:rapidocr']);
  });

  it('a legacy row truncated mid-reason is still read as environmental; one with no reason text is not', () => {
    expect(unreadReasonsFromError('2 page(s) never read [1,2] (ocr_backend_unavailable:ra')).toEqual(['ocr_backend_unavailable:ra']);
    expect(unreadReasonsFromError('x page(s) never read [1,2,3,4,5')).toBeNull();
  });

  it('an environment stop is counted on its own cap, not the document cap of 2', () => {
    let err = markUnfinished(ENV_UNAVAILABLE_MARKER, OLD_PARKED, ENV_RAW, V, SHA);
    expect(err.startsWith('ENV_UNAVAILABLE:1@')).toBe(true);
    const stored = withFailedVersion(err, V, SHA);
    const gate = documentExtractionBlocked(
      { extractionStatus: 'FAILED', extractionError: stored, retryCount: 3, updatedAt: null, sha256: SHA },
      V
    );
    expect(gate.blocked).toBe(false); // 1 of 4, re-read at the next pass
    expect(UNFINISHED_READ_CAPS[ENV_UNAVAILABLE_MARKER]).toBe(4);
  });

  it('after 4 stops with the environment still broken the document is parked, and stays parked', () => {
    let prev: string | null = null;
    let last: { error: string; parked?: boolean } = { error: '' };
    for (let i = 1; i <= 4; i++) {
      const raw = markUnfinished(ENV_UNAVAILABLE_MARKER, prev, ENV_RAW, V, SHA);
      last = classifyFailure(i, V, raw, { kind: 'incomplete_pages', sha256: SHA });
      prev = last.error;
    }
    expect(last.parked).toBe(true);
    expect(last.error).toContain('UNFINISHED_EXHAUSTED: 4/4 ENV_UNAVAILABLE');
    const gate = documentExtractionBlocked(
      { extractionStatus: 'FAILED', extractionError: last.error, retryCount: 4, updatedAt: null, sha256: SHA },
      V
    );
    expect(gate.blocked).toBe(true); // not the old-rule park: no loop
    // a new extractor version still readmits it
    expect(
      documentExtractionBlocked(
        { extractionStatus: 'FAILED', extractionError: last.error, retryCount: 4, updatedAt: null, sha256: SHA },
        'extract_filing.py@2026-12-20'
      ).blocked
    ).toBe(false);
  });
});
