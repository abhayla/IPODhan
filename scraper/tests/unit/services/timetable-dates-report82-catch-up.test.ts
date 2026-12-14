import { describe, it, expect } from 'vitest';
import {
  DATES_CATCH_UP_TOOL, collectWindowsByPageId, decideDatesCatchUp, decideListingDateCatchUp, isoDay, type ListingDateInput, type DateFieldInput, type DatesInput,
} from '../../../src/services/timetable-dates-report82-catch-up';

const f = (stored: string | null, source: string | null, over: Partial<DateFieldInput> = {}): DateFieldInput => ({ stored, source, lineage: null, held: false, ...over });
const input = (over: Partial<DatesInput>): DatesInput => ({
  hasPageId: true,
  reference: { openDate: '2026-08-19', closeDate: '2026-08-21' },
  open: f('2026-08-15', 'MONEYCONTROL'),
  close: f('2026-08-22', 'MONEYCONTROL'),
  listingDate: '2026-08-26',
  today: '2026-12-13',
  replaceRetiredWebsite: false,
  ...over,
});
const v = (i: DatesInput) => decideDatesCatchUp(i).map((d) => d.verdict);

describe('OD-183 open and close date catch-up', () => {
  it("replaces Chittorgarh's own earlier dates (real: Sai Urja 2026-09-23/25 against the list's 09-25/29)", () => {
    const d = decideDatesCatchUp(input({
      reference: { openDate: '2026-09-25', closeDate: '2026-09-29' },
      open: f('2026-09-23', 'CHITTORGARH'), close: f('2026-09-25', 'CHITTORGARH'), listingDate: '2026-10-05',
    }));
    expect(d.map((x) => [x.verdict, x.reference])).toEqual([['WRITE', '2026-09-25'], ['WRITE', '2026-09-29']]);
  });

  it('keeps a retired website date until the owner allows it (real: Mopshop, Moneycontrol wrote Sat 2026-08-15)', () => {
    expect(v(input({}))).toEqual(['KEEP_RETIRED_WEBSITE', 'KEEP_RETIRED_WEBSITE']);
    expect(v(input({ replaceRetiredWebsite: true }))).toEqual(['WRITE', 'WRITE']);
  });

  it('never replaces an exchange, document, admin or untracked date, whatever the flag', () => {
    for (const [source, verdict] of [['NSE', 'KEEP_EXCHANGE'], ['BSE', 'KEEP_EXCHANGE'], ['DRHP', 'KEEP_DOCUMENT'], ['ADMIN', 'KEEP_ADMIN'], [null, 'KEEP_UNTRACKED'], ['SOMETHING_NEW', 'KEEP_OTHER_SOURCE']] as const) {
      expect(v(input({ replaceRetiredWebsite: true, open: f('2026-08-15', source), close: f('2026-08-21', 'CHITTORGARH') }))).toEqual([verdict, 'NOOP_SAME']);
    }
  });

  it('keeps a held field, an equal date, a blank, and a date this tool already wrote', () => {
    expect(v(input({ open: f('2026-08-18', 'CHITTORGARH', { held: true }), close: f('2026-08-21', 'CHITTORGARH') }))).toEqual(['KEEP_HELD', 'NOOP_SAME']);
    expect(v(input({ open: f(null, null), close: f('2026-08-21', 'CHITTORGARH') }))).toEqual(['KEEP_EMPTY', 'NOOP_SAME']);
    expect(v(input({ open: f('2026-08-18', 'CHITTORGARH', { lineage: { tool: DATES_CATCH_UP_TOOL } }), close: f('2026-08-21', 'CHITTORGARH') }))).toEqual(['ALREADY_CAUGHT_UP', 'NOOP_SAME']);
  });

  it('keeps a Chittorgarh-labelled date that an exchange or a document has also stated (provenance is not re-stamped on a repeat, OD-73)', () => {
    const nse = [{ at: '2026-08-18T10:00:00Z', value: '2026-08-18', source: 'NSE', outcome: 'SUPPLIED' }];
    const silent = [{ at: '2026-10-07T16:56:13Z', value: null, source: 'BSE', outcome: 'NOT_AVAILABLE_YET' }, { value: '2026-08-19', source: 'CHITTORGARH', outcome: 'SUPPLIED' }];
    const close = f('2026-08-21', 'CHITTORGARH');
    expect(v(input({ open: f('2026-08-18', 'CHITTORGARH', { witnesses: nse }), close }))).toEqual(['KEEP_CREDIBLE_WITNESS', 'NOOP_SAME']);
    expect(v(input({ replaceRetiredWebsite: true, open: f('2026-08-15', 'MONEYCONTROL', { witnesses: [{ value: '2026-08-15', source: 'DRHP' }] }), close }))).toEqual(['KEEP_CREDIBLE_WITNESS', 'NOOP_SAME']);
    // An exchange that answered "nothing yet" and Chittorgarh's own witness are not credible statements.
    expect(v(input({ open: f('2026-08-18', 'CHITTORGARH', { witnesses: silent }), close }))).toEqual(['WRITE', 'NOOP_SAME']);
  });

  it('identity and list problems write nothing', () => {
    expect(v(input({ hasPageId: false }))).toEqual(['NO_PAGE_ID', 'NO_PAGE_ID']);
    expect(v(input({ duplicatePageId: true }))).toEqual(['DUPLICATE_PAGE_ID', 'DUPLICATE_PAGE_ID']);
    expect(v(input({ reference: 'AMBIGUOUS' }))).toEqual(['REFERENCE_AMBIGUOUS', 'REFERENCE_AMBIGUOUS']);
    expect(v(input({ reference: undefined }))).toEqual(['NO_REFERENCE', 'NO_REFERENCE']);
    expect(v(input({ reference: { openDate: null, closeDate: '2026-08-21' }, open: f('2026-08-15', 'CHITTORGARH'), close: f('2026-08-21', 'CHITTORGARH') }))).toEqual(['NO_REFERENCE', 'NOOP_SAME']);
  });

  it('leaves for review a far-off date and any window that would not be a finished bidding window', () => {
    const own = { open: f('2026-08-18', 'CHITTORGARH'), close: f('2026-08-21', 'CHITTORGARH') };
    expect(v(input({ ...own, open: f('2026-06-01', 'CHITTORGARH') }))).toEqual(['REVIEW_IMPLAUSIBLE', 'NOOP_SAME']);
    // Only the open date is replaceable; the kept close date (an exchange's) would end before it.
    expect(v(input({ open: f('2026-08-10', 'CHITTORGARH'), close: f('2026-08-12', 'NSE') }))).toEqual(['REVIEW_IMPLAUSIBLE', 'KEEP_EXCHANGE']);
    expect(v(input({ ...own, today: '2026-08-20' }))).toEqual(['REVIEW_IMPLAUSIBLE', 'NOOP_SAME']);
    // The close day itself: bidding still runs, so the window is not history yet.
    expect(v(input({ ...own, today: '2026-08-21', listingDate: null }))).toEqual(['REVIEW_IMPLAUSIBLE', 'NOOP_SAME']);
    expect(v(input({ ...own, today: '2026-08-22', listingDate: '2026-08-22' }))).toEqual(['WRITE', 'NOOP_SAME']);
    expect(v(input({ open: f('2026-08-18', 'CHITTORGARH'), close: f(null, null), today: '2026-08-19', listingDate: null }))).toEqual(['REVIEW_IMPLAUSIBLE', 'KEEP_EMPTY']);
    expect(v(input({ ...own, listingDate: '2026-08-21' }))).toEqual(['REVIEW_IMPLAUSIBLE', 'NOOP_SAME']);
    expect(v(input({ reference: { openDate: '2026-08-19', closeDate: '2026-09-15' }, open: f('2026-08-18', 'CHITTORGARH'), close: f('2026-09-14', 'CHITTORGARH'), listingDate: null }))).toEqual(['REVIEW_IMPLAUSIBLE', 'REVIEW_IMPLAUSIBLE']);
  });

  it('reads list windows by page id, literally, and marks disagreeing rows ambiguous', () => {
    const row = (id: string, open: string, close: string) => ({ Company: `<a href="/ipo/x-ipo/${id}/">X IPO</a>`, '~Issue_Open_Date': open, '~IssueCloseDate': close });
    const m = collectWindowsByPageId([
      row('1', '2026-08-19T00:00:00.000Z', '2026-08-21T00:00:00.000Z'),
      row('2', '2026-08-19', '2026-08-21'), row('2', '2026-08-19', '2026-08-21'),
      row('3', '2026-08-19', '2026-08-21'), row('3', '2026-08-20', '2026-08-21'),
      { Company: 'no link', '~Issue_Open_Date': '2026-08-19' },
    ]);
    expect(m.get('1')).toEqual({ openDate: '2026-08-19', closeDate: '2026-08-21', listingDate: null });
    expect(m.get('2')).toEqual({ openDate: '2026-08-19', closeDate: '2026-08-21', listingDate: null });
    expect(m.get('3')).toBe('AMBIGUOUS');
    expect(m.size).toBe(3);
    expect(isoDay('19-08-2026')).toBeNull();
  });

  it('a document witness (raw manifest code DOC) keeps a date labelled CHITTORGARH', () => {
    const witnesses = [{ source: 'DOC', value: '2026-09-23', outcome: 'SUPPLIED', docType: 'RHP' }];
    const d = decideDatesCatchUp(input({
      reference: { openDate: '2026-09-25', closeDate: '2026-09-29' },
      open: f('2026-09-23', 'CHITTORGARH', { witnesses }), close: f('2026-09-29', 'CHITTORGARH'), listingDate: '2026-10-05',
    }));
    expect(d[0].verdict).toBe('KEEP_CREDIBLE_WITNESS');
  });
});

