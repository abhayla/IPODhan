// Row E-id-relaunch-dates: the bulk list fills write from the unsafe-link set, so a page whose window contradicts
// the row must be in it, by the same rule the field walk uses. Rows and pages are made up.
import { describe, it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { judgeLinkedChecks } from '../../../src/services/page-link-judge.js';
import { planLinkedPageChecks } from '../../../src/services/linked-page-check.js';
import { unsafeLinkSlugs } from '../../../src/services/unsafe-link-slugs.js';
import { foldListIdentity } from '../../../src/services/list-name-fold.js';
import type { ReportPage, StoredRow } from '../../../src/services/chittorgarh-page-link-plan.js';

const page: ReportPage = { pageId: '9001', url: 'https://www.chittorgarh.com/ipo/acme-ipo/9001/', name: 'Acme Widgets Ltd.', openDate: '2026-03-02', closeDate: '2026-03-04', isin: 'INE002A01018' };
const row = (openDate: string, closeDate: string): StoredRow => ({
  id: '00000000-0000-4000-8000-000000000009', slug: 'acme', companyName: 'Acme Widgets Limited', status: 'UPCOMING',
  openDate, closeDate, verifierUrl: page.url, isin: page.isin, held: false, inScope: true,
});
const db = {
  execute: async (q: never) => ({ rows: new PgDialect().sqlToQuery(q).sql.startsWith('SELECT i.id::text AS id FROM ipos i') ? [{ id: row('', '').id }] : [] }),
} as never;
const unsafe = async (stored: StoredRow) =>
  unsafeLinkSlugs(await judgeLinkedChecks({ db, checks: planLinkedPageChecks([stored], [page], foldListIdentity), pages: [page], apply: false }));

describe('unsafe-link set: the list page dates against the row', () => {
  it('keeps the page of the row\'s own window', async () => {
    expect(await unsafe(row('2026-03-02', '2026-03-04'))).toEqual(new Set());
  });

  it('skips a row whose window starts after the page closed, although name and ISIN agree', async () => {
    expect(await unsafe(row('2026-03-05', '2026-03-05'))).toEqual(new Set(['acme']));
  });
});
