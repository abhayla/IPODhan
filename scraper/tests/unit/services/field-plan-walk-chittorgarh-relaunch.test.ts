// E-id-relaunch-walk (review 20261223-R-PR2032-4 W9): the walk finds a Chittorgarh page by company NAME, so a
// relaunch row with no stored link and no dates could take the earlier offering's values. The whole fetcher runs here
// with the real gate; only the two list reads (network) and the database are stood in.
// Page and list record: captured 2026-10-02/03 (fixtures' meta files). The DB rows are made up.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { PgDialect } from 'drizzle-orm/pg-core';

const listMock = vi.fn();
vi.mock('../../../src/scrapers/chittorgarh-scraper.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  scrapeChittorgarhIPOs: (...a: unknown[]) => listMock(...a),
}));

import { buildChittorgarhFetcher, ChittorgarhFieldFetcherState } from '../../../src/services/field-plan-walk-chittorgarh-fetcher.js';
import * as gate from '../../../src/services/page-link-gate.js';
import { judgedRowKey } from '../../../src/services/page-link-judge.js';
import { reportPagesOf } from '../../../src/services/chittorgarh-page-link.js';
import type { StoredRow } from '../../../src/services/chittorgarh-page-link-plan.js';

const fixture = (n: string) => readFileSync(new URL(`../../fixtures/chittorgarh/${n}`, import.meta.url), 'utf8');
const HTML = fixture('chittorgarh-dove-soft-detail-2026-10-03.html');
const RECORDS = JSON.parse(fixture('chittorgarh-report82-2026-10-02.json')).reportTableData as Record<string, unknown>[];
const URL_P = 'https://www.chittorgarh.com/ipo/dove-soft-ipo/2424/';
const IPO_ID = '00000000-0000-4000-8000-0000000660a3';
const LIST_ROW = { companyName: 'Dove Soft Ltd.', verifierUrl: URL_P, issueSize: 732600000, openDate: '2026-09-30' };

const row = (over: Partial<StoredRow> = {}): StoredRow => ({
  id: IPO_ID, slug: 'dove-soft', companyName: 'Dove Soft Limited', status: 'UPCOMING',
  openDate: null, closeDate: null, verifierUrl: null, isin: null, held: false, inScope: true, ...over,
});
/** The earlier offering: another stored row that holds the page. */
const OLD = row({ id: '00000000-0000-4000-8000-000000000001', slug: 'dove-soft-old', status: 'WITHDRAWN', verifierUrl: URL_P });

function walk(rows: StoredRow[], records = RECORDS, listPages?: () => Promise<never>, verdicts: unknown[] = [], reads: string[] = [], readDetail: () => Promise<string> = async () => HTML) {
  listMock.mockResolvedValue({ ipos: [LIST_ROW], errors: [] });
  const mine = rows.find((r) => r.id === IPO_ID)!;
  const db = {
    execute: async (q: never) => {
      const text = new PgDialect().sqlToQuery(q).sql;
      if (text.includes('FROM identity_link_verdicts')) return { rows: verdicts };
      return { rows: text.includes('FROM ipos i WHERE i.id =') ? [{ ...mine, second: true }] : [] };
    },
  } as never;
  const pages = listPages ?? (async () => reportPagesOf(records));
  const loadRows = async () => rows;
  const fetcher = buildChittorgarhFetcher(
    {
      ipoRepository: { findById: vi.fn().mockResolvedValue({ companyName: mine.companyName }) } as never,
      isChittorgarhCapable: () => true,
      fetchDetailHtml: async () => HTML,
      judgePage: gate.makePageJudge(db, pages, loadRows),
      checkNamedPage: gate.makeNamedPageCheck?.(db, pages, loadRows, () => '2026-10-03', async (u) => { reads.push(u); return readDetail(); }),
    } as never,
    new ChittorgarhFieldFetcherState()
  );
  return (field: string, table = 'ipos') => fetcher(IPO_ID, table, '', field);
}

/** One list field, one detail extractor, one fail-closed detail read, and the sector. */
const FIELDS: [string, string][] = [['issue_size', 'ipos'], ['open_date', 'ipos'], ['lot_size', 'ipos'], ['company_city', 'ipo_details'], ['sector', 'ipos']];
const answers = async (get: ReturnType<typeof walk>) => Promise.all(FIELDS.map(async ([f, t]) => (await get(f, t)).outcome));

