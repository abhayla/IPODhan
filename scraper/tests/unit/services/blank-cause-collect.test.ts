import { describe, expect, it } from 'vitest';
import { collectBlankCauses, type CollectInput } from '../../../src/services/blank-cause-collect';

const doc = (type: string, answers: Record<string, { s: string }>) => ({
  id: type, type, readByCurrentReader: true, readAt: '2026-12-28T00:00:00.000Z', answers,
});
const run = (over: Partial<CollectInput>) =>
  Object.fromEntries(
    collectBlankCauses({ fields: {}, documents: [doc('RHP', {})], failures: [], answersKeptSince: '2026-12-27T00:00:00.000Z', ...over }).map((r) => [r.fieldKey, r]),
  );
const blank = { class: 'fail_no_proof' };

describe('collectBlankCauses', () => {
  it('records only blank fields, never ones with a value or that no page prints', () => {
    const rows = run({ fields: { faceValue: { class: 'value' }, marketMakerName: { class: 'not_measurable' }, leadManagers: blank } });
    expect(Object.keys(rows)).toEqual(['lm']);
  });

  it('a date not reached is not announced yet; a board rule is not applicable', () => {
    const rows = run({
      fields: {
        listingPrice: { class: 'not_applicable', reason: 'not listed yet' },
        offerForSale: { class: 'not_applicable', reason: 'fresh issue only' },
      },
    });
    expect(rows.listing_price!.cause).toBe('NOT_ANNOUNCED_YET');
    expect(rows.ofs!.cause).toBe('NOT_APPLICABLE');
  });

  it('keeps that another site shows a value', () => {
    const rows = run({ fields: { leadManagers: { class: 'fail_one_site', cg: true } } });
    expect(rows.lm!.anotherSiteShows).toBe(true);
  });

  it('an open failure naming the reader field is a refusal; a stated absence is not', () => {
    const fields = { leadManagers: blank };
    const refused = run({ fields, failures: [{ ruleId: 'r1', cause: 'RHP lead_managers: check_failed: names' }] });
    expect(refused.lm!.cause).toBe('REFUSED');
    const stated = run({ fields, failures: [{ ruleId: 'r2', cause: 'RHP lead_managers: not_ascertainable_loss' }] });
    expect(stated.lm!.cause).toBe('UNKNOWN');
  });

  it('a read value that the page does not show is read, not published', () => {
    const rows = run({ fields: { leadManagers: blank }, documents: [doc('RHP', { lead_managers: { s: 'VALUE' } })] });
    expect(rows.lm!.cause).toBe('READ_NOT_PUBLISHED');
  });
});
