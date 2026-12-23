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

function walk(rows: StoredRow[], records = RECORDS, listPages?: () => Promise<never>) {
  listMock.mockResolvedValue({ ipos: [LIST_ROW], errors: [] });
  const mine = rows.find((r) => r.id === IPO_ID)!;
  const db = {
    execute: async (q: never) => {
      const text = new PgDialect().sqlToQuery(q).sql;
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
      checkNamedPage: gate.makeNamedPageCheck?.(db, pages, loadRows, () => '2026-10-03'),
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
