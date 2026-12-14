import { describe, it, expect } from 'vitest';
import { decideRegistrarFill, isRegistrarCandidate, registrarFromDetailHtml } from '../../../src/services/detail-registrar-fill';

const base = { stored: null, held: false, otherSourceTracked: false, hasPageId: true, duplicatePageId: false } as const;

describe('A17 registrar fill decision', () => {
  it('fills a blank registrar from the page', () => {
    expect(decideRegistrarFill({ ...base, page: 'Kfin Technologies Ltd.' })).toBe('FILL');
  });
  it('treats a whitespace registrar as blank', () => {
    expect(decideRegistrarFill({ ...base, stored: '  ', page: 'Bigshare Services Pvt Ltd' })).toBe('FILL');
  });
  it('never replaces a stored registrar', () => {
    expect(decideRegistrarFill({ ...base, stored: 'MUFG Intime India Pvt Ltd', page: 'Kfin Technologies Ltd.' })).toBe('KEEP_STORED');
  });
  it('keeps a held or locked value', () => {
    expect(decideRegistrarFill({ ...base, held: true, page: 'Kfin Technologies Ltd.' })).toBe('KEEP_HELD');
  });
  it('leaves a blank that another source already tracks to that source', () => {
    expect(decideRegistrarFill({ ...base, otherSourceTracked: true, page: 'Kfin Technologies Ltd.' })).toBe('KEEP_OTHER_SOURCE');
    expect(isRegistrarCandidate({ ...base, otherSourceTracked: true })).toBe(false);
  });
  it('refuses without a page id and on a shared page id', () => {
    expect(decideRegistrarFill({ ...base, hasPageId: false, page: 'X Ltd' })).toBe('NO_PAGE_ID');
    expect(decideRegistrarFill({ ...base, duplicatePageId: true, page: 'X Ltd' })).toBe('DUPLICATE_PAGE_ID');
  });
  it('reports a page that prints no registrar and a failed read', () => {
    expect(decideRegistrarFill({ ...base, page: null })).toBe('PAGE_NO_REGISTRAR');
    expect(decideRegistrarFill({ ...base, page: 'FETCH_FAILED' })).toBe('FETCH_FAILED');
  });
  it('reads a page only for a blank, writable, unshared row', () => {
    expect(isRegistrarCandidate(base)).toBe(true);
    expect(isRegistrarCandidate({ ...base, stored: 'A Ltd' })).toBe(false);
    expect(isRegistrarCandidate({ ...base, held: true })).toBe(false);
    expect(isRegistrarCandidate({ ...base, hasPageId: false })).toBe(false);
    expect(isRegistrarCandidate({ ...base, duplicatePageId: true })).toBe(false);
  });
  it('extracts and cleans the registrar the page prints (real markup, 14 Dec 2026)', () => {
    const html = '<p><a title="IPO Registrar Review" class="registrar-name" href="/report/ipo-registrar-review/114/2/">Kfin Technologies Ltd.</a></p>';
    expect(registrarFromDetailHtml(html)).toBe('Kfin Technologies Ltd.');
    expect(registrarFromDetailHtml('<html>no registrar</html>')).toBeNull();
  });
});