describe('OD-188 listing date catch-up (pure)', () => {
  const li = (over: Partial<ListingDateInput> & { listing?: Partial<DateFieldInput> } = {}): ListingDateInput => ({
    hasPageId: true,
    reference: { openDate: '2026-11-03', closeDate: '2026-11-05', listingDate: '2026-11-10' },
    closeDate: '2026-11-05',
    replaceRetiredWebsite: false,
    ...over,
    listing: { stored: '2026-11-08', source: 'CHITTORGARH', lineage: null, held: false, ...(over.listing ?? {}) },
  });
  const verdict = (i: ListingDateInput) => decideListingDateCatchUp(i).verdict;

  it("replaces Chittorgarh's own earlier date, again whenever the list moves (no freeze)", () => {
    expect(decideListingDateCatchUp(li())).toMatchObject({ field: 'listingDate', verdict: 'WRITE', reference: '2026-11-10' });
    expect(verdict(li({ listing: { lineage: { tool: DATES_CATCH_UP_TOOL } } }))).toBe('WRITE');
  });
  it('fills a blank, also on a row whose stored listing date equals its close date (the tentative-date defect)', () => {
    expect(verdict(li({ listing: { stored: null, source: null } }))).toBe('WRITE');
    expect(verdict(li({ listing: { stored: '2026-11-05' } }))).toBe('WRITE');
  });
  it('OD-190: a LISTED row keeps its date at any age; a blank is filled; a weekend or future list date is left for review', () => {
    expect(verdict(li({ status: 'LISTED' }))).toBe('KEEP_LISTED');
    expect(verdict(li({ status: 'LISTED', listing: { stored: '2026-11-08', source: 'NSE' } }))).toBe('KEEP_LISTED');
    expect(verdict(li({ status: 'LISTED', listing: { stored: null, source: null } }))).toBe('WRITE');
    expect(verdict(li({ status: 'LISTED', today: '2026-11-09', listing: { stored: null, source: null } }))).toBe('REVIEW_IMPLAUSIBLE');
    const sat = { openDate: '2026-11-03', closeDate: '2026-11-05', listingDate: '2026-11-07' };
    expect(verdict(li({ reference: sat }))).toBe('REVIEW_IMPLAUSIBLE');
  });
  it('keeps a blank an admin cleared, and a blank a credible source has spoken on', () => {
    expect(verdict(li({ listing: { stored: null, source: 'ADMIN' } }))).toBe('KEEP_ADMIN');
    const witnesses = [{ source: 'NSE', value: '2026-11-12', outcome: 'SUPPLIED' }];
    expect(verdict(li({ listing: { stored: null, source: 'CHITTORGARH', witnesses } }))).toBe('KEEP_CREDIBLE_WITNESS');
  });
  it('never replaces an exchange, document, admin, untracked or other-source date, nor one a credible source witnessed', () => {
    expect(verdict(li({ listing: { source: 'NSE' } }))).toBe('KEEP_EXCHANGE');
    expect(verdict(li({ listing: { source: 'BSE' } }))).toBe('KEEP_EXCHANGE');
    expect(verdict(li({ listing: { source: 'DRHP' } }))).toBe('KEEP_DOCUMENT');
    expect(verdict(li({ listing: { source: 'ADMIN' } }))).toBe('KEEP_ADMIN');
    expect(verdict(li({ listing: { source: null } }))).toBe('KEEP_UNTRACKED');
    expect(verdict(li({ listing: { witnesses: [{ source: 'BSE', value: '2026-11-08' }] } }))).toBe('KEEP_CREDIBLE_WITNESS');
    expect(verdict(li({ listing: { source: 'MONEYCONTROL' } }))).toBe('KEEP_RETIRED_WEBSITE');
    expect(verdict(li({ listing: { source: 'MONEYCONTROL' }, replaceRetiredWebsite: true }))).toBe('WRITE');
  });
  it('keeps a held field, the same date, and a row with no page id, a duplicate page id or an ambiguous list', () => {
    expect(verdict(li({ listing: { held: true } }))).toBe('KEEP_HELD');
    expect(verdict(li({ listing: { stored: '2026-11-10' } }))).toBe('NOOP_SAME');
    expect(verdict(li({ hasPageId: false }))).toBe('NO_PAGE_ID');
    expect(verdict(li({ duplicatePageId: true }))).toBe('DUPLICATE_PAGE_ID');
    expect(verdict(li({ reference: 'AMBIGUOUS' }))).toBe('REFERENCE_AMBIGUOUS');
    expect(verdict(li({ reference: { openDate: '2026-11-03', closeDate: '2026-11-05' } }))).toBe('NO_REFERENCE');
  });
  it('leaves an implausible list date for review: not after the close, too long after it, too far from the stored date, or no close date', () => {
    const ref = (listingDate: string) => ({ openDate: '2026-11-03', closeDate: '2026-11-05', listingDate });
    expect(verdict(li({ reference: ref('2026-11-05') }))).toBe('REVIEW_IMPLAUSIBLE');
    expect(verdict(li({ reference: ref('2026-12-20') }))).toBe('REVIEW_IMPLAUSIBLE');
    expect(verdict(li({ closeDate: null }))).toBe('REVIEW_IMPLAUSIBLE');
    expect(verdict(li({ reference: ref('2026-11-10'), closeDate: '2026-10-20', listing: { stored: '2026-10-05' } }))).toBe('REVIEW_IMPLAUSIBLE');
  });
  it('the list rows carry the listing date, and two rows of one page that differ only in it are ambiguous', () => {
    const row = (listing: string) => ({ Company: '<a href="/ipo/x-ipo/77/">X IPO</a>', '~Issue_Open_Date': '2026-11-03T00:00:00', '~IssueCloseDate': '2026-11-05T00:00:00', '~ListingDate': `${listing}T00:00:00` });
    expect(collectWindowsByPageId([row('2026-11-10')]).get('77')).toMatchObject({ listingDate: '2026-11-10' });
    expect(collectWindowsByPageId([row('2026-11-10'), row('2026-11-11')]).get('77')).toBe('AMBIGUOUS');
  });
});

