// implements: OD-241 (spec Appendix A rows 61-66) the live fill of ipo_details.company_* from the IPO's own Chittorgarh page.
// Page is a real excerpt (fixtures/chittorgarh/issuer-contact-infrax-renewable-3163.txt, provenance in its .meta.json).
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runIssuerContactFillJob,
  ISSUER_CONTACT_COLUMNS,
  type IssuerContactCandidate,
  type IssuerContactFillDeps,
} from '../../../src/services/chittorgarh-issuer-contact-fill.js';

const PAGE = readFileSync(
  nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '../../fixtures/chittorgarh/issuer-contact-infrax-renewable-3163.txt'),
  'utf8'
);
const cand = (o: Partial<IssuerContactCandidate> = {}): IssuerContactCandidate => ({
  id: 'ipo-1', slug: 'infrax-renewable', companyName: 'Infrax Renewable Limited',
  verifierUrl: 'https://www.chittorgarh.com/ipo/infrax-renewable-ipo/3163/', blank: ISSUER_CONTACT_COLUMNS, ...o,
});

function deps(cands: IssuerContactCandidate[], o: { html?: string; written?: string[]; tried?: Set<string>; own?: boolean } = {}) {
  const tried = o.tried ?? new Set<string>();
  const fill = vi.fn(async (_id: string, values: Record<string, string>) => (o.written ?? Object.keys(values)) as never);
  const track = vi.fn(async () => undefined);
  const d: IssuerContactFillDeps = {
    loadCandidates: async () => cands,
    wasTriedRecently: async (id) => tried.has(id),
    markTried: async (id) => void tried.add(id),
    fetchHtml: vi.fn(async () => o.html ?? PAGE),
    pageIsOwn: vi.fn(async () => o.own ?? true),
    fillIfNull: fill as never,
    trackFieldUpdate: track,
    logger: { info: vi.fn(), warn: vi.fn() },
  };
  return { d, fill, track, tried };
}

describe('issuer contact fill (OD-241)', () => {
  it('fills the six blank columns from the page, with one provenance row each and the row id in the summary', async () => {
    const h = deps([cand()]);
    const s = await runIssuerContactFillJob(h.d);
    expect(h.fill).toHaveBeenCalledWith('ipo-1', {
      companyAddress: '402-403, R K Prime 2, Mahapuja Dham Chok, 150 Feet Road, Malviyanagar',
      companyCity: 'Rajkot', companyState: 'Gujarat', companyPincode: '360004',
      companyPhone: '+91 7874074000', companyEmail: 'investor@infraxrenewable.com',
    });
    expect(h.track).toHaveBeenCalledTimes(6);
    expect(h.track.mock.calls[0][0]).toMatchObject({ source: 'CHITTORGARH', tableName: 'ipo_details', updatedBy: 'CHITTORGARH_ISSUER_CONTACT_FILL' });
    expect(s.filledIds).toEqual(['ipo-1']);
    expect(s.columnsWritten).toBe(6);
  });

  it('asks only for the columns that are blank (a stored document value is never offered for overwrite)', async () => {
    const h = deps([cand({ blank: ['companyEmail'] })]);
    await runIssuerContactFillJob(h.d);
    expect(h.fill).toHaveBeenCalledWith('ipo-1', { companyEmail: 'investor@infraxrenewable.com' });
  });

  it('a page that names another company is never used: identity mismatch, memoised, nothing written', async () => {
    const h = deps([cand({ companyName: 'Some Other Limited' })]);
    const s = await runIssuerContactFillJob(h.d);
    expect(h.fill).not.toHaveBeenCalled();
    expect(s.identityMismatch).toEqual([{ slug: 'infrax-renewable', pageName: 'Infrax Renewable Ltd.' }]);
    expect(h.tried.has('ipo-1')).toBe(true);
  });

  it('a page the stored-link judge refuses writes nothing, even when its name matches (OD-252)', async () => {
    const h = deps([cand()], { own: false });
    const s = await runIssuerContactFillJob(h.d);
    expect(h.d.pageIsOwn).toHaveBeenCalledWith('ipo-1', cand().verifierUrl, PAGE);
    expect(h.fill).not.toHaveBeenCalled();
    expect(h.track).not.toHaveBeenCalled();
    expect(s.linkRefused).toEqual(['infrax-renewable']);
    expect(h.tried.has('ipo-1')).toBe(true);
  });

  it('a page with no record prints nothing: nothing written, listed by slug, not re-read for the memo period', async () => {
    const h = deps([cand()], { html: '<html>nothing</html>' });
    const s = await runIssuerContactFillJob(h.d);
    expect(h.fill).not.toHaveBeenCalled();
    expect(s.identityMismatch.map((m) => m.slug)).toEqual(['infrax-renewable']);
    const again = await runIssuerContactFillJob(h.d);
    expect(again.skippedTriedRecently).toBe(1);
    expect(again.read).toBe(0);
  });

  it('a held or already-filled column (the writer returns nothing) counts as nothing printed, not as filled', async () => {
    const h = deps([cand()], { written: [] });
    const s = await runIssuerContactFillJob(h.d);
    expect(s.filledIds).toEqual([]);
    expect(s.nothingPrinted).toEqual(['infrax-renewable']);
    expect(h.track).not.toHaveBeenCalled();
  });

  it('reads at most the per-cycle cap and says how many wait', async () => {
    const h = deps([cand({ id: 'a', slug: 'a' }), cand({ id: 'b', slug: 'b' }), cand({ id: 'c', slug: 'c' })]);
    const s = await runIssuerContactFillJob(h.d, { pagesPerCycle: 2 });
    expect(s.read).toBe(2);
    expect(s.deferredToNextCycle).toBe(1);
  });

  it('a fetch failure is reported with its slug and cause and does not stop the other rows', async () => {
    const h = deps([cand({ id: 'a', slug: 'a' }), cand({ id: 'b', slug: 'b' })]);
    (h.d.fetchHtml as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('HTTP 503'));
    const s = await runIssuerContactFillJob(h.d);
    expect(s.failed).toEqual([{ slug: 'a', cause: 'HTTP 503' }]);
    expect(s.filledIds).toEqual(['b']);
  });
});
