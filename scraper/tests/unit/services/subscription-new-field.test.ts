import { describe, expect, it } from 'vitest';
import { NEW_FIELD_ENFORCE_FLAG, gateNewFieldWrite } from '@ipodhan/shared/write-path';
import { subscriptionContext, subscriptionRows } from '../../../src/services/subscription-new-field.js';

const ON = { [NEW_FIELD_ENFORCE_FLAG]: 'enforce' };
const snapshot = (qib: number) => ({ qibSubscription: qib, qibSharesBid: 2000, qibSharesOffered: 1000, totalSubscription: 2, totalSharesBid: 4000, sharesOffered: 2000 }) as never;
const run = (qib: number, context = {}) => gateNewFieldWrite({ door: 'createSubscriptionSnapshot', source: 'NSE', env: ON, values: { subscription: subscriptionRows(snapshot(qib)) }, context });

describe('subscription snapshot new-field check', () => {
  it('passes a reading whose times are bids over offered', () => {
    expect(run(2).findings).toEqual([]);
  });

  it('refuses times that are not bids over offered', () => {
    expect(run(20).refused).toEqual(['subscription']);
  });

  it('refuses a figure below the last reading of the same scope only', () => {
    const last = { scope: 'NSE_ONLY', qibSubscription: '3.00' };
    expect(run(2, subscriptionContext(last, 'NSE_ONLY')).findings[0].code).toBe('FIGURE_WENT_DOWN');
    expect(run(2, subscriptionContext(last, 'CONSOLIDATED')).findings).toEqual([]);
  });
});