describe('OD-189 daily dates follow the list (recorrect)', () => {
  const win = { openDate: '2026-11-03', closeDate: '2026-11-05', listingDate: '2026-11-10' };
  const base = (over: Partial<DatesInput> = {}): DatesInput => ({
    hasPageId: true, reference: win, today: '2026-12-13', replaceRetiredWebsite: false, listingDate: '2026-11-10',
    open: { stored: '2026-11-02', source: 'CHITTORGARH', lineage: { tool: DATES_CATCH_UP_TOOL }, held: false },
    close: { stored: '2026-11-05', source: 'CHITTORGARH', lineage: null, held: false },
    ...over,
  });
  it('the one-time tool freezes a date it already corrected; the daily job corrects it again', () => {
    expect(v(base())[0]).toBe('ALREADY_CAUGHT_UP');
    expect(v(base({ recorrect: true }))[0]).toBe('WRITE');
  });
  it('recorrect never lets a website replace an exchange date', () => {
    const open = { stored: '2026-11-02', source: 'NSE', lineage: { tool: DATES_CATCH_UP_TOOL }, held: false };
    expect(v(base({ recorrect: true, open }))[0]).toBe('KEEP_EXCHANGE');
  });
});

describe('OD-198 stale pre-extension exchange dates and unsourced dates', () => {
  const on = (over: Partial<DatesInput>) => input({ replaceStaleOrUnsourced: true, today: '2026-12-14', ...over });
  const bse = (stored: string, written: string | null, over: Partial<DateFieldInput> = {}) => f(stored, 'BSE', { sourceWrittenDay: written, ...over });
  const full = (i: DatesInput) => decideDatesCatchUp(i).map((d) => [d.verdict, d.reference, d.rule ?? null]);

  it('replaces dates BSE stated before the issue moved (real: Shree TNB Polymers, stated 24 Sep, 25-29 Sep against 28 Sep-5 Oct)', () => {
    expect(full(on({
      reference: { openDate: '2026-09-28', closeDate: '2026-10-05' },
      open: bse('2026-09-25', '2026-09-24'), close: bse('2026-09-29', '2026-09-24'), listingDate: '2026-10-08',
    }))).toEqual([['WRITE', '2026-09-28', 'OD-198'], ['WRITE', '2026-10-05', 'OD-198']]);
  });

  it('replaces a close stated on the stored close day itself (real: Antala Industries, 2 Nov against 5 Nov)', () => {
    expect(full(on({
      reference: { openDate: '2026-10-29', closeDate: '2026-11-05' },
      open: bse('2026-10-29', '2026-11-02'), close: bse('2026-11-02', '2026-11-02'), listingDate: '2026-11-11',
    }))).toEqual([['NOOP_SAME', '2026-10-29', null], ['WRITE', '2026-11-05', 'OD-198']]);
  });

  it('keeps an exchange date stated after the stored close, one the list moves earlier, one with no write day, and every one when the rule is off', () => {
    const ref = { openDate: '2026-09-28', closeDate: '2026-10-05' };
    const row = { reference: ref, listingDate: '2026-10-08' };
    expect(v(on({ ...row, open: bse('2026-09-25', '2026-09-30'), close: bse('2026-09-29', '2026-09-30') }))).toEqual(['KEEP_EXCHANGE', 'KEEP_EXCHANGE']);
    expect(v(on({ ...row, open: bse('2026-09-25', null), close: bse('2026-09-29', null) }))).toEqual(['KEEP_EXCHANGE', 'KEEP_EXCHANGE']);
    // list close earlier than the stored close: not an extension
    expect(v(on({ reference: { openDate: '2026-09-24', closeDate: '2026-09-28' }, listingDate: '2026-10-08', open: bse('2026-09-25', '2026-09-24'), close: bse('2026-09-29', '2026-09-24') }))).toEqual(['KEEP_EXCHANGE', 'KEEP_EXCHANGE']);
    // close moved later but the list open is earlier than the stored open: only the close is the extension case
    expect(v(on({ reference: { openDate: '2026-09-24', closeDate: '2026-10-05' }, listingDate: '2026-10-08', open: bse('2026-09-25', '2026-09-24'), close: bse('2026-09-29', '2026-09-24') }))).toEqual(['KEEP_EXCHANGE', 'WRITE']);
    expect(v(input({ ...row, today: '2026-12-14', open: bse('2026-09-25', '2026-09-24'), close: bse('2026-09-29', '2026-09-24') }))).toEqual(['KEEP_EXCHANGE', 'KEEP_EXCHANGE']);
    expect(v(on({ ...row, open: f('2026-09-25', 'NSE', { sourceWrittenDay: '2026-09-24' }), close: f('2026-09-29', 'NSE', { sourceWrittenDay: '2026-09-24' }) }))).toEqual(['WRITE', 'WRITE']);
  });

  it('replaces a date with no recorded writer (real: Shipwaves Online 9-11 Dec 2025 against 10-12 Dec)', () => {
    expect(full(on({
      reference: { openDate: '2025-12-10', closeDate: '2025-12-12' },
      open: f('2025-12-09', null), close: f('2025-12-11', null), listingDate: '2025-12-17',
    }))).toEqual([['WRITE', '2025-12-10', 'OD-198'], ['WRITE', '2025-12-12', 'OD-198']]);
  });

  it('keeps the row for review when a credible source states another date, and writes when it states the list date', () => {
    const ref = { openDate: '2026-09-28', closeDate: '2026-10-05' };
    const row = { reference: ref, listingDate: '2026-10-08', open: f('2026-09-28', 'CHITTORGARH') };
    const w = (source: string, value: string) => ({ witnesses: [{ source, value }] });
    expect(v(on({ ...row, close: f('2026-09-29', null, w('NSE', '2026-09-29')) }))).toEqual(['NOOP_SAME', 'KEEP_CREDIBLE_WITNESS']);
    expect(v(on({ ...row, close: f('2026-09-29', null, w('NSE', '2026-10-05T00:00:00.000Z')) }))).toEqual(['NOOP_SAME', 'WRITE']);
    // the stale exchange repeating its own stored date is the value being replaced
    expect(v(on({ ...row, close: bse('2026-09-29', '2026-09-24', w('BSE', '2026-09-29')) }))).toEqual(['NOOP_SAME', 'WRITE']);
    expect(v(on({ ...row, close: bse('2026-09-29', '2026-09-24', w('DOC', '2026-09-29')) }))).toEqual(['NOOP_SAME', 'KEEP_CREDIBLE_WITNESS']);
    expect(v(on({ ...row, close: bse('2026-09-29', '2026-09-24', w('BSE', '2026-10-01')) }))).toEqual(['NOOP_SAME', 'KEEP_CREDIBLE_WITNESS']);
  });

  it('still keeps admin, document, held and frozen values, and every window check still applies', () => {
    const ref = { openDate: '2026-09-28', closeDate: '2026-10-05' };
    const row = { reference: ref, listingDate: '2026-10-08', open: f('2026-09-28', 'CHITTORGARH') };
    expect(v(on({ ...row, close: f('2026-09-29', 'ADMIN') }))[1]).toBe('KEEP_ADMIN');
    expect(v(on({ ...row, close: f('2026-09-29', 'DRHP') }))[1]).toBe('KEEP_DOCUMENT');
    expect(v(on({ ...row, close: f('2026-09-29', null, { held: true }) }))[1]).toBe('KEEP_HELD');
    expect(v(on({ ...row, close: f('2026-08-20', null) }))[1]).toBe('REVIEW_IMPLAUSIBLE');
    // the close the list states is not before the stored listing date
    expect(v(on({ ...row, listingDate: '2026-10-05', close: f('2026-09-29', null) }))[1]).toBe('REVIEW_IMPLAUSIBLE');
  });

  it('keeps an exchange date of an issue that closed once exchanges could refresh their own date (OD-73 live day), whatever the list says', () => {
    const late = on({
      today: '2027-01-20', reference: { openDate: '2026-12-14', closeDate: '2026-12-18' }, listingDate: '2026-12-23',
      open: bse('2026-12-11', '2026-12-10'), close: bse('2026-12-15', '2026-12-10'),
    });
    expect(v(late)).toEqual(['KEEP_EXCHANGE', 'KEEP_EXCHANGE']);
    // the last close day before the live day still qualifies
    expect(v(on({
      today: '2027-01-20', reference: { openDate: '2026-12-10', closeDate: '2026-12-15' }, listingDate: '2026-12-18',
      open: bse('2026-12-10', '2026-12-09'), close: bse('2026-12-12', '2026-12-09'),
    }))).toEqual(['NOOP_SAME', 'WRITE']);
  });

  it("keeps an exchange open date when the close being corrected is Chittorgarh's own (not an extension)", () => {
    expect(v(on({
      reference: { openDate: '2026-09-28', closeDate: '2026-10-05' }, listingDate: '2026-10-08',
      open: bse('2026-09-25', '2026-09-24'), close: f('2026-09-29', 'CHITTORGARH'),
    }))).toEqual(['KEEP_EXCHANGE', 'WRITE']);
  });

  it('keeps an unsourced date an admin edited, protected or not', () => {
    expect(v(on({
      reference: { openDate: '2025-12-10', closeDate: '2025-12-12' }, listingDate: '2025-12-17',
      open: f('2025-12-09', null, { manuallyEdited: true }), close: f('2025-12-11', null),
    }))).toEqual(['KEEP_ADMIN', 'WRITE']);
  });

  it('keeps an exchange date an admin edited, and an exchange open when the close is held or admin-edited', () => {
    const ref = { openDate: '2026-09-28', closeDate: '2026-10-05' };
    const row = { reference: ref, listingDate: '2026-10-08' };
    expect(v(on({ ...row, open: bse('2026-09-25', '2026-09-24', { manuallyEdited: true }), close: bse('2026-09-29', '2026-09-24') }))).toEqual(['KEEP_ADMIN', 'WRITE']);
    expect(v(on({ ...row, open: bse('2026-09-25', '2026-09-24'), close: bse('2026-09-29', '2026-09-24', { held: true }) }))).toEqual(['KEEP_EXCHANGE', 'KEEP_HELD']);
    expect(v(on({ ...row, open: bse('2026-09-25', '2026-09-24'), close: f('2026-09-29', null, { manuallyEdited: true }) }))).toEqual(['KEEP_EXCHANGE', 'KEEP_ADMIN']);
  });

  it('keeps an exchange open when the list close equals the stored close, and at the live-day boundary itself', () => {
    expect(v(on({
      reference: { openDate: '2026-09-28', closeDate: '2026-09-29' }, listingDate: '2026-10-02',
      open: bse('2026-09-25', '2026-09-24'), close: bse('2026-09-29', '2026-09-24'),
    }))).toEqual(['KEEP_EXCHANGE', 'NOOP_SAME']);
    expect(v(on({
      today: '2027-01-20', reference: { openDate: '2026-12-09', closeDate: '2026-12-16' }, listingDate: '2026-12-21',
      open: bse('2026-12-09', '2026-12-08'), close: bse('2026-12-13', '2026-12-08'),
    }))).toEqual(['NOOP_SAME', 'KEEP_EXCHANGE']);
  });
});

