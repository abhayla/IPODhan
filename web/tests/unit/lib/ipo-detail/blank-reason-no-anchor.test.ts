import { describe, it, expect } from 'vitest';
import { blankReasons, groupBlankReasons, type BlankContext } from '@/lib/ipo-detail/blank-reason';
import { blankEvidence } from '@/lib/services/blank-reasons-read';
import { EXTRACTOR_VERSION } from '../../../../../scraper/src/services/extractor-version-floors';

const context: BlankContext = {
  status: 'UPCOMING', openDate: '2026-12-28', listingDate: null, todayIst: '2026-12-26', offerTermsFiled: true,
  typeNotApplicable: new Set(), valueNotApplicable: new Set(), statedAbsent: new Set(), unconfirmed: new Set(),
};

const rows = (cause: string) => ({
  failures: [{ tableName: 'ipo_details', fieldName: 'anchorSharesOffered', ruleId: 'NOT_PRINTED', documentId: 'd1', cause }],
  documents: [{ id: 'd1', type: 'RHP', extractionStatus: 'COMPLETED' }],
  reads: [{ documentId: 'd1', extractorVersion: EXTRACTOR_VERSION }],
  plan: [],
});

describe('an offer that states it has no anchor portion', () => {
  it('is not applicable, and the note says the offer document states it', () => {
    const evidence = blankEvidence(rows('RHP anchor_portion: offer_has_no_anchor_portion'));
    const reasons = blankReasons({ anchor: false }, { ...context, ...evidence });
    expect(reasons).toEqual({ anchor: 'NOT_APPLICABLE', noAnchorStated: true });
    expect(groupBlankReasons(reasons, new Set())[0].labels).toEqual([
      'Anchor investors (the offer document says this offer has no anchor portion)',
    ]);
  });

  it('stays unconfirmed without the statement', () => {
    const reasons = blankReasons({ anchor: false }, { ...context, ...blankEvidence({ ...rows(''), failures: [] }) });
    expect(reasons).toEqual({ anchor: 'UNCONFIRMED' });
  });

  it('says nothing when the anchor book has a value', () => {
    const evidence = blankEvidence(rows('RHP anchor_portion: offer_has_no_anchor_portion'));
    expect(blankReasons({ anchor: true }, { ...context, ...evidence })).toEqual({});
  });
});
