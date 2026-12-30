/** E1680b: a source record carrying the company's newer CIN files onto the one page it has, never a second one. */
import { describe, it, expect, vi } from 'vitest';
import { resolveIpoRow, type IpoIdentity } from './ipo-identity';
import { slugTakenReason, type IPORepository } from './ipo-repository';
import { recheckKeyBind, sameIpoByOwnKey } from './ipo-source-keys';
import { matchIpo, checkDocumentCover } from '../write-path/identity/ipo-match';
import type { IPO } from './types';

const STORED = 'U29221RJ2005PLC021373';
const NEWER = 'U33200RJ2005PLC021373';
const OTHER = 'U33200RJ2005PLC021374';

const ROW = {
  id: 'monomark', companyName: 'Monomark Engineering (India) Ltd.', slug: 'monomark-engineering-india-ltd',
  cin: STORED, segment: 'SME', offeringType: 'IPO', status: 'CLOSED', openDate: '2026-12-02',
} as unknown as IPO;

const repo = () =>
  ({
    findByCin: vi.fn().mockResolvedValue([ROW]),
    findByIsin: vi.fn().mockResolvedValue(null),
    findBySymbol: vi.fn().mockResolvedValue(null),
    findByNormalizedName: vi.fn().mockResolvedValue(null),
    findByNormalizedNamePrefix: vi.fn().mockResolvedValue([]),
    findBySlug: vi.fn().mockResolvedValue(null),
    findByFuzzyName: vi.fn().mockResolvedValue(null),
    findLiveByOpenDate: vi.fn().mockResolvedValue([]),
  }) as unknown as IPORepository;

describe('a changed CIN spelling is the same company', () => {
  it('binds by CIN to the stored row, not as an alias', async () => {
    const identity: IpoIdentity = {
      companyName: 'Monomark Infratech Limited', normalizedName: 'monomark infratech',
      slug: 'monomark-infratech-ltd', cin: NEWER,
    };
    expect((await resolveIpoRow(repo(), identity))?.id).toBe('monomark');
  });

  it('two rows of the company with two spellings: the exact CIN holder is bound, not held as ambiguous', async () => {
    const r = repo();
    vi.mocked(r.findByCin).mockResolvedValue([ROW, { ...ROW, id: 'newer', slug: 'monomark-infratech-ltd-2', cin: NEWER } as IPO]);
    const identity: IpoIdentity = {
      companyName: 'Monomark Infratech Limited', normalizedName: 'monomark infratech',
      slug: 'monomark-infratech-ltd', cin: NEWER,
    };
    expect((await resolveIpoRow(r, identity))?.id).toBe('newer');
  });

  it('slug hold does not blame the CIN, another company still does', () => {
    expect(slugTakenReason({ cin: NEWER }, { cin: STORED }).reason).not.toContain('CIN differs');
    expect(slugTakenReason({ cin: OTHER }, { cin: STORED }).rule).toBe('OD-69');
  });

  it('a key bind is kept, another company is still a contradiction', () => {
    expect(recheckKeyBind({ cin: NEWER }, { cin: STORED } as never).ok).toBe(true);
    expect(recheckKeyBind({ cin: OTHER }, { cin: STORED } as never)).toMatchObject({ ok: false, identifierContradiction: true });
  });

  it('an exchange record with the newer spelling is proven to be this IPO, another company is not', () => {
    const hits = [{ keyType: 'NSE_ISSUE' }];
    expect(sameIpoByOwnKey({ cin: NEWER }, { cin: STORED }, hits)).toBe(true);
    expect(sameIpoByOwnKey({ cin: OTHER }, { cin: STORED }, hits)).toBe(false);
  });

  it('matcher and cover check read it', () => {
    const ipos = [{ id: 'monomark', cin: STORED }, { id: 'x', cin: OTHER, openDate: '2026-12-03' }] as never[];
    expect(matchIpo({ cin: NEWER }, ipos)).toEqual({ kind: 'MATCHED', ipoId: 'monomark', by: 'CIN' });
    expect(checkDocumentCover('monomark', NEWER, ipos)).toEqual({ kind: 'READ' });
  });
});