describe('field walk: a name-matched page for a relaunch row', () => {
  it('takes nothing when the earlier offering holds the page', async () => {
    expect(await answers(walk([row(), OLD]))).toEqual(FIELDS.map(() => 'NOT_AVAILABLE_YET'));
  });

  it('takes nothing when nothing proves the page, even if no other row holds it', async () => {
    expect(await answers(walk([row()]))).toEqual(FIELDS.map(() => 'NOT_AVAILABLE_YET'));
  });

  it('takes nothing when the stored dates are not the page dates', async () => {
    expect(await answers(walk([row({ openDate: '2027-02-01', closeDate: '2027-02-03' })]))).toEqual(FIELDS.map(() => 'NOT_AVAILABLE_YET'));
  });

  it('takes the page proven by a shared date, list and detail fields', async () => {
    const get = walk([row({ openDate: '2026-09-30', closeDate: '2026-10-05' })]);
    expect((await get('issue_size')).outcome).toBe('SUPPLIED');
    expect((await get('lot_size')).outcome).toBe('SUPPLIED');
  });

  // The page's own values still need the OD-252 score, which a name alone does not reach.
  it('takes the list values of the stored link with no dates', async () => {
    expect((await walk([row({ verifierUrl: URL_P })])('issue_size')).outcome).toBe('SUPPLIED');
  });

  const isin = 'INE002A01018'; // a real, check-digit-valid ISIN; the captured page prints none
  const withIsin = (close: string) => RECORDS.map((r) => ({ ...r, '~isin': String(r.Company).includes('/2424/') ? isin : '', '~IssueCloseDate': close }));

  it('takes the page proven by the ISIN while its window is not over', async () => {
    expect((await walk([row({ isin })], withIsin('2026-10-05'))('issue_size')).outcome).toBe('SUPPLIED');
  });

  it('does not let an ISIN prove a closed window for an UPCOMING row (the company ISIN survives a relaunch)', async () => {
    expect((await walk([row({ isin })], withIsin('2025-10-05'))('issue_size')).outcome).toBe('NOT_AVAILABLE_YET');
  });

  // Review 20261223-R-PR2054-1 B1: the ISIN is the company's, so it never outranks dates that disagree.
  it.each(['OPEN', 'CLOSED', 'LISTED', 'UPCOMING'])('does not let an ISIN override dates that disagree (%s row)', async (status) => {
    const stored = row({ isin, status, openDate: '2027-02-01', closeDate: '2027-02-03' });
    expect((await walk([stored], withIsin('2026-10-05'))('issue_size')).outcome).toBe('NOT_AVAILABLE_YET');
  });

  it('does not let an ISIN prove a page with no close date for an UPCOMING row', async () => {
    expect((await walk([row({ isin })], withIsin(''))('issue_size')).outcome).toBe('NOT_AVAILABLE_YET');
  });

  it('a list that cannot be read is a re-askable failure, not a fill', async () => {
    const get = walk([row({ verifierUrl: URL_P })], RECORDS, async () => { throw new Error('report 82 down'); });
    expect(await get('issue_size')).toMatchObject({ outcome: 'CHECK_FAILED', transient: true });
  });
});

