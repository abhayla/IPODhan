import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { pickBlankCause, BLANK_CAUSE_FIELDS, type BlankCauseEvidence } from '../../../src/services/blank-cause.js';
import { STATED_ABSENCE_REASONS, NOTHING_TO_STATE_REASONS } from '../../../src/config/stated-absence-reasons.js';
// @ts-expect-error -- plain .mjs without types
import { FIELDS } from '../../../../scripts/lib/page-completeness.mjs';

const REASON = [...STATED_ABSENCE_REASONS].find((r) => !NOTHING_TO_STATE_REASONS.has(r))!;
const PE = BLANK_CAUSE_FIELDS.get('emp_disc')!;
const RISK = BLANK_CAUSE_FIELDS.get('risk_count')!;
const MCAP = BLANK_CAUSE_FIELDS.get('mcap')!;
const AFTER = '2026-12-28T00:00:00.000Z';
const BEFORE = '2026-12-01T00:00:00.000Z';

const rhp = (over: Partial<BlankCauseEvidence['documents'][number]> = {}) => ({
  id: 'd1',
  type: 'RHP',
  readByCurrentReader: true,
  readAt: AFTER,
  answers: {} as Record<string, { s: string; r?: string; p?: number }>,
  ...over,
});
const ev = (over: Partial<BlankCauseEvidence> = {}): BlankCauseEvidence => ({
  documents: [rhp()],
  answersKeptSince: '2026-12-27T01:30:00.000Z',
  ...over,
});
const get = (k: string) => BLANK_CAUSE_FIELDS.get(k)!;
type Answers = Record<string, { s: string; r?: string }>;
const doc = (type: string, answers: Answers | undefined, read = true) =>
  rhp({ id: type, type, answers, readByCurrentReader: read });
const cause = (k: string, documents: BlankCauseEvidence['documents']) => pickBlankCause(get(k), ev({ documents })).cause;

describe('blank-cause registry', () => {
  it('holds the 153-field list plus price per share, and every counted page field', () => {
    expect(BLANK_CAUSE_FIELDS.size).toBe(154);
    const page61 = new Set([...BLANK_CAUSE_FIELDS.values()].map((f) => f.page61));
    for (const f of FIELDS) expect(page61.has(f.key), f.key).toBe(true);
    for (const k of BLANK_CAUSE_FIELDS.keys()) expect(k.length, k).toBeLessThanOrEqual(60);
  });

  it('has 18 fields the page does not show (round 1 list as corrected on 26 December)', () => {
    expect([...BLANK_CAUSE_FIELDS.values()].filter((f) => f.notShown)).toHaveLength(18);
    for (const k of ['fresh_shares', 'ofs_shares', 'val.eps.post', 'val.pe.post']) expect(get(k).notShown, k).toBeUndefined();
  });

  it('a field the page has no place for is NOT_SHOWN_BY_US whatever the documents say', () => {
    const field = BLANK_CAUSE_FIELDS.get('doc:credit rating')!;
    expect(pickBlankCause(field, ev()).cause).toBe('NOT_SHOWN_BY_US');
  });

  it('only names reader fields the reader emits, and inputs that exist', () => {
    const dir = join(__dirname, '../../../scripts');
    const py = readdirSync(dir).filter((n) => n.endsWith('.py') && !n.startsWith('test_')).map((n) => readFileSync(join(dir, n), 'utf8')).join('\n');
    for (const f of BLANK_CAUSE_FIELDS.values()) {
      for (const n of f.reader ?? []) expect(py.includes(`"${n}"`) || py.includes(`'${n}'`), `${f.key}: ${n}`).toBe(true);
      for (const i of f.inputs ?? []) expect(BLANK_CAUSE_FIELDS.has(i), `${f.key} input ${i}`).toBe(true);
    }
  });
});

