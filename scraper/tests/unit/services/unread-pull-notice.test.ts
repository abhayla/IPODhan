/**
 * Requirement 1.9 safety net (row E-notice-wording-missed). The only real BSE pull notes we hold are the recorded
 * answers 7794, 7698 and 7799; every other wording below is CONSTRUCTED (review 20261229-R-E-live-job-dates-status-4,
 * W6 and W7, and ordinary IPO boilerplate).
 */
import { describe, it, expect, vi } from 'vitest';
import { classifyWithdrawalText } from '../../../src/scrapers/bse-api-scraper.js';
import { reportUnreadBseNotice, reportUnreadNotice, unreadPullSentences, type UnreadNoticeDeps } from '../../../src/services/unread-pull-notice.js';

vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe('plain lead-ins are understood', () => {
  it.each([
    'Kindly note that the issue has been withdrawn',
    'Please note that the issue has been withdrawn',
    'The company has informed that the issue has been withdrawn',
    'Company has informed the Exchange that the issue has been withdrawn',
    'Due to market conditions, the issue has been withdrawn',
    'Notice: the issue has been withdrawn',
    'Public Notice for withdrawal of issue',
    'The SME IPO has been withdrawn',
  ])('%s', (note) => expect(classifyWithdrawalText(note)).toBe('WITHDRAWN'));

  it('postponed too', () =>
    expect(classifyWithdrawalText('Due to unforeseen circumstances, the issue has been postponed')).toBe('POSTPONED'));
});

describe('a conditional sentence changes nothing', () => {
  it.each([
    'The issue is withdrawn, if minimum subscription fails',
    'The issue is withdrawn only if the minimum subscription is not received',
    'The issue withdrawn bids are void',
    'IPO withdrawn applications will be refunded',
    'Kindly note that in case the issue is withdrawn, money is refunded',
    'Due to market conditions, if the issue is withdrawn, money is refunded',
  ])('%s', (note) => expect(classifyWithdrawalText(note)).toBeNull());
});

describe('unreadPullSentences', () => {
  it.each([
    'The issue has been cancelled',
    'The IPO of Alpha Ltd. stands called off',
    'Company has decided not to open the issue and it is deferred',
    'The board has decided to withdraw the public issue',
    'The issue of bonus shares by XYZ Limited has been postponed',
  ])('names it: %s', (note) => expect(unreadPullSentences([note])).toHaveLength(1));

  it.each([
    'Withdrawal of bids by retail investors is permitted until the issue closing date',
    'Retail investors can withdraw their bids during the issue period',
    'QIB bidders are not allowed to withdraw or lower the size of their application in the offer',
    'Bids once cancelled cannot be reinstated in the issue',
    'In case the issue is withdrawn, application money will be refunded',
    'The company reserves the right to withdraw the issue',
    'The issue may be postponed by the company',
    'Applicants must attach a cancelled cheque with the issue form',
    'Sponsor Bank: HDFC Bank Limited',
    'Issue Period 1 May 2026 to 4 May 2026',
  ])('silent: %s', (note) => expect(unreadPullSentences([note])).toEqual([]));
});