// Row E-id-relaunch-dates: a page whose window cannot be this row's window is refused, however it was reached.
describe('a page whose dates contradict the row is refused', () => {
  const none = FIELDS.map(() => 'NOT_AVAILABLE_YET');
  const isin = 'INE002A01018';
  const PAGE_DATES = { openDate: '2026-09-30', closeDate: '2026-10-05' }; // the captured page's own window
  const withIsinClose = (close: string, open?: string) =>
    RECORDS.map((r) => {
      const mine = String(r.Company).includes('/2424/');
      return { ...r, '~isin': mine ? isin : '', '~IssueCloseDate': mine ? close : r['~IssueCloseDate'], ...(mine && open !== undefined ? { '~Issue_Open_Date': open } : {}) };
    });

  it('refuses the stored link when the whole window is later than the page', async () => {
    expect(await answers(walk([row({ verifierUrl: URL_P, openDate: '2027-02-01', closeDate: '2027-02-03' })]))).toEqual(none);
  });

  it('refuses the stored link when its page verdict is FAIL', async () => {
    const stored = row({ verifierUrl: URL_P, ...PAGE_DATES });
    const verdicts = [{ ipoId: IPO_ID, pageId: '2424', pageVerdict: 'FAIL', judgedRow: judgedRowKey(stored), attemptedAt: '2026-10-02' }];
    const reads: string[] = [];
    expect(await answers(walk([stored], RECORDS, undefined, verdicts, reads))).toEqual(none);
    expect(reads).toEqual([]); // the facts it was judged on still stand: the page is not read for the check
  });

  // E-id-fail-verdict-sticks: a FAIL was given to the row as it then was.
  const failedOn = (before: StoredRow | null) => [{ ipoId: IPO_ID, pageId: '2424', pageVerdict: 'FAIL', judgedRow: before && judgedRowKey(before), attemptedAt: '2026-10-02' }];
  const proven = row({ openDate: '2026-09-30', closeDate: '2026-10-05' });

  it.each([
    ['its dates changed (no stored link)', row({ openDate: '2027-02-01', closeDate: '2027-02-03' })],
    ['its link was dropped', row({ ...PAGE_DATES, verifierUrl: URL_P })],
    ['the verdict does not say what was judged', null],
  ])('judges the page again when %s', async (_n, before) => {
    const reads: string[] = [];
    expect((await walk([proven], RECORDS, undefined, failedOn(before), reads)('issue_size')).outcome).toBe('SUPPLIED');
    expect(reads).toEqual([URL_P]);
  });

  it('keeps refusing when the page read again still fails', async () => {
    const other = HTML.replace(/(<h1[^>]*class="title-header"[^>]*>)[\s\S]*?(<\/h1>)/i, '$1Meta Tech IPO$2');
    expect((await walk([proven], RECORDS, undefined, failedOn(null), [], async () => other)('issue_size')).outcome).toBe('NOT_AVAILABLE_YET');
  });

  it('keeps refusing when the page cannot be read again', async () => {
    const down = async (): Promise<string> => { throw new Error('page down'); };
    expect((await walk([proven], RECORDS, undefined, failedOn(null), [], down)('issue_size')).outcome).toBe('NOT_AVAILABLE_YET');
  });

  it('keeps the stored link when the FAIL verdict belongs to another page', async () => {
    const verdicts = [{ ipoId: IPO_ID, pageId: '999', pageVerdict: 'FAIL', attemptedAt: '2026-10-02' }];
    expect((await walk([row({ verifierUrl: URL_P, ...PAGE_DATES })], RECORDS, undefined, verdicts)('issue_size')).outcome).toBe('SUPPLIED');
  });

  it('keeps the stored link when only the close date moved (an extended issue)', async () => {
    expect((await walk([row({ verifierUrl: URL_P, openDate: '2026-09-30', closeDate: '2026-10-08' })])('issue_size')).outcome).toBe('SUPPLIED');
  });

  it('refuses an equal ISIN when the page closed before the row opened (row has no close date)', async () => {
    const stored = row({ isin, status: 'OPEN', openDate: '2026-10-12' });
    expect((await walk([stored], withIsinClose('2026-10-05', ''))('issue_size')).outcome).toBe('NOT_AVAILABLE_YET');
  });

  it('refuses an equal ISIN when the page opens after the row closed (row has no open date)', async () => {
    const stored = row({ isin, status: 'CLOSED', closeDate: '2026-09-01' });
    expect((await walk([stored], withIsinClose(''))('issue_size')).outcome).toBe('NOT_AVAILABLE_YET');
  });
});

// A relaunch carries the company's name and ISIN, so the page score alone passes it (OD-252).
describe('the page judge refuses a page whose own dates contradict the row', () => {
  const isin = 'INE002A01018';
  const withIsin = HTML.replace('<body', `<a>ISIN</a> ${isin}<body`);
  const judge = (stored: StoredRow) => {
    const db = { execute: async (q: never) => ({ rows: new PgDialect().sqlToQuery(q).sql.includes('FROM ipos i WHERE i.id =') ? [{ ...stored, second: true }] : [] }) } as never;
    return gate.makePageJudge(db, async () => [], async () => [stored])(IPO_ID, URL_P, withIsin);
  };
  const base = { verifierUrl: URL_P, isin, issueSize: 732600000 };

  it('accepts the captured page for its own window', async () => {
    expect(await judge(row({ ...base, openDate: '2026-09-30', closeDate: '2026-10-05' }))).toBe(true);
  });

  it('refuses it for a row whose window is a later one, although name and ISIN agree', async () => {
    expect(await judge(row({ ...base, openDate: '2026-10-07', closeDate: '2026-10-09' }))).toBe(false);
  });
});
