import { describe, expect, it } from 'vitest';
import { collectBlankCauses, documentEvidence, type CollectInput } from '../../../src/services/blank-cause-collect';

const doc = (type: string, answers: Record<string, { s: string }>) => ({
  id: type, type, readByCurrentReader: true, readAt: '2026-12-28T00:00:00.000Z', answers,
});
const run = (over: Partial<CollectInput>) =>
  Object.fromEntries(
    collectBlankCauses({ fields: {}, documents: [doc('RHP', {})], failures: [], answersKeptSince: '2026-12-27T00:00:00.000Z', sites: { chittorgarh: 'read', ipowatch: 'no page' }, ...over }).map((r) => [r.fieldKey, r]),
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

  const row = (column: string, ruleId: string, cause: string) => {
    const [tableName, fieldName] = column.split('.') as [string, string];
    return { tableName, fieldName, ruleId, cause };
  };
  const refundRow = row('ipo_details.initiationOfRefundsDate', 'FIELD_RULE:x', 'RHP: the value fails the date, price or lot rules');

  it('a check refusal, written as `<docType>: <reason>` with its column, is a refusal', () => {
    const rows = run({ fields: { refundDate: blank }, failures: [refundRow] });
    expect(rows.refund!.cause).toBe('REFUSED');
  });

  it('a section filed as empty is a reader miss or an absence, never a refusal', () => {
    const failures = [row('promoters.name', 'EXTRACTION_FAILED', 'RHP promoter_names: promoters_not_in_document')];
    const rows = run({ fields: { promoterNames: blank }, documents: [doc('RHP', { promoter_names: { s: 'MISSED' } })], failures });
    expect(rows.promoters!.cause).not.toBe('REFUSED');
  });

  it('a refusal from a document that cannot carry the field is ignored', () => {
    const drhp = row('ipo_details.initiationOfRefundsDate', 'FIELD_RULE:x', 'DRHP: the value fails the date rules');
    expect(run({ fields: { refundDate: blank }, failures: [drhp] }).refund!.cause).not.toBe('REFUSED');
  });

  it('a refusal beside a read value is UNKNOWN', () => {
    const documents = [doc('RHP', { refund_date: { s: 'VALUE' } }), doc('PRICE_BAND_AD', { refund_date: { s: 'VALUE' } })];
    expect(run({ fields: { refundDate: blank }, documents, failures: [refundRow] }).refund!.cause).toBe('UNKNOWN');
  });

  it('figures that differ between pages are stored as UNKNOWN', () => {
    const failures = [row('ipos.objectives', 'NOT_PRINTED', 'RHP objects_table: objects_figures_differ_between_pages (page 9)')];
    const rows = run({ fields: { objects: blank }, documents: [doc('RHP', { objects_of_offer: { s: 'VALUE' } })], failures });
    expect(rows['obj.*.amount']!.cause).toBe('UNKNOWN');
  });

  it.each(['NOT_ANNOUNCED_YET', 'NOT_APPLICABLE'])('the page saying %s is not trusted where another site shows a value', (reason) => {
    const rows = run({ fields: { allotmentDate: { class: 'fail_one_site', reason, cg: true } } });
    expect(rows.allot!.cause).toBe('UNKNOWN');
  });

  it('a failed offer-for-sale cell does not make the offer fresh only', () => {
    const rows = run({
      fields: { offerForSale: { class: 'fail_one_site', reason: 'NOT_APPLICABLE', cg: true }, sellingShareholders: blank },
    });
    expect(rows.seller!.cause).not.toBe('NOT_APPLICABLE');
  });

  it('a leg the offer does not have is not a missing input', () => {
    const rows = run({ fields: { saleType: blank, freshIssue: { class: 'not_applicable', reason: 'offer for sale only' } } });
    expect(rows.sale_type!.cause).toBe('UNKNOWN');
  });

  it('a completed read with no stored answers is UNKNOWN, not unread', () => {
    const since = '2026-12-27T00:00:00.000Z';
    const stored = { id: 'r', type: 'RHP', extractionStatus: 'COMPLETED', extractedAt: new Date('2026-12-28T00:00:00Z'), answers: null, readAt: null, readByCurrentReader: false };
    expect(run({ fields: { leadManagers: blank }, documents: [documentEvidence(stored, since)] }).lm!.cause).toBe('UNKNOWN');
    const older = { ...stored, extractedAt: new Date('2026-12-20T00:00:00Z') };
    expect(run({ fields: { leadManagers: blank }, documents: [documentEvidence(older, since)] }).lm!.cause).toBe('NOT_READ_YET');
  });

  it('a read value that the page does not show is read, not published', () => {
    const rows = run({ fields: { leadManagers: blank }, documents: [doc('RHP', { lead_managers: { s: 'VALUE' } })] });
    expect(rows.lm!.cause).toBe('READ_NOT_PUBLISHED');
  });
  it.each([
    ['about', 'about_company', 'ipos.companyDescription'],
    ['offerForSale', 'ofs_shares', 'ipo_valuation.ofsShares'],
  ])('a refusal filed on another column of %s is not read-but-not-published', (page, name, column) => {
    const failures = [row(column, 'WRITE_GATE:NEW_FIELD_CHECK', 'RHP: refused')];
    const rows = run({ fields: { [page]: blank }, documents: [doc('RHP', { [name]: { s: 'VALUE' } })], failures });
    const causes = Object.values(rows).map((r) => r.cause);
    expect(causes.length).toBeGreaterThan(0);
    expect(causes).not.toContain('READ_NOT_PUBLISHED');
  });

  it.each(['fresh issue only', 'not listed yet'])('%s is not trusted where another site shows a value', (reason) => {
    const page = reason === 'not listed yet' ? 'listingPrice' : 'offerForSale';
    const rows = run({ fields: { [page]: { class: 'not_applicable', reason, cg: true }, sellingShareholders: blank } });
    for (const r of Object.values(rows)) expect(['NOT_APPLICABLE', 'NOT_ANNOUNCED_YET']).not.toContain(r.cause);
  });

  it('a blank field the registry does not list is listed as not known, never dropped', () => {
    const rows = run({ fields: { aFieldAddedLater: { class: 'fail_one_site', cg: true } } });
    expect(rows.aFieldAddedLater).toMatchObject({ cause: 'UNKNOWN', anotherSiteShows: true });
  });

  it('the mainboard market maker rule is not applicable; SME issues get no such rule', () => {
    const rule = { class: 'not_applicable', reason: 'mainboard issues have no market maker' };
    expect(run({ fields: { marketMakerName: rule } }).mm_name!.cause).toBe('NOT_APPLICABLE');
    expect(run({ fields: { marketMakerName: blank }, documents: [] }).mm_name!.cause).not.toBe('NOT_APPLICABLE');
  });

  it.each([
    [{ chittorgarh: 'unread', ipowatch: 'read' }],
    [{ chittorgarh: 'no page', ipowatch: 'read' }],
    [{ chittorgarh: 'read', ipowatch: 'unread' }],
    [{}],
  ])('a rule is not trusted when the other sites were not read: %o', (sites) => {
    const rule = { class: 'not_applicable', reason: 'mainboard issues have no market maker' };
    expect(run({ fields: { marketMakerName: rule }, sites }).mm_name!.cause).toBe('UNKNOWN');
  });
});
