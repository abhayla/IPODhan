/**
 * Requirement 1.9 safety net (row E-notice-wording-missed). The only real BSE pull notes we hold are the recorded
 * answers 7794, 7698 and 7799; every other wording below is CONSTRUCTED (review 20261229-R-E-live-job-dates-status-4,
 * W6 and W7, and ordinary IPO boilerplate).
 */
import { describe, it, expect, vi } from 'vitest';
import { classifyWithdrawalText } from '../../../src/scrapers/bse-api-scraper.js';
import { reportUnreadBseNotice, reportUnreadNotice, unreadPullNotes, type UnreadNoticeDeps } from '../../../src/services/unread-pull-notice.js';

vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const OWN = ['Alpha Limited'];

/** [sentence, record name, status]: every listed sentence, with and without its lead-ins. */
const LISTED: [string, string][] = [
  ['As informed by company the issues has been postponed', 'POSTPONED'],
  ['As informed by company the issue has been withdrawn', 'WITHDRAWN'],
  ['As informed by company mentioned issue of Alpha Limited has been postponed', 'POSTPONED'],
  ['As informed by company issue of Alpha Ltd has been withdrawn', 'WITHDRAWN'],
  ['The issue has been withdrawn', 'WITHDRAWN'],
  ['The public issue has been postponed', 'POSTPONED'],
  ['The IPO stands withdrawn', 'WITHDRAWN'],
  ['The issue is postponed', 'POSTPONED'],
  ['The issue has been withdrawn by the company', 'WITHDRAWN'],
  ['The issue of Alpha Ltd. has been withdrawn', 'WITHDRAWN'],
  ['Kindly note that the issue has been withdrawn', 'WITHDRAWN'],
  ['Please note that, the issue has been postponed', 'POSTPONED'],
  ['Due to market conditions, the issue has been postponed', 'POSTPONED'],
];

describe('a listed sentence, as the whole note, states the status', () => {
  it.each(LISTED)('%s', (note, status) => {
    expect(classifyWithdrawalText(note, OWN)).toBe(status);
    expect(classifyWithdrawalText(`  ${note.toUpperCase().replace(/ /g, '  ')}. `, OWN)).toBe(status);
    expect(unreadPullNotes([note], OWN)).toEqual([]);
  });

  it.each(LISTED)('with words before or after it: no status, one alert: %s', (note) => {
    for (const changed of [`If the minimum is missed, ${note}`, `${note} if the minimum is missed`, `${note}. Refunds follow.`, `${note}!`]) {
      expect(classifyWithdrawalText(changed, OWN)).toBeNull();
      expect(unreadPullNotes([changed], OWN)).toHaveLength(1);
    }
  });
});

describe('a conditional or unclear note changes no status and alerts', () => {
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
    'When minimum subscription is not received. The issue is withdrawn.',
    'Subject to minimum subscription. The issue is withdrawn.',
    'Once minimum subscription fails; the issue is withdrawn.',
    'Upon failure to receive subscription. The issue is withdrawn.',
    'Provided that no bids are received; notice: the issue is withdrawn.',
    'Subject to minimum subscription. Kindly note that the issue is withdrawn.',
    'When minimum subscription is not received; kindly note that the issue is withdrawn.',
    'Kindly note that the issue is withdrawn by the company at any time before allotment',
    'Kindly note that the issue is withdrawn by the company without minimum subscription',
    'Kindly note that the issue is withdrawn by the company until minimum subscription is received',
    'Due to any force majeure event, the issue is withdrawn',
    'The issue is withdrawn, if minimum subscription fails',
    'The issue is withdrawn only if the minimum subscription is not received',
    'Kindly note that in case the issue is withdrawn, money is refunded',
    'Due to market conditions, if the issue is withdrawn, money is refunded',
    'In case the issue is withdrawn, application money will be refunded',
    'The company reserves the right to withdraw the issue',
    'The issue may be postponed by the company',
    'The issue has been cancelled',
    'The IPO of Alpha Ltd. stands called off',
    'Company has decided not to open the issue and it is deferred',
    'The board has decided to withdraw the public issue',
    'The Company has decided to withdraw the issue.',
    'Public Notice for withdrawal of issue',
    'The issue opens on Monday. It has been postponed.',
    'Postponed',
    'The issue has been withdrawn. Refunds are subject to bank processing.',
    'The issue has been withdrawn due to market conditions.',
    'The issue has been postponed until further notice.',
  ])('%s', (note) => {
    expect(classifyWithdrawalText(note, OWN)).toBeNull();
    expect(unreadPullNotes([note], OWN)).toHaveLength(1);
  });
});

