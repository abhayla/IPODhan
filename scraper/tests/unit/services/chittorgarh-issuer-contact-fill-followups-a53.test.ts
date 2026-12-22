// implements: OD-241 follow-ups A53-R1-W1 (a dead page is memoised, the step fails only on a systemic failure),
// W2 (no details row is created for a hidden IPO), W5 (page-filled value vs a later document value).
import { describe, it, expect, vi } from 'vitest';
import {
  runIssuerContactFillJob,
  makeIssuerContactJobDeps,
  ISSUER_CONTACT_COLUMNS,
  type IssuerContactCandidate,
  type IssuerContactFillDeps,
} from '../../../src/services/chittorgarh-issuer-contact-fill.js';
import { issuerValuesDisagree } from '../../../src/services/issuer-contact-mismatch.js';

const cand = (n: number): IssuerContactCandidate => ({
  id: `ipo-${n}`, slug: `dead-${n}`, companyName: `Dead ${n} Limited`,
  verifierUrl: `https://www.chittorgarh.com/ipo/dead-${n}/${n}/`, blank: ISSUER_CONTACT_COLUMNS,
});

function failingDeps(cands: IssuerContactCandidate[]) {
  const tried = new Map<string, string>();
  const d: IssuerContactFillDeps = {
    loadCandidates: async () => cands,
    wasTriedRecently: async (id) => tried.has(id),
    markTried: async (id, kind) => void tried.set(id, kind ?? 'read'),
    fetchHtml: vi.fn(async () => { throw new Error('HTTP 404'); }),
    pageIsOwn: async () => true,
    fillIfNull: vi.fn() as never,
    trackFieldUpdate: vi.fn(async () => undefined),
    logger: { info: vi.fn(), warn: vi.fn() },
  };
  return { d, tried };
}

describe('W1: a page that fails is not re-read every cycle', () => {
  it('memoises the failed row as a failure and skips it on the next cycle', async () => {
    const h = failingDeps([cand(1)]);
    const s1 = await runIssuerContactFillJob(h.d);
    expect(s1.failed).toHaveLength(1);
    expect(h.tried.get('ipo-1')).toBe('failed');
    const s2 = await runIssuerContactFillJob(h.d);
    expect(s2.read).toBe(0);
    expect(s2.skippedTriedRecently).toBe(1);
  });

  it('one dead page among many is not systemic; most pages failing is', async () => {
    const one = await runIssuerContactFillJob(failingDeps([cand(1)]).d);
    expect(one.systemicFailure).toBe(false);
    const many = await runIssuerContactFillJob(failingDeps([cand(1), cand(2), cand(3), cand(4)]).d);
    expect(many.systemicFailure).toBe(true);
  });
});

describe('W2: a hidden IPO never gets a details row', () => {
  it('checks the hold before inserting the details row', async () => {
    const insert = vi.fn(async () => true);
    const tx = { select: vi.fn() };
    const d = makeIssuerContactJobDeps({
      db: { execute: vi.fn(), transaction: async (fn: (t: unknown) => unknown) => fn(tx) } as never,
      filterPatchUnderHold: (async () => ({ patch: {}, hold: { hidden: true } })) as never,
      insertDetailsRowIfMissing: insert,
      fieldSources: { trackFieldUpdate: vi.fn() } as never,
      redis: { get: async () => null, set: async () => undefined },
      fetchHtml: async () => '',
      pageIsOwn: async () => true,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    expect(await d.fillIfNull('ipo-h', { companyAddress: 'x' })).toEqual([]);
    expect(insert).not.toHaveBeenCalled();
  });
});

describe('W5: a page-filled value that a document later contradicts is flagged', () => {
  it('agrees when only punctuation, case or spacing differ', () => {
    expect(issuerValuesDisagree('companyAddress', '402-403, R K Prime 2, Malviyanagar', '402 403 R K Prime 2 Malviyanagar.')).toBe(false);
    expect(issuerValuesDisagree('companyEmail', 'Investor@X.com', 'investor@x.com')).toBe(false);
    expect(issuerValuesDisagree('companyPhone', '+91 7874074000', '+91-78740 74000')).toBe(false);
  });
  it('disagrees on a different address, pincode, email or phone', () => {
    expect(issuerValuesDisagree('companyAddress', '12 Mall Road, Kanpur', 'Plot 5, MIDC, Pune')).toBe(true);
    expect(issuerValuesDisagree('companyPincode', '360004', '411057')).toBe(true);
    expect(issuerValuesDisagree('companyEmail', 'a@x.com', 'b@y.com')).toBe(true);
    expect(issuerValuesDisagree('companyPhone', '+91 7874074000', '+91 2212345678')).toBe(true);
  });
  it('one side blank is not a disagreement', () => {
    expect(issuerValuesDisagree('companyAddress', '', 'Plot 5')).toBe(false);
  });
});

describe('W5 phone with no digits', () => {
  it('is not a disagreement', () => {
    expect(issuerValuesDisagree('companyPhone', 'N/A', '+91 7874074000')).toBe(false);
  });
});
