import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { judgeStoredLink, identityRulesFrom } from '@ipodhan/shared/write-path';
import { applyJudgement, ownListIsin, readDetailPage } from '../../../src/services/page-link-judge';
import { ownerNotice } from '../../../src/services/identity-cycle-types';
import { planKeyFill, scripFor, type KeyRowLite } from '../../../src/services/identity-daily';
import type { StoredRow } from '../../../src/services/chittorgarh-page-link-plan';
import type { LinkedPageDecision } from '../../../src/services/linked-page-check';
import type { BseScripMaster, BseScripRow } from '../../../src/scrapers/bse-scrip-master';

const rules = identityRulesFrom([]);
const fixture = (f: string) => fs.readFileSync(path.join(__dirname, '../../fixtures/chittorgarh', f), 'utf8');

describe('readDetailPage on a real page (OD-252)', () => {
  const page = readDetailPage(fixture('chittorgarh-vishal-nirmiti-detail-2026-10-03.html'));
  it('reads the name and dates the page prints', () => {
    expect(page).toMatchObject({ name: 'Vishal Nirmiti', openDate: '2026-09-30', closeDate: '2026-10-05' });
  });
  it('passes for its own row and fails for another company', () => {
    const own = { name: 'Vishal Nirmiti Limited', openDate: '2026-09-30', closeDate: '2026-10-05' };
    expect(judgeStoredLink(own, page, null, true, rules).verdict).toBe('PASS');
    expect(judgeStoredLink({ ...own, name: 'Dove Soft Limited' }, page, null, true, rules).verdict).toBe('FAIL');
  });
  it('a page that is not an IPO page is unreadable', () => {
    expect(readDetailPage('<html><h1>Error</h1></html>')).toBeNull();
  });
});

describe('applyJudgement', () => {
  const d = (verdict: LinkedPageDecision['verdict']) => ({ row: { slug: 'x' }, verdict, reason: 'r' }) as unknown as LinkedPageDecision;
  it('an unsafe score overrides a list-check OK', () => {
    expect(applyJudgement(d('LINK_OK'), { safe: false, verdict: 'NEVER_JUDGED', score: null }).verdict).toBe('LINK_NEVER_JUDGED');
    expect(applyJudgement(d('LINK_OK'), { safe: false, verdict: 'FAIL', score: 1 }).verdict).toBe('LINK_SCORE_FAIL');
  });
  it('a passing score never clears a relaunch namesake window (the old offering page passes on name and ISIN)', () => {
    expect(applyJudgement(d('LINK_NAMESAKE_WINDOW'), { safe: true, verdict: 'PASS', score: 19 }).verdict).toBe('LINK_NAMESAKE_WINDOW');
  });
  it('a hold notice counts as sent only when the notifier took it', async () => {
    const log: unknown[] = [];
    const notice = ownerNotice(async () => ({ sent: false, reason: 'Notifier returned HTTP 500' }), (o) => log.push(o));
    expect(await notice('t', 'b', 'k')).toBe(false);
    expect(log).toEqual([{ reason: 'Notifier returned HTTP 500', dedupeKey: 'k' }]);
    expect(await ownerNotice(async () => ({ sent: true }), () => undefined)('t', 'b', 'k')).toBe(true);
  });
  it('a passing score clears a name mismatch but never a shared page', () => {
    expect(applyJudgement(d('LINK_NAME_MISMATCH'), { safe: true, verdict: 'PASS', score: 14 }, true).verdict).toBe('LINK_OK');
    expect(applyJudgement(d('LINK_PAGE_SHARED'), { safe: true, verdict: 'PASS', score: 14 }, true).verdict).toBe('LINK_PAGE_SHARED');
  });
  it('a name doubt is not cleared by a page that shares no date (a relaunch with a misspelt old name)', () => {
    expect(applyJudgement(d('LINK_NAME_MISMATCH'), { safe: true, verdict: 'PASS', score: 10 }, false).verdict).toBe('LINK_NAME_MISMATCH');
    expect(applyJudgement(d('NAME_UNCHECKABLE'), { safe: true, verdict: 'PASS', score: 10 }, false).verdict).toBe('NAME_UNCHECKABLE');
  });
});

