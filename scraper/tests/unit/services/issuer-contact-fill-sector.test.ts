// implements: spec field 13 (ipos.sector, Chittorgarh rank 2) read by the same page job that fills the issuer contact,
// so a listed IPO no longer waits for the closed job's ten-a-night walk. Also: a page name printed with \u0026.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runIssuerContactFillJob,
  ISSUER_CONTACT_COLUMNS,
  type IssuerContactCandidate,
  type IssuerContactFillDeps,
} from '../../../src/services/chittorgarh-issuer-contact-fill.js';
import { loadSectorList } from '../../../src/scrapers/chittorgarh-detail-sector.js';

const CONTACT = readFileSync(
  nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '../../fixtures/chittorgarh/issuer-contact-infrax-renewable-3163.txt'),
  'utf8'
);
// The captured excerpt carries the page's own industry code.
const NAME = loadSectorList().get('152') as string;
const PAGE = CONTACT;
const NO_CODE = CONTACT.replaceAll('ipo_industry', 'ipo_other');
const cand = (o: Partial<IssuerContactCandidate> = {}): IssuerContactCandidate => ({
  id: 'ipo-1', slug: 'infrax-renewable', companyName: 'Infrax Renewable Limited',
  verifierUrl: 'https://www.chittorgarh.com/ipo/infrax-renewable-ipo/3163/', blank: [], sectorBlank: true, ...o,
});

function deps(cands: IssuerContactCandidate[], o: { html?: string; wrote?: boolean; tried?: number } = {}) {
  const fillSector = vi.fn(async () => o.wrote ?? true);
  const fill = vi.fn(async (_id: string, values: Record<string, string>) => Object.keys(values) as never);
  const d: IssuerContactFillDeps = {
    loadCandidates: async () => cands,
    lastTriedAt: async () => o.tried ?? null,
    markTried: async () => undefined,
    fetchHtml: vi.fn(async () => o.html ?? PAGE),
    pageIsOwn: vi.fn(async () => true),
    fillIfNull: fill as never,
    fillSector,
    trackFieldUpdate: vi.fn(async () => undefined),
    logger: { info: vi.fn(), warn: vi.fn() },
  };
  return { d, fill, fillSector };
}

describe('issuer page fill: sector', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('writes the sector the page prints to a row whose sector is blank', async () => {
    const h = deps([cand()]);
    const s = await runIssuerContactFillJob(h.d);
    expect(h.fillSector).toHaveBeenCalledWith('ipo-1', NAME, cand().verifierUrl);
    expect(s.sectorIds).toEqual(['ipo-1']);
    expect(s.nothingPrinted).toEqual([]);
    expect(h.fill).not.toHaveBeenCalled();
  });

  it('leaves the sector alone when it is already stored, and writes none when the page prints no code', async () => {
    const stored = deps([cand({ sectorBlank: false, blank: ISSUER_CONTACT_COLUMNS })]);
    await runIssuerContactFillJob(stored.d);
    expect(stored.fillSector).not.toHaveBeenCalled();
    const bare = deps([cand()], { html: NO_CODE });
    const s = await runIssuerContactFillJob(bare.d);
    expect(bare.fillSector).not.toHaveBeenCalled();
    expect(s.nothingPrinted).toEqual(['infrax-renewable']);
  });

  it('takes nothing from a page that names another company', async () => {
    const h = deps([cand({ companyName: 'Some Other Limited' })]);
    await runIssuerContactFillJob(h.d);
    expect(h.fillSector).not.toHaveBeenCalled();
  });

  it('matches a company whose name the page prints with an escaped ampersand', async () => {
    const html = PAGE.replaceAll('Infrax Renewable Ltd.', 'Infrax \\u0026 Renewable Ltd.');
    const h = deps([cand({ companyName: 'Infrax & Renewable Limited', blank: ISSUER_CONTACT_COLUMNS })], { html });
    const s = await runIssuerContactFillJob(h.d);
    expect(s.identityMismatch).toEqual([]);
    expect(h.fill).toHaveBeenCalled();
    expect(h.fillSector).toHaveBeenCalled();
  });

  it('a listed row missing only a phone or email waits a week; a missing address or sector is retried next day', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-12-24T12:00:00Z'));
    const tried = Date.now() - 2 * 24 * 60 * 60 * 1000;
    const minor = deps([cand({ blank: ['companyPhone'], sectorBlank: false })], { tried });
    expect((await runIssuerContactFillJob(minor.d)).read).toBe(0);
    const addr = deps([cand({ blank: ['companyAddress'], sectorBlank: false })], { tried });
    expect((await runIssuerContactFillJob(addr.d)).read).toBe(1);
    const sector = deps([cand()], { tried });
    expect((await runIssuerContactFillJob(sector.d)).read).toBe(1);
    const open = deps([cand({ blank: ['companyPhone'], sectorBlank: false, live: true })], { tried });
    expect((await runIssuerContactFillJob(open.d)).read).toBe(1);
  });
});
