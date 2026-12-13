import { describe, it, expect } from 'vitest';
import {
  DATES_CATCH_UP_TOOL, collectWindowsByPageId, decideDatesCatchUp, isoDay, type DateFieldInput, type DatesInput,
} from '../../../scripts/lib/timetable-dates-report82-catch-up';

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
    expect(m.get('1')).toEqual({ openDate: '2026-08-19', closeDate: '2026-08-21' });
    expect(m.get('2')).toEqual({ openDate: '2026-08-19', closeDate: '2026-08-21' });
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