describe('OD-203 blank open and close date fill (real: sudeep-pharma, created blank 2026-12-14)', () => {
  const blank = (over: Partial<DatesInput> = {}) => input({
    reference: { openDate: '2025-11-21', closeDate: '2025-11-25' }, open: f(null, null), close: f(null, null), listingDate: null, fillBlankFromList: true, ...over,
  });

  it('fills both blanks from the list when the flag is on; the rule is stamped OD-203', () => {
    const d = decideDatesCatchUp(blank());
    expect(d.map((x) => [x.verdict, x.reference, x.rule])).toEqual([['WRITE', '2025-11-21', 'OD-203'], ['WRITE', '2025-11-25', 'OD-203']]);
  });
  it('keeps OD-183 behaviour (nothing stored, nothing written) when the flag is off', () => {
    expect(v(blank({ fillBlankFromList: false }))).toEqual(['KEEP_EMPTY', 'KEEP_EMPTY']);
    expect(v(blank({ fillBlankFromList: undefined }))).toEqual(['KEEP_EMPTY', 'KEEP_EMPTY']);
  });
  it('never fills an admin-cleared blank, a held or manually edited blank, or one a credible source has spoken on', () => {
    expect(v(blank({ open: f(null, 'ADMIN'), close: f(null, null) }))).toEqual(['KEEP_ADMIN', 'WRITE']);
    expect(v(blank({ open: f(null, null, { held: true }) }))[0]).toBe('KEEP_HELD');
    expect(v(blank({ open: f(null, null, { manuallyEdited: true }) }))[0]).toBe('KEEP_HELD');
    expect(v(blank({ close: f(null, 'CHITTORGARH', { witnesses: [{ source: 'NSE', value: '2025-11-26' }] }) }))[1]).toBe('KEEP_CREDIBLE_WITNESS');
  });
  it('fills a blank that carries another website provenance row (nothing stored, nothing to protect)', () => {
    expect(v(blank({ open: f(null, 'MONEYCONTROL') }))[0]).toBe('WRITE');
  });
  it('writes nothing when the list has no date, or the list close is today or later, or the window is impossible', () => {
    expect(v(blank({ reference: { openDate: null, closeDate: '2025-11-25' } }))).toEqual(['NO_REFERENCE', 'WRITE']);
    expect(v(blank({ today: '2025-11-25' }))).toEqual(['REVIEW_IMPLAUSIBLE', 'REVIEW_IMPLAUSIBLE']);
    expect(v(blank({ reference: { openDate: '2025-11-26', closeDate: '2025-11-25' } }))).toEqual(['REVIEW_IMPLAUSIBLE', 'REVIEW_IMPLAUSIBLE']);
    expect(v(blank({ reference: { openDate: '2025-10-01', closeDate: '2025-11-25' } }))).toEqual(['REVIEW_IMPLAUSIBLE', 'REVIEW_IMPLAUSIBLE']);
  });
  it('a stored date is still decided by the OD-183 rules, not by the fill', () => {
    expect(v(blank({ open: f('2025-11-21', 'CHITTORGARH'), close: f('2025-11-25', 'CHITTORGARH') }))).toEqual(['NOOP_SAME', 'NOOP_SAME']);
    expect(v(blank({ open: f('2025-11-20', 'NSE'), close: f('2025-11-25', 'CHITTORGARH') }))).toEqual(['KEEP_EXCHANGE', 'NOOP_SAME']);
  });
  it('does not stop the listing date: with the close filled in the same run, the listing date is decided against it', () => {
    const [, close] = decideDatesCatchUp(blank());
    const d = decideListingDateCatchUp({ hasPageId: true, reference: { openDate: '2025-11-21', closeDate: '2025-11-25', listingDate: '2025-11-28' }, listing: f(null, null), closeDate: close.reference, replaceRetiredWebsite: true, status: 'CLOSED', today: '2026-12-14' });
    expect(d.verdict).toBe('WRITE');
  });
});
