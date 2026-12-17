import { describe, expect, it } from 'vitest';
import { checkFieldCell, checkSourceRow, quoteContainsValue } from './index';

const IPO = '8d1c363a-9985-4ab2-9c63-a1d312ef0078';
const base = {
  ipoId: IPO,
  sourceType: 'RHP',
  link: 'https://example.com/rhp.pdf',
  publishedDate: '2026-12-01',
  fingerprint: 'sha256:abc',
  readAt: '2026-12-17T10:00:00+05:30',
  fields: {},
};
const stated = (value: unknown, quote: string) => ({ status: 'STATED' as const, value, quote, page: 45 });
const issuesOf = (raw: unknown) => {
  const r = checkSourceRow(raw);
  return 'issues' in r ? r.issues : null;
};

describe('field cell (D36)', () => {
  it('accepts a stated value found in its quote, with thousands commas', () => {
    expect(checkFieldCell('lot_size', stated(1785, 'Bid lot of 1,785 equity shares'))).toBeNull();
  });
  it('rejects 1.785 read from "1,785" (never auto-corrected)', () => {
    expect(checkFieldCell('lot_size', stated(1.785, 'Bid lot of 1,785 equity shares'))?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
  it('rejects a stated value with no page and no link', () => {
    expect(checkFieldCell('x', { status: 'STATED', value: 5, quote: 'five 5' })?.code).toBe('STATED_LOCATION_MISSING');
  });
  it('accepts a page link instead of a page for exchange values', () => {
    expect(checkFieldCell('x', { status: 'STATED', value: 5, quote: 'qty 5', pageLink: 'https://e.com/p' })).toBeNull();
  });
  it('rejects a missing quote and a missing value', () => {
    expect(checkFieldCell('x', { status: 'STATED', value: 5, page: 1 })?.code).toBe('STATED_QUOTE_MISSING');
    expect(checkFieldCell('x', { status: 'STATED', quote: 'q', page: 1 })?.code).toBe('STATED_VALUE_MISSING');
  });
  it('rejects a value on any non-stated status', () => {
    for (const status of ['NOT_PRINTED', 'NOT_FOUND', 'FAILED']) {
      expect(checkFieldCell('x', { status, value: 3, errorCode: 'E' } as never)?.code).toBe('NON_STATED_HAS_VALUE');
    }
  });
  it('needs an error code on FAILED, not on NOT_PRINTED', () => {
    expect(checkFieldCell('x', { status: 'FAILED' })?.code).toBe('FAILED_CODE_MISSING');
    expect(checkFieldCell('x', { status: 'FAILED', errorCode: 'OCR_UNREADABLE_PAGE_45' })).toBeNull();
    expect(checkFieldCell('x', { status: 'NOT_PRINTED' })).toBeNull();
  });
  it('rejects a cut-off piece of a number (B1)', () => {
    for (const v of [178, 85, 5, 785]) expect(quoteContainsValue(v, 'Bid lot of 1,785 equity shares')).toBe(false);
    expect(quoteContainsValue(100, 'Rs 1,000 per share')).toBe(false);
    expect(quoteContainsValue(1000, 'Rs 1,000 per share')).toBe(true);
    expect(quoteContainsValue(42.5, 'issue size of Rs 42.5 Cr')).toBe(true);
    expect(quoteContainsValue(42, 'issue size of Rs 42.5 Cr')).toBe(false);
  });
  it('does not strip "rs" inside words (W1)', () => {
    expect(quoteContainsValue('Axis', 'Axis Capital')).toBe(true);
    expect(quoteContainsValue('Axis Bank', 'Axis Bank, Kotak')).toBe(true);
    expect(quoteContainsValue('xis', 'Axis Capital')).toBe(false);
    expect(quoteContainsValue('Cars', 'Cars24 Limited')).toBe(false);
  });
  it('checks every list item against the quote', () => {
    expect(quoteContainsValue(['Axis Capital', 'JM Financial'], 'Axis Capital, JM Financial')).toBe(true);
    expect(quoteContainsValue(['Axis Capital', 'Kotak'], 'Axis Capital, JM Financial')).toBe(false);
  });
});

describe('source row layer 1 (D35)', () => {
  it('accepts a complete document row', () => {
    expect(checkSourceRow({ ...base, fields: { lot_size: stated(1785, '1,785 shares') } }).ok).toBe(true);
  });
  it('rejects a row with no IPO match, nothing corrected', () => {
    expect(issuesOf({ ...base, ipoId: null })?.map((i) => i.code)).toContain('SOURCE_IPO_UNMATCHED');
  });
  it('rejects unknown type, missing link, date, fingerprint and read time', () => {
    const codes = issuesOf({ ...base, sourceType: 'MONEYCONTROL', link: '', publishedDate: null, fingerprint: null, readAt: null })?.map((i) => i.code).sort();
    expect(codes).toEqual(['SOURCE_DATE_MISSING', 'SOURCE_LINK_MISSING', 'SOURCE_READ_TIME_MISSING', 'SOURCE_TYPE_UNKNOWN']);
  });
  it('needs a fingerprint for documents but not for exchange rows', () => {
    expect(checkSourceRow({ ...base, fingerprint: null }).ok).toBe(false);
    expect(checkSourceRow({ ...base, sourceType: 'NSE', fingerprint: null }).ok).toBe(true);
  });
  it('accepts a date marked unknown (D19)', () => {
    expect(checkSourceRow({ ...base, publishedDate: null, dateUnknown: true }).ok).toBe(true);
  });
  it('rejects the whole row when one field cell is rejected', () => {
    expect(issuesOf({ ...base, fields: { lot_size: stated(1.785, '1,785 shares') } })?.[0]).toMatchObject({ code: 'VALUE_NOT_IN_QUOTE', field: 'lot_size' });
  });
  it('reports a malformed row as SOURCE_SHAPE_INVALID', () => {
    expect(issuesOf({ sourceType: 5 })?.[0].code).toBe('SOURCE_SHAPE_INVALID');
  });
});