describe('a list page ISIN counts only from a page that is this IPO\'s own (OD-252)', () => {
  const row = { id: '1', slug: 'h', companyName: 'Zzrv Himalaya Infrastructure Solutions Limited', status: 'LISTED', openDate: '2026-03-02', closeDate: '2026-03-05' } as StoredRow;
  const page = { pageId: '9', url: 'u', name: 'Zzrv Himalaya Infrastructure Solutions', openDate: '2026-03-02', closeDate: '2026-03-05', isin: 'INE000A01001' };
  it('takes it from a page that scores as this row and shares a date', () => {
    expect(ownListIsin(row, page, 'LINK_OK', rules)).toBe('INE000A01001');
    expect(ownListIsin(row, page, 'NO_SECOND_SOURCE', rules)).toBe('INE000A01001');
  });
  it('never from a failed, shared or relaunch link', () => {
    const other = { ...page, name: 'Zzrv Himalaya Solar Infrastructure Technologies Ltd.', openDate: '2025-05-26', closeDate: '2025-05-29' };
    expect(ownListIsin(row, other, 'LINK_NAME_MISMATCH', rules)).toBeNull();
    expect(ownListIsin(row, page, 'LINK_PAGE_SHARED', rules)).toBeNull();
    expect(ownListIsin(row, page, 'LINK_NAMESAKE_WINDOW', rules)).toBeNull();
    expect(ownListIsin(row, { ...page, openDate: '2025-03-02', closeDate: '2025-03-05' }, 'LINK_OK', rules)).toBeNull();
  });
});

describe('BSE key fill (P2.5)', () => {
  const scrip: BseScripRow = { scripCode: '544001', name: 'Kanohar Electricals Ltd', isin: 'INE000A01001', group: 'B', status: 'Active' };
  const master = { rows: [scrip], byIsin: new Map([[scrip.isin, scrip]]), byName: new Map(), ambiguousNames: new Map() } as BseScripMaster;
  const row = { id: '1', slug: 'kanohar', name: 'Kanohar Electricals Limited', status: 'LISTED', isin: null, bseScripCode: null, cin: null, bseIpoNo: null, verifierUrl: null } as KeyRowLite;
  it('finds the scrip by ISIN, else by one near-exact name only', () => {
    expect(scripFor(row, master)).toBe(scrip);
    expect(scripFor({ name: row.name, isin: 'INE999Z01009' }, master)).toBeNull();
    expect(scripFor({ name: row.name, isin: null }, { ...master, rows: [scrip, { ...scrip, scripCode: '544002' }] })).toBeNull();
    expect(scripFor({ name: 'Kanohar Transformers Limited', isin: null }, master)).toBeNull();
  });
  it('a name alone never binds a key (OD-69): a second reading of the ISIN is required', () => {
    expect(planKeyFill(row, scrip, null)).toEqual({});
    const near = { ...scrip, name: 'Himalaya Solar Infrastructure Technologies Ltd' };
    expect(planKeyFill({ ...row, name: 'Himalayan Solar Infrastructure Technologies Limited' }, near, null)).toEqual({});
  });
  it('refuses an ISIN match whose name is another company', () => {
    expect(planKeyFill({ ...row, name: 'Dove Soft Limited', isin: scrip.isin }, scrip, null)).toEqual({});
  });
  it('fills blanks only and refuses a scrip whose ISIN the list contradicts', () => {
    expect(planKeyFill(row, scrip, scrip.isin)).toEqual({ bseScripCode: '544001', isin: 'INE000A01001' });
    expect(planKeyFill({ ...row, isin: scrip.isin }, scrip, null)).toEqual({ bseScripCode: '544001' });
    expect(planKeyFill({ ...row, bseScripCode: '500000' }, scrip, scrip.isin)).toEqual({ isin: 'INE000A01001' });
    expect(planKeyFill(row, scrip, 'INE999Z01009')).toEqual({});
    expect(planKeyFill({ ...row, isin: 'INE999Z01009' }, scrip, null)).toEqual({});
  });
});