describe('pickBlankCause', () => {
  it('rule or date proofs come before any document evidence', () => {
    expect(pickBlankCause(RISK, ev({ notApplicable: true, notAnnounced: true, documents: [] })).cause).toBe('NOT_APPLICABLE');
    expect(pickBlankCause(RISK, ev({ notAnnounced: true, documents: [] })).cause).toBe('NOT_ANNOUNCED_YET');
  });

  it('a printed statement of absence gives NOT_PRINTED with its page, unless another site shows a value', () => {
    const documents = [rhp({ answers: { risk_factors: { s: 'STATED_NOT_PRINTED', r: REASON, p: 4 } } })];
    expect(pickBlankCause(RISK, ev({ documents }))).toMatchObject({ cause: 'NOT_PRINTED', proof: { documentId: 'd1', page: 4 } });
    expect(pickBlankCause(RISK, ev({ documents, anotherSiteShows: true })).cause).toBe('UNKNOWN');
  });

  it('a printed "nothing to state" reason is NOT_APPLICABLE', () => {
    const documents = [doc('PRICE_BAND_AD', { pe_at_cap: { s: 'STATED_NOT_PRINTED', r: 'not_ascertainable_loss' } })];
    expect(cause('pe', documents)).toBe('NOT_APPLICABLE');
  });

  it('an unreviewed absence reason is not proof', () => {
    const documents = [rhp({ answers: { risk_factors: { s: 'STATED_NOT_PRINTED', r: 'made_up_reason' } } })];
    expect(pickBlankCause(RISK, ev({ documents })).cause).toBe('UNKNOWN');
  });

  it('NO_DOCUMENT when no document that could carry it is stored', () => {
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ type: 'DRHP' })] })).cause).toBe('NO_DOCUMENT');
  });

  it('an unread document, or one read before answers were kept, is NOT_READ_YET', () => {
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ readByCurrentReader: false, answers: undefined })] })).cause).toBe('NOT_READ_YET');
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ readAt: BEFORE, answers: undefined })] })).cause).toBe('NOT_READ_YET');
  });

  it('read since answers were kept but none stored is UNKNOWN, so the alarm sees it', () => {
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ answers: undefined })] })).cause).toBe('UNKNOWN');
  });

  it.each([
    ['MISSED', 'UNKNOWN'],
    ['LOW_CONFIDENCE_OCR', 'READER_MISSED'],
    ['REFUSED', 'REFUSED'],
    ['VALUE', 'READ_NOT_PUBLISHED'],
  ])('reader answered %s -> %s', (s, cause) => {
    expect(pickBlankCause(RISK, ev({ documents: [rhp({ answers: { risk_factors: { s } } })] })).cause).toBe(cause);
  });

  it('an open refusal row is REFUSED with the check named', () => {
    expect(pickBlankCause(RISK, ev({ refusal: { rule: 'R-1' } }))).toMatchObject({ cause: 'REFUSED', proof: { rule: 'R-1' } });
  });

  it('exchange and calculated fields name their own failure', () => {
    // Not claimed until a real case is checked by hand.
    expect(pickBlankCause(PE, ev({ sourceAsked: true })).cause).not.toBe('SOURCE_NO_ANSWER');
    expect(pickBlankCause(MCAP, ev({ blankInputs: ['shares_post'] }))).toMatchObject({ cause: 'INPUT_MISSING', proof: { inputs: ['shares_post'] } });
    expect(pickBlankCause(MCAP, ev({ blankInputs: [] })).cause).toBe('UNKNOWN');
  });
});

describe('registry rows name the right reader', () => {
  it.each([
    ['co_phone', ['compliance_officer_phone']],
    ['co_email', ['compliance_officer_email']],
    ['co_name', ['compliance_officer']],
    ['phone', ['company_phone']],
    ['email', ['company_email']],
    ['reg_phone', ['registrar_phone']],
    ['reg_email', ['registrar_email']],
    ['anchor_date', ['anchor_bid_date']],
    ['emp_disc', ['employee_discount']],
    ['syndicate', ['syndicate_members']],
    ['sponsor', ['issue_banks']],
    ['pe', ['pe_at_floor', 'pe_at_cap']],
    ['ind.*.pe', undefined],
  ])('%s', (key, reader) => {
    expect(get(key).reader).toEqual(reader);
  });
});

describe('one read value never hides the blank one', () => {
  it('a missed part is READER_MISSED though another part was read', () => {
    expect(cause('rsv.*.shares', [rhp({ answers: { rsv_qib: { s: 'VALUE' }, rsv_retail: { s: 'LOW_CONFIDENCE_OCR' } } })])).toBe('READER_MISSED');
  });

  it('a value in a whole table does not say the cell was read', () => {
    expect(cause('fin.nav.P', [rhp({ answers: { period_figures: { s: 'VALUE' } } })])).toBe('UNKNOWN');
  });
});

