import { describe, expect, it } from 'vitest';
import { blankReasons, groupBlankReasons, type BlankContext } from '@/lib/ipo-detail/blank-reason';
import { shownInPlace } from '@/lib/ipo-detail/blank-label';

const ctx = (over: Partial<BlankContext> = {}): BlankContext => ({
  status: 'LISTED',
  openDate: '2026-12-01',
  listingDate: '2026-12-10',
  todayIst: '2026-12-24',
  offerTermsFiled: false,
  typeNotApplicable: new Set(),
  valueNotApplicable: new Set(),
  statedAbsent: new Set(),
  unconfirmed: new Set(),
  ...over,
});

const upcomingNoDates = ctx({ status: 'UPCOMING', openDate: null, listingDate: null });

describe('blankReasons (OD-312: a reason is proven, never assumed)', () => {
  it('gives no reason for a field that has a value', () => {
    expect(blankReasons({ 'ipos.lotSize': true }, ctx())).toEqual({});
  });

  it('with no evidence says not confirmed, whatever the status', () => {
    for (const status of ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED']) {
      expect(blankReasons({ 'ipos.faceValue': false }, ctx({ status }))['ipos.faceValue']).toBe('UNCONFIRMED');
    }
  });

  it('says not announced for band, lot and dates only while upcoming with no open date', () => {
    const has = { 'ipos.priceRangeMax': false, 'ipos.lotSize': false, 'ipos.listingDate': false };
    expect(Object.values(blankReasons(has, upcomingNoDates))).toEqual(Array(3).fill('NOT_ANNOUNCED_YET'));
    const dated = ctx({ status: 'UPCOMING', openDate: '2026-12-28', listingDate: null });
    expect(Object.values(blankReasons(has, dated))).toEqual(Array(3).fill('UNCONFIRMED'));
  });

  it('never calls the issue size unannounced (the draft already states it)', () => {
    expect(blankReasons({ 'ipos.issueSize': false }, upcomingNoDates)['ipos.issueSize']).toBe('UNCONFIRMED');
  });

  it('says not announced for subscription before bidding and listing price before listing', () => {
    const before = ctx({ status: 'UPCOMING', openDate: '2026-12-28', listingDate: null });
    expect(blankReasons({ subscription: false, listingPrice: false }, before)).toEqual({
      subscription: 'NOT_ANNOUNCED_YET',
      listingPrice: 'NOT_ANNOUNCED_YET',
    });
    expect(blankReasons({ subscription: false, listingPrice: false }, ctx())).toEqual({
      subscription: 'UNCONFIRMED',
      listingPrice: 'UNCONFIRMED',
    });
  });

  it('treats the anchor book as unannounced only when bidding is more than five days away', () => {
    const at = (openDate: string) => blankReasons({ anchor: false }, ctx({ status: 'UPCOMING', openDate, listingDate: null })).anchor;
    expect(at('2027-01-04')).toBe('NOT_ANNOUNCED_YET');
    expect(at('2026-12-28')).toBe('UNCONFIRMED');
  });

  it('a refused value or a source that answered beats every other reason', () => {
    const c = ctx({
      ...upcomingNoDates,
      unconfirmed: new Set(['ipos.lotSize']),
      statedAbsent: new Set(['ipos.lotSize']),
      valueNotApplicable: new Set(['ipos.lotSize']),
    });
    expect(blankReasons({ 'ipos.lotSize': false }, c)['ipos.lotSize']).toBe('UNCONFIRMED');
  });

  it('says a correction notice is why, over any other doubt (OD-339)', () => {
    const c = ctx({ changedByNotice: new Set(['ipo_details.allocationPct']), unconfirmed: new Set(['ipo_details.allocationPct']) });
    expect(blankReasons({ 'ipo_details.allocationPct': false }, c)).toEqual({ 'ipo_details.allocationPct': 'CORRIGENDUM' });
    expect(groupBlankReasons(blankReasons({ 'ipo_details.allocationPct': false }, c), new Set())).toEqual([
      { reason: 'CORRIGENDUM', text: 'Changed by a corrigendum', labels: ['Reservation limits'] },
    ]);
  });

  it('uses the recorded absence and the value rule', () => {
    const c = ctx({ statedAbsent: new Set(['peers']), valueNotApplicable: new Set(['ipo_details.ofsIssue']) });
    expect(blankReasons({ peers: false, 'ipo_details.ofsIssue': false }, c)).toEqual({
      peers: 'NOT_IN_FILING',
      'ipo_details.ofsIssue': 'NOT_APPLICABLE',
    });
  });

  it('leaves out a field the IPO type does not have', () => {
    const c = ctx({ typeNotApplicable: new Set(['ipo_details.employeeDiscount']) });
    expect(blankReasons({ 'ipo_details.employeeDiscount': false }, c)).toEqual({});
  });

  it('says nothing on a withdrawn or delisted IPO', () => {
    expect(blankReasons({ 'ipos.faceValue': false }, ctx({ status: 'WITHDRAWN' }))).toEqual({});
  });
});

describe('groupBlankReasons', () => {
  it('lists labels under one heading per reason and skips what the page already shows', () => {
    const groups = groupBlankReasons(
      { 'ipos.faceValue': 'UNCONFIRMED', 'ipos.isin': 'UNCONFIRMED', 'ipos.lotSize': 'UNCONFIRMED', peers: 'NOT_IN_FILING' },
      new Set(['ipos.lotSize'])
    );
    expect(groups).toEqual([
      { reason: 'NOT_IN_FILING', text: 'Not stated in the offer document', labels: ['Peer companies'] },
      { reason: 'UNCONFIRMED', text: 'Not confirmed yet', labels: ['Face value', 'ISIN'] },
    ]);
  });

  it('names a wholly blank section once, not each of its fields', () => {
    const groups = groupBlankReasons(
      {
        financials: 'UNCONFIRMED', 'financial_data.roe': 'UNCONFIRMED', 'financial_data.eps': 'UNCONFIRMED',
        'financial_data.peRatio': 'NOT_APPLICABLE',
        'ipo_details.companyAddress': 'UNCONFIRMED', 'ipo_details.companyPhone': 'UNCONFIRMED', 'ipo_details.companyEmail': 'UNCONFIRMED',
      },
      new Set()
    );
    expect(groups.map((g) => [g.reason, g.labels])).toEqual([
      ['NOT_APPLICABLE', ['P/E ratio']],
      ['UNCONFIRMED', ['Company financials', 'Company contact details']],
    ]);
  });

  it('says why a fixed-price issue has no anchor investors', () => {
    expect(groupBlankReasons({ anchor: 'NOT_APPLICABLE' }, new Set())[0].labels).toEqual([
      'Anchor investors (a fixed-price issue has no anchor round)',
    ]);
  });
});

describe('review R2184', () => {
  it('B1: the note leaves a blank date out only while the timetable prints its reason on every step', () => {
    for (const status of ['OPEN', 'CLOSED', 'LISTED']) expect(shownInPlace(status).has('ipos.allotmentDate')).toBe(false);
    expect(shownInPlace('UPCOMING').has('ipos.allotmentDate')).toBe(true);
    expect(shownInPlace('LISTED').has('ipos.faceValue')).toBe(false);
    expect(shownInPlace('LISTED').has('ipos.lotSize')).toBe(true);
  });

  it('W3: an offer document on file means the terms are announced', () => {
    const c = ctx({ status: 'UPCOMING', openDate: null, listingDate: null, offerTermsFiled: true });
    expect(blankReasons({ 'ipos.priceRangeMax': false }, c)['ipos.priceRangeMax']).toBe('UNCONFIRMED');
  });
});