describe('a note that seems to name another company: no status, still an alert', () => {
  it.each([
    'As informed by company mentioned issue of Dhanwel Hybrid Seeds Limited has been postponed',
    'The issue of XYZ Limited has been withdrawn',
    'The IPO of Beta Infra Ltd. stands called off',
    // Review 3 of PR 2450: this company's own pull, worded so that a name rule read it as another's.
    'The issue of equity shares of Alpha Limited has been withdrawn',
    'The IPO of M/s Alpha Limited has been withdrawn',
    'The company has withdrawn application for the issue',
  ])('%s', (note) => {
    expect(classifyWithdrawalText(note, OWN)).toBeNull();
    expect(unreadPullNotes([note], OWN)).toHaveLength(1);
  });

  it('hints at the other company, and sends the same text once', async () => {
    const claimed = new Set<string>();
    const send = vi.fn().mockResolvedValue({ sent: true });
    const deps: UnreadNoticeDeps = { env: 'staging', isClaimed: async (k) => claimed.has(k), claim: async (k) => void claimed.add(k), send };
    const input = { companyName: 'Alpha Limited', source: 'BSE' as const, texts: ['The issue of XYZ Limited has been withdrawn'] };
    expect(await reportUnreadNotice(input, deps)).toBe(true);
    expect(await reportUnreadNotice({ ...input, companyName: 'Alpha Ltd' }, deps)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][2].body).toContain('seems to name another company');
  });

  it('gives no hint when the phrase holds this company name', async () => {
    const send = vi.fn().mockResolvedValue({ sent: true });
    await reportUnreadNotice(
      { companyName: 'Alpha Limited', source: 'BSE', texts: ['The issue of equity shares of Alpha Limited has been withdrawn'] },
      { env: 'staging', isClaimed: async () => false, claim: async () => {}, send },
    );
    expect(send.mock.calls[0][2].body).not.toContain('another company');
  });
});

describe('no exceptions: any stem of a pull in a note that is not listed alerts and changes nothing', () => {
  it.each([
    // The tester's silent notes on PR 2450 head dba7620d.
    'The issue has been called-off',
    'The company has decided to withdraw.',
    'Bidding has been postponed until further notice',
    'The listing has been cancelled by the company',
    'Due to withdrawal, all applications are cancelled',
    'The Board has decided not to proceed and to withdraw the DRHP',
    'Bidding is suspended',
    'The company has scrapped its plan',
    'It was called off',
    'The launch is deferred',
    // Bid and money wording alerts too: one glance, never a missed notice.
    'Withdrawal of application for the public issue',
    'The company withdrew the application for the issue',
    'Withdrawal of bids by retail investors is permitted until the issue closing date',
    'Applicants must attach a cancelled cheque with the issue form',
  ])('%s', (note) => {
    expect(classifyWithdrawalText(note, OWN)).toBeNull();
    expect(unreadPullNotes([note], OWN)).toHaveLength(1);
  });

  it.each(['Sponsor Bank: HDFC Bank Limited', 'Issue Period 1 May 2026 to 4 May 2026'])('no stem, no alert: %s', (note) =>
    expect(unreadPullNotes([note], OWN)).toEqual([]),
  );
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

  it('quotes the note and says what it may mean', async () => {
    const { deps, send } = setup();
    await reportUnreadNotice({ ...input, texts: ['The issue is withdrawn or postponed if required.'] }, deps);
    expect(send.mock.calls[0][2].body).toContain('"The issue is withdrawn or postponed if required."');
    expect(send.mock.calls[0][2].body).toContain('WITHDRAWN or POSTPONED');
  });

  it('one alert per distinct note, never again for the same wording', async () => {
    const { deps, send } = setup();
    const texts = ['The issue has been cancelled', 'THE ISSUE  HAS BEEN CANCELLED.', 'The issue may be postponed'];
    await reportUnreadNotice({ ...input, texts }, deps);
    await reportUnreadNotice({ ...input, texts: ['the issue has been cancelled.'] }, deps);
    expect(send).toHaveBeenCalledTimes(2);
  });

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
    [undefined, 1], // a record without dates carries no status
  ])('%s -> %i alert', async (status, calls) => {
    const send = vi.fn().mockResolvedValue({ sent: true });
    await reportUnreadBseNotice({ companyName: 'Alpha Limited', status }, detail, {
      env: 'staging', isClaimed: async () => false, claim: async () => {}, send,
    });
    expect(send).toHaveBeenCalledTimes(calls);
  });
});