describe('two documents', () => {
  const placeholder: Answers = { rsv_qib: { s: 'STATED_NOT_PRINTED', r: 'category_counts_printed_blank' } };
  const rhpDoc = (a: Answers) => doc('RHP', a);

  it('an RHP placeholder proves nothing while the prospectus is unread, missed or refused', () => {
    expect(cause('rsv', [rhpDoc(placeholder), doc('PROSPECTUS', undefined, false)])).toBe('NOT_READ_YET');
    expect(cause('rsv', [rhpDoc(placeholder), doc('PROSPECTUS', { rsv_qib: { s: 'LOW_CONFIDENCE_OCR' } })])).toBe('READER_MISSED');
    expect(cause('rsv', [rhpDoc(placeholder), doc('PROSPECTUS', { rsv_qib: { s: 'REFUSED' } })])).toBe('REFUSED');
  });

  it('a refusal in the advert outranks a miss in the RHP', () => {
    const documents = [rhpDoc({ price_band_cap: { s: 'MISSED' } }), doc('PRICE_BAND_AD', { price_band_cap: { s: 'REFUSED' } })];
    expect(cause('price_band', documents)).toBe('REFUSED');
  });

  it('a value in the RHP is not hidden by an unread advert, nor is an open refusal', () => {
    const documents = [rhpDoc({ face_value: { s: 'VALUE' } }), doc('PRICE_BAND_AD', undefined, false)];
    expect(cause('face', documents)).toBe('READ_NOT_PUBLISHED');
    expect(pickBlankCause(get('face'), ev({ documents, refusal: { rule: 'R-1' } })).cause).toBe('REFUSED');
  });
});

describe('an absence needs the latest document to say so about the whole field', () => {
  const nil: Answers = { waca_last_1y: { s: 'STATED_NOT_PRINTED', r: 'not_ascertainable_loss' } };

  it('a prospectus read with no answer for the field blocks the RHP placeholder', () => {
    const rhpDoc = doc('RHP', { rsv_qib: { s: 'STATED_NOT_PRINTED', r: 'category_counts_printed_blank' } });
    expect(cause('rsv', [rhpDoc, doc('PROSPECTUS', {})])).toBe('UNKNOWN');
  });

  it('one stated name never hides a missed one', () => {
    const advert = doc('PRICE_BAND_AD', { ...nil, waca_last_3y: { s: 'LOW_CONFIDENCE_OCR' } });
    expect(cause('wacc.*.cost', [advert])).toBe('READER_MISSED');
  });

  const advertOnly = [...BLANK_CAUSE_FIELDS.values()].filter((f) => f.answeredBy).map((f) => f.key);

  it('covers the rows only the advert reader answers', () => {
    expect(advertOnly).toHaveLength(13);
    for (const k of ['issue_banks', 'sponsor', 'syndicate', 'prom.*.cost', 'fin.ronw', 'kpi_ronw', 'wacc.*.multiple', 'pe']) expect(advertOnly).toContain(k);
  });

  it.each(advertOnly)('%s: an RHP read and no advert is UNKNOWN, nothing held is NO_DOCUMENT', (key) => {
    expect(cause(key, [rhp({ answers: {} })])).toBe('UNKNOWN');
    expect(cause(key, [doc('RHP', undefined, false)])).toBe('UNKNOWN');
    expect(cause(key, [])).toBe('NO_DOCUMENT');
  });

  it('a missed secondary-transaction row is not a reader fault', () => {
    const state = (s: string, r?: string) => doc('PRICE_BAND_AD', { cap_multiple_last_3y: { s, r }, cap_multiple_of_waca_secondary: { s: 'MISSED' } });
    expect(cause('wacc.*.multiple', [state('STATED_NOT_PRINTED', 'not_applicable_no_qualifying_transaction')])).toBe('NOT_PRINTED');
    expect(cause('wacc.*.multiple', [state('VALUE')])).toBe('UNKNOWN');
    expect(cause('wacc.*.multiple', [state('LOW_CONFIDENCE_OCR')])).toBe('READER_MISSED');
  });
});

