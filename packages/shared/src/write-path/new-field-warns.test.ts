import { beforeEach, describe, expect, it } from 'vitest';
import { checkFieldCell } from './field-cell';
import { newFieldContext } from './new-field-checks';
import { gateNewFields } from './new-field-gate';
import { gateNewFieldWrite, NEW_FIELD_ENFORCE_FLAG } from './new-field-write';
import { getShadowCounters, resetShadowCounters } from './write-gate';

const ON = { [NEW_FIELD_ENFORCE_FLAG]: 'enforce' };

describe('W5: an unstated share part is not zero shares', () => {
  // A fresh-only SME issue (Conceptia): the offer states no offer for sale.
  const context = newFieldContext({ issue_size_shares: { total: 2601600, fresh: 2601600, ofs: null }, shares_pre_issue: 7200000 });

  it('leaves the unstated part out of the context', () => {
    expect(context.ofsShares).toBeNull();
    expect(newFieldContext({ issue_size_shares: { total: 2601600, fresh: null, ofs: '' } }).freshShares).toBeNull();
  });

  it('refuses neither a seller list nor the post-issue count for it', () => {
    const r = gateNewFieldWrite({
      door: 't', source: 'RHP', env: ON, context,
      values: { sellingShareholders: [{ name: 'Anil Kumar', sharesOffered: 100000 }] },
    });
    expect(r.refused).toEqual([]);
    const post = gateNewFieldWrite({ door: 't', source: 'RHP', env: ON, context: newFieldContext({ issue_size_shares: { total: 2601600, fresh: null }, shares_pre_issue: 7200000 }), values: { sharesPostIssue: 9801600 } });
    expect(post.refused).toEqual([]);
  });
});

describe('W6: a loss printed in brackets with a percent sign', () => {
  it.each(['RoNW (12.50%)', 'RoNW (12.50 %)', 'RoNW (12.50)%'])('is accepted from "%s"', (quote) => {
    expect(checkFieldCell('ronw', { status: 'STATED', value: -12.5, quote, page: 4 })).toBeNull();
  });
  it('never reads a bracketed figure as a profit of another value', () => {
    expect(checkFieldCell('ronw', { status: 'STATED', value: -2.5, quote: 'RoNW (12.50%)', page: 4 })?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
});

describe('W7: one date error is one finding', () => {
  beforeEach(() => resetShadowCounters());
  const context = { closeDate: '2026-12-09', allotmentDate: '2026-12-11' };

  it('the document gate counts a refund date before allotment once', () => {
    const r = gateNewFields({
      door: 't.gate', source: 'PRICE_BAND_AD', context, today: '2026-12-20',
      cells: { refund_date: { status: 'STATED', value: '2026-12-10', quote: 'Initiation of refunds: December 10, 2026', page: 2 } },
    });
    expect(r.refund_date.issues).toHaveLength(1);
    expect(Object.values(getShadowCounters()['t.gate|PRICE_BAND_AD'].contractByField)).toEqual([1]);
  });

  it('the writer door counts it once too', () => {
    const r = gateNewFieldWrite({ door: 't.write', source: 'NSE', env: ON, context, values: { initiationOfRefundsDate: '2026-12-10' } });
    expect(r.findings).toHaveLength(1);
  });
});

describe('strengths are stored as strings', () => {
  it('passes the list a document writer hands over', () => {
    const r = gateNewFieldWrite({ door: 't', source: 'RHP', env: ON, values: { competitiveStrengths: ['Long relationships with our key customers.'] } });
    expect(r.findings).toEqual([]);
  });
});