describe('reportUnreadNotice', () => {
  const setup = (sent = true) => {
    const claimed = new Set<string>();
    const send = vi.fn().mockResolvedValue({ sent, reason: sent ? undefined : 'HTTP 500' });
    const deps: UnreadNoticeDeps = {
      env: 'staging',
      isClaimed: async (k) => claimed.has(k),
      claim: async (k) => void claimed.add(k),
      send,
    };
    return { deps, send };
  };
  const input = { companyName: 'Alpha Limited', source: 'BSE' as const, texts: ['The issue has been cancelled', null] };

  it('sends one alert, once', async () => {
    const { deps, send } = setup();
    expect(await reportUnreadNotice(input, deps)).toBe(true);
    expect(await reportUnreadNotice(input, deps)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe('P1');
    expect(send.mock.calls[0][2].body).toContain('The issue has been cancelled');
  });

  it('a failed send is retried on the next wake', async () => {
    const { deps, send } = setup(false);
    await reportUnreadNotice(input, deps);
    await reportUnreadNotice(input, deps);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('an ordinary notice sends nothing', async () => {
    const { deps, send } = setup();
    expect(await reportUnreadNotice({ ...input, texts: ['Sponsor Bank: HDFC Bank Limited'] }, deps)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('never throws', async () => {
    const { deps } = setup();
    deps.isClaimed = async () => {
      throw new Error('redis down');
    };
    expect(await reportUnreadNotice(input, deps)).toBe(false);
  });
});

describe('reportUnreadBseNotice (the data job reads upcoming and open records)', () => {
  const detail = { ScripName: 'Alpha Limited', Notes: 'The issue has been cancelled', Remarks: '', Public_Notices: '' };
  it.each([
    ['UPCOMING', 1],
    ['OPEN', 1],
    ['CLOSED', 0],
    ['WITHDRAWN', 0],
  ])('%s -> %i alert', async (status, calls) => {
    const send = vi.fn().mockResolvedValue({ sent: true });
    await reportUnreadBseNotice({ companyName: 'Alpha Limited', status }, detail, {
      env: 'staging', isClaimed: async () => false, claim: async () => {}, send,
    });
    expect(send).toHaveBeenCalledTimes(calls);
  });
});

describe('wordings the tester of PR 2439 found (made up)', () => {
  it.each([
    ['Kindly note that the issue has been postponed', 'POSTPONED'],
    ['The Company has decided to withdraw the issue.', 'WITHDRAWN'],
    ['The company has decided to postpone the IPO due to market conditions', 'POSTPONED'],
    ['The issue has now been postponed.', 'POSTPONED'],
    ['Bidding opened on Monday. Subsequently, the IPO stands withdrawn.', null],
    ['Bidding opened on Monday. The IPO stands withdrawn.', 'WITHDRAWN'],
    ['The above issue has been postponed.', 'POSTPONED'],
    ['The Company has decided to withdraw the issue of bonus shares', null],
  ])('%s -> %s', (note, status) => expect(classifyWithdrawalText(note)).toBe(status));

  it.each([
    'The issue is withdrawn, if minimum subscription is not received.',
    'If the minimum subscription is not received. The issue is withdrawn in such cases.',
  ])('a condition: no status, one alert: %s', (note) => {
    expect(classifyWithdrawalText(note)).toBeNull();
    expect(unreadPullSentences([note])).toHaveLength(1);
  });
});

describe('every conditional wording of cases_from_tester changes no status and alerts once', () => {
  it.each([
    'The issue is withdrawn, if minimum subscription is not received.',
    'If the minimum subscription is not received. The issue is withdrawn in such cases.',
    'When the minimum subscription is not received. The issue is withdrawn in such cases.',
    'The issue is withdrawn only if the minimum subscription is not received.',
    'The issue is withdrawn when minimum subscription is not received.',
    'The issue stands withdrawn when minimum subscription is not received.',
    'The issue is withdrawn subject to approval of the exchange.',
    'The issue is withdrawn, subject to approval of the exchange.',
    'The issue has been withdrawn by the company subject to approval of the exchange.',
    'The issue is withdrawn provided that no bids are received.',
    'The issue is withdrawn, provided that no bids are received.',
    'The issue is withdrawn, unless extended.',
    'The issue stands withdrawn in case minimum subscription is not received.',
    'The issue is postponed, if required.',
    'The issue is postponed where the exchange so directs.',
    'Kindly note that the issue is withdrawn if minimum subscription is not received.',
    'The issue of Alpha Ltd. has been withdrawn subject to SEBI approval.',
  ])('%s', (note) => {
    expect(classifyWithdrawalText(note, ['Alpha Limited'])).toBeNull();
    expect(unreadPullSentences([note])).toHaveLength(1);
  });

  it.each([
    ['The issue has been withdrawn. Refunds are subject to bank processing.', 'WITHDRAWN'],
    ['The issue has been withdrawn as per information provided by the company.', 'WITHDRAWN'],
    ['Due to market conditions, the issue has been postponed. New dates will be announced when decided.', 'POSTPONED'],
  ])('a condition elsewhere or no condition: %s', (note, status) => expect(classifyWithdrawalText(note)).toBe(status));
});

describe('only a known ending after "withdrawn" / "postponed" states the pull (review of PR 2450, constructed)', () => {
  it.each([
    'Kindly note that the issue is withdrawn once minimum subscription fails',
    'Notice: the issue is withdrawn on non-receipt of minimum subscription',
    'The issue is withdrawn once minimum subscription fails.',
    'The issue stands withdrawn upon failure to receive minimum subscription.',
    'The issue is withdrawn after the board so decides.',
    'The issue is withdrawn where minimum subscription is not received.',
    'The issue is withdrawn should minimum subscription fail.',
    'The issue is withdrawn on receipt of a direction.',
    'The issue is postponed until approval is received.',
    'The issue is withdrawn by the company once minimum subscription fails.',
    'The issue is withdrawn and all money refunded once minimum subscription fails.',
    'The issue is withdrawn and applications stand cancelled after the minimum is missed.',
    'The issue is withdrawn due to the rule that applies on failure of minimum subscription.',
    'The issue is withdrawn in the absence of minimum subscription.',
    'The issue is withdrawn failing minimum subscription.',
    'Due to any shortfall, the issue is withdrawn upon the closing date.',
    'The issue is withdrawn due to any failure upon which the board so decides.',
    'The issue is withdrawn as per regulation 45 on non-receipt of minimum subscription.',
  ])('not understood: no status, one alert: %s', (note) => {
    expect(classifyWithdrawalText(note)).toBeNull();
    expect(unreadPullSentences([note])).toHaveLength(1);
  });

  it.each([
    ['The issue has been withdrawn and applicants should contact the registrar', 'WITHDRAWN'],
    ['The issue has been withdrawn and all bids shall be cancelled.', 'WITHDRAWN'],
    ['The issue has been postponed and new dates will be announced when finalised.', 'POSTPONED'],
    ['The issue has been withdrawn due to market conditions.', 'WITHDRAWN'],
    ['The issue has been withdrawn by the company.', 'WITHDRAWN'],
    ['The issue has been postponed until further notice.', 'POSTPONED'],
    ['The issue has been withdrawn with effect from 5 May 2026.', 'WITHDRAWN'],
    ['The issue has been withdrawn w.e.f. May 5, 2026', 'WITHDRAWN'],
    ['The issue has been postponed on 5 May and withdrawn', 'POSTPONED'],
    ['The issue has been withdrawn on account of low demand', 'WITHDRAWN'],
  ])('%s -> %s', (note, status) => expect(classifyWithdrawalText(note)).toBe(status));
});
