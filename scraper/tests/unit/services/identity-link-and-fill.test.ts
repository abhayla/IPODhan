import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { judgeStoredLink, identityRulesFrom } from '@ipodhan/shared/write-path';
import { applyJudgement, readDetailPage } from '../../../src/services/page-link-judge';
import { planKeyFill, scripFor, type KeyRowLite } from '../../../src/services/identity-daily';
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
  it('a passing score clears a name mismatch but never a shared page', () => {
    expect(applyJudgement(d('LINK_NAME_MISMATCH'), { safe: true, verdict: 'PASS', score: 14 }).verdict).toBe('LINK_OK');
    expect(applyJudgement(d('LINK_PAGE_SHARED'), { safe: true, verdict: 'PASS', score: 14 }).verdict).toBe('LINK_PAGE_SHARED');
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
  it('fills blanks only and refuses a scrip whose ISIN the list contradicts', () => {
    expect(planKeyFill(row, scrip, null)).toEqual({ bseScripCode: '544001', isin: 'INE000A01001' });
    expect(planKeyFill({ ...row, bseScripCode: '500000' }, scrip, null)).toEqual({ isin: 'INE000A01001' });
    expect(planKeyFill(row, scrip, 'INE999Z01009')).toEqual({});
    expect(planKeyFill({ ...row, isin: 'INE999Z01009' }, scrip, null)).toEqual({});
  });
});
