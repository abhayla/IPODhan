// implements: 2A.5 — a refused holding stays named in the 09:00 digest until it is compared (PR 2645, tester cases C4, C4b, C5).
import { describe, it, expect } from 'vitest';
import { runAdminDigest } from '../../../src/services/admin-alerts.js';
import { refusedHoldingDigestLines, type HoldingCandidate } from '../../../src/services/promoter-holding-check.js';

const NOW = new Date('2027-01-02T03:35:00Z'); // 2 Jan, 09:05 IST
const refusal = { holdingRefusal: { value: '50', url: 'u', at: 's', times: 1, alarmed: true } };
const row = (slug: string, over: Partial<HoldingCandidate> = {}, lineage: unknown = refusal, source = 'DRHP'): HoldingCandidate => ({
  ipoId: slug, slug, companyName: slug, verifierUrl: null, openDate: '2026-12-20', closeDate: '2026-12-30', status: 'CLOSED',
  columns: { promoterHoldingPreIssue: { value: '50', source, lineage }, promoterHoldingPostIssue: { value: null, source: null, lineage: null } },
  ...over,
});
const lines = (rows: HoldingCandidate[]) => refusedHoldingDigestLines(NOW, async () => rows);

const digestBody = async (loadHoldingLines: (now: Date) => Promise<string[]>) => {
  let body = '';
  await runAdminDigest({
    env: 'staging', now: NOW, isClaimed: async () => false, claim: async () => {},
    send: (async (_s: string, _t: string, o: { body: string }) => { body = o.body; return { sent: true }; }) as never,
    loadQueueCounts: async () => [], loadEvents: async () => [], loadHoldingLines,
  });
  return body;
};

describe('2A.5: refused holdings in the 09:00 digest', () => {
  it('names an IPO from its stored state, though its alarm is already marked as raised', async () => {
    const body = await digestBody((now) => refusedHoldingDigestLines(now, async () => [row('new-co'), row('open-co', { status: 'OPEN', closeDate: null })]));
    expect(body).toContain('Promoter holding not compared, Chittorgarh page refused (2): new-co, open-co');
  });

  it.each<[string, HoldingCandidate]>([
    ['closed more than 7 days ago', row('old', { closeDate: '2026-12-25', status: 'LISTED' })],
    ['never refused', row('fine', {}, {})],
    ['refused on another value', row('moved', {}, { holdingRefusal: { value: '40' } })],
    ['compared since', row('done', {}, { ...refusal, holdingCheck: { verdict: 'AGREES', value: '50', tries: 1 } })],
    ['proven by the filing', row('proven', {}, { ...refusal, basis: 'PROMOTER_AND_GROUP' })],
    ['entered by an admin', row('admin', {}, refusal, 'ADMIN')],
  ])('does not name an IPO %s', async (_n, candidate) => {
    expect(await lines([candidate])).toEqual([]);
  });

  it('keeps naming an IPO closed exactly 7 days ago', async () => {
    expect(await lines([row('week', { closeDate: '2026-12-26', status: 'LISTED' })])).toHaveLength(1);
  });

  it('counts the names it has no room for', async () => {
    const [line] = await lines(Array.from({ length: 60 }, (_, i) => row(`a-rather-long-company-name-limited-${i}`)));
    expect(line).toMatch(/\(60\): .* and \d+ more$/);
    expect(line.length).toBeLessThan(1300);
  });

  it('says so when the stored state cannot be read', async () => {
    const body = await digestBody((now) => refusedHoldingDigestLines(now, async () => { throw new Error('db connection lost'); }));
    expect(body).toContain('Refused promoter holdings could not be read: db connection lost');
  });
});
