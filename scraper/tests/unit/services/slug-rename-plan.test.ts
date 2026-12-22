import { describe, it, expect } from 'vitest';
import { planSlugRenames, type SlugRow } from '../../../src/services/slug-rename-plan.js';

// Rows read from ipodhan.com/api/ipos/<slug> on 23 Dec 2026 (slug, name, created).
function row(o: Partial<SlugRow> & { id: string; slug: string; companyName: string }): SlugRow {
  return { createdAt: new Date('2026-06-22T00:00:00Z'), writeBlocked: false, previousName: null, ...o };
}
const purple = row({ id: 'p', slug: 'purple-style-labs-ltd-pernia-s-pop-up-studio-ipo', companyName: 'Purple Style Labs Limited' });
const atharva = row({ id: 'a', slug: 'atharva-poly-plast-ltd', companyName: 'Atharva Polyplast Ltd.' });
const rays = row({ id: 'r', slug: 'rays-of-belief-ltd', companyName: 'Rays of Belief Limited- For Profit Social Enterprise' });
const raysO = row({ id: 'ro', slug: 'rays-of-belief-ltd-o', companyName: 'Rays of Belief Ltd.' });
const plan = (rows: SlugRow[], redirects: Array<{ oldSlug: string; ipoId: string; reason: string }> = []) => planSlugRenames(rows, redirects);
const of = (rows: SlugRow[], id: string, redirects?: Array<{ oldSlug: string; ipoId: string; reason: string }>) =>
  plan(rows, redirects).find((d) => d.id === id);

describe('planSlugRenames (OD-253)', () => {
  it('brand or "-ipo" text is provably wrong: renamed to the slug of the name', () => {
    expect(of([purple], 'p')).toMatchObject({ action: 'RENAME', reason: 'BRAND_TEXT', newSlug: 'purple-style-labs-ltd' });
  });
  it('an old name difference with no proof it was corrected in week one stays fixed', () => {
    expect(of([atharva], 'a')).toMatchObject({ action: 'KEEP' });
  });
  it('a name corrected within 7 days of creation is renamed; later is not', () => {
    const at = (d: string) => ({ ...atharva, previousName: { name: 'Atharva Poly Plast Ltd.', at: new Date(d) } });
    expect(of([at('2026-06-25T00:00:00Z')], 'a')).toMatchObject({ action: 'RENAME', reason: 'NAME_CORRECTED', newSlug: 'atharva-polyplast-ltd' });
    expect(of([at('2026-07-05T00:00:00Z')], 'a')).toMatchObject({ action: 'KEEP' });
  });
  it('a twin suffix whose base is still held by the twin is HELD: merge first', () => {
    expect(of([rays, raysO], 'ro')).toMatchObject({ action: 'HOLD', reason: 'TWIN_SUFFIX' });
  });
  it('a twin suffix with the base free is renamed', () => {
    expect(of([raysO], 'ro')).toMatchObject({ action: 'RENAME', newSlug: 'rays-of-belief-ltd' });
  });
  it('the open-year suffix of a same-name offer (OD-130) is not a twin suffix', () => {
    expect(of([row({ id: 'y', slug: 'acme-industries-ltd-2027', companyName: 'Acme Industries Ltd' })], 'y')).toMatchObject({ action: 'KEEP' });
  });
  it('a new slug that already redirects to another IPO is HELD', () => {
    expect(of([purple], 'p', [{ oldSlug: 'purple-style-labs-ltd', ipoId: 'x', reason: 'DUPLICATE_MERGE' }])).toMatchObject({ action: 'HOLD' });
  });
  it('a row already renamed once, or hidden or locked, is HELD', () => {
    expect(of([purple], 'p', [{ oldSlug: 'something-else', ipoId: 'p', reason: 'SLUG_RENAME' }])).toMatchObject({ action: 'HOLD' });
    expect(of([{ ...purple, writeBlocked: true }], 'p')).toMatchObject({ action: 'HOLD' });
  });
  it('a slug that matches the name is not listed', () => {
    expect(plan([row({ id: 'm', slug: 'oswal-cables', companyName: 'Oswal Cables' })])).toEqual([]);
  });
  it('two rows wanting one new slug are both HELD', () => {
    const d = plan([purple, { ...purple, id: 'p2', slug: 'purple-style-labs-ltd-ipo' }]);
    expect(d.map((x) => x.action)).toEqual(['HOLD', 'HOLD']);
  });
});