describe('a cause the picker is not sure of is UNKNOWN (cases from the 40 real blanks)', () => {
  const missed = (name: string) => [rhp({ answers: { [name]: { s: 'MISSED' } } })];

  it('objects of an offer for sale do not exist, though the reader says it missed them', () => {
    expect(pickBlankCause(get('obj'), ev({ documents: missed('objects_of_offer'), saleType: 'OFS_ONLY' })).cause).toBe('NOT_APPLICABLE');
  });

  it('a miss on a field that needs a part of the offer we do not know about is UNKNOWN', () => {
    expect(cause('obj', missed('objects_of_offer'))).toBe('UNKNOWN');
    expect(pickBlankCause(get('obj'), ev({ documents: [rhp({ answers: { objects_of_offer: { s: 'LOW_CONFIDENCE_OCR' } } })], saleType: 'BOTH' })).cause).toBe('READER_MISSED');
  });

  it('selling shareholders of a fresh issue are not applicable', () => {
    expect(pickBlankCause(get('seller'), ev({ documents: missed('selling_shareholders'), saleType: 'FRESH_ONLY' })).cause).toBe('NOT_APPLICABLE');
  });

  it('an ISIN the RHP does not print is not a reader miss', () => {
    expect(cause('isin', missed('isin'))).toBe('UNKNOWN');
  });

  it('a refusal by the advert on selling shareholders is seen', () => {
    const documents = [doc('PRICE_BAND_AD', { promoter_selling_shareholders: { s: 'REFUSED' } })];
    expect(cause('seller', documents)).toBe('REFUSED');
  });
});

describe('"not found" is a reader fault only where the document always prints the field', () => {
  const miss = (type: string, name: string) => [doc(type, { [name]: { s: 'MISSED' } })];

  it('lead managers missed on an offer document is a reader fault', () => {
    expect(cause('lm', miss('RHP', 'lead_managers'))).toBe('READER_MISSED');
  });

  it('a price band not found on an RHP is not', () => {
    expect(cause('price_band', miss('RHP', 'price_band_cap'))).toBe('UNKNOWN');
    expect(cause('price_band', miss('PRICE_BAND_AD', 'price_band_cap'))).toBe('READER_MISSED');
  });

  it('an advert that prints no return on net worth is not a reader fault (Apar Advertisers)', () => {
    expect(cause('fin.ronw', miss('PRICE_BAND_AD', 'ronw_by_fy'))).toBe('UNKNOWN');
  });
});

describe('causes with no hand-checked real case yet', () => {
  it('a filing that disagrees is stored as UNKNOWN', () => {
    expect(pickBlankCause(RISK, ev({ filingDisagrees: { documentId: 'd', page: 3 } })).cause).toBe('UNKNOWN');
  });
});

describe('never absent or not applicable while anything says otherwise (review of PR 2603, B1 to B3)', () => {
  const legs = [
    ['seller', 'FRESH_ONLY'],
    ['seller.*.shares', 'FRESH_ONLY'],
    ['ofs', 'FRESH_ONLY'],
    ['obj', 'OFS_ONLY'],
  ] as const;

  it.each(legs)('B1 %s (%s): another site shows a value -> UNKNOWN', (key, saleType) => {
    expect(pickBlankCause(get(key), ev({ saleType, anotherSiteShows: true })).cause).toBe('UNKNOWN');
    expect(pickBlankCause(get(key), ev({ notApplicable: true, anotherSiteShows: true })).cause).toBe('UNKNOWN');
  });

  it.each([
    ['ofs', 'ofs_shares', { saleType: 'FRESH_ONLY' as const }],
    ['seller', 'selling_shareholders', { saleType: 'FRESH_ONLY' as const }],
    ['emp_disc', 'employee_discount', { notApplicable: true }],
    ['mm_name', 'market_maker_name', { notApplicable: true }],
  ])('B2 %s: our own current document holds a value -> UNKNOWN', (key, name, over) => {
    const documents = [rhp({ answers: { [name]: { s: 'VALUE' } } })];
    expect(pickBlankCause(get(key), ev({ ...over, documents })).cause).toBe('UNKNOWN');
  });

  it('B3 a site that did not load blocks both claims', () => {
    const documents = [rhp({ answers: { risk_factors: { s: 'STATED_NOT_PRINTED', r: REASON } } })];
    expect(pickBlankCause(RISK, ev({ documents, otherSitesUnread: true })).cause).toBe('UNKNOWN');
    expect(pickBlankCause(RISK, ev({ notApplicable: true, otherSitesUnread: true })).cause).toBe('UNKNOWN');
    expect(pickBlankCause(get('seller'), ev({ saleType: 'FRESH_ONLY', otherSitesUnread: true })).cause).toBe('UNKNOWN');
  });

  it('B3 a stored value in a document awaiting a re-read blocks NOT_PRINTED', () => {
    const documents = [
      doc('PROSPECTUS', { risk_factors: { s: 'STATED_NOT_PRINTED', r: REASON } }),
      doc('RHP', { risk_factors: { s: 'VALUE' } }, false),
    ];
    expect(pickBlankCause(RISK, ev({ documents })).cause).not.toBe('NOT_PRINTED');
  });
});
