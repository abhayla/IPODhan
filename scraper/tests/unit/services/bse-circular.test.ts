import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { isIssuePullSubject, noticesAbout, parseNoticeFeed, readCircular, type BseNotice } from '../../../src/services/bse-circular-decision.js';
import { noticePdfText, runBseCircularCheck, type CircularIpo, type CircularStepDeps, type LastRead } from '../../../src/services/bse-circular-step.js';

// Saved from www.bseindia.com on 30 Dec 2026, unchanged.
const fixture = (name: string) => readFileSync(join(__dirname, '../../fixtures/bse-circulars', name));

const UTAZZO = { companyName: 'Utazzo Services Limited', openDate: '2026-12-28', closeDate: '2026-12-30' };
const LEAPFROG = { companyName: 'Leapfrog Engineering Services Limited', openDate: '2026-04-23', closeDate: '2026-04-27' };
const UTAZZO_TITLE = 'Postponement of the SME IPO of Utazzo Services Pvt. Ltd';
const LEAPFROG_TITLE = 'Postponement of issue opening of Leapfrog Engineering Services\nLimited - SME IPO';
const noticeUrl = (id: string) => `https://www.bseindia.com/downloads/UploadDocs/Notices/${id}/${id}.pdf`;
const feed = (...items: Array<[string, string]>) =>
  `<rss><channel>${items.map(([id, title]) => `<item><title>${title}</title><link>${noticeUrl(id)}</link></item>`).join('')}</channel></rss>`;

let utazzo = '';
let leapfrog = '';
beforeAll(async () => {
  utazzo = await noticePdfText(fixture('20261224-47.pdf'));
  leapfrog = await noticePdfText(fixture('20260422-38.pdf'));
});

describe('readCircular on the real BSE circulars', () => {
  it('reads Utazzo 20261224-47 and Leapfrog 20260422-38 as postponed', () => {
    expect(readCircular(UTAZZO_TITLE, utazzo, UTAZZO)).toEqual({ kind: 'status', status: 'POSTPONED' });
    expect(readCircular(LEAPFROG_TITLE, leapfrog, LEAPFROG)).toEqual({ kind: 'status', status: 'POSTPONED' });
  });

  it('states nothing for another company', () => {
    expect(readCircular(UTAZZO_TITLE, utazzo, LEAPFROG)).toEqual({ kind: 'other-company' });
  });

  it('states nothing for an attempt with other dates (a relaunch)', () => {
    const later = { ...UTAZZO, openDate: '2027-02-01', closeDate: '2027-02-03' };
    expect(readCircular(UTAZZO_TITLE, utazzo, later).kind).toBe('unread');
  });

  it.each([
    ['a corrected subject', 'Corrigendum to postponement of the SME IPO of Utazzo Services Pvt. Ltd', (t: string) => t],
    ['a taken-back notice', UTAZZO_TITLE, (t: string) => t.replace('Market participants may please note', 'The postponement stands withdrawn. Market participants may please note')],
    ['unknown wording', UTAZZO_TITLE, (t: string) => t.replace('has decided to postpone', 'may postpone')],
    ['a condition on the sentence', UTAZZO_TITLE, (t: string) => t.replace('On the basis of', 'Subject to approval, on the basis of')],
    ['no body', UTAZZO_TITLE, () => ''],
    ['a later condition', UTAZZO_TITLE, (t: string) => t.replace('Market participants', 'The above applies only if approval is not received. Market participants')],
    ['a later negation', UTAZZO_TITLE, (t: string) => t.replace('Market participants', 'However the Issue will now open as scheduled. Market participants')],
    ['a sentence after the closing line', UTAZZO_TITLE, (t: string) => t.replace('note the same.', 'note the same. The Issue will now open as scheduled.')],
  ])('leaves %s to the admin', (_, title, change) => {
    expect(readCircular(title, change(utazzo), UTAZZO).kind).toBe('unread');
  });
});

describe('the feed', () => {
  it('reads every notice of the saved day and none of them is about Utazzo', () => {
    const notices = parseNoticeFeed(fixture('notices-feed-2026-12-29.xml').toString('utf8'));
    expect(notices).toHaveLength(55);
    expect(noticesAbout(notices, UTAZZO.companyName)).toEqual([]);
    expect(notices.filter((n) => isIssuePullSubject(n.title))).toEqual([]);
  });

  it('drops a link that is not a BSE notice file, and puts the newest notice first', () => {
    const xml = feed(['20261224-9', UTAZZO_TITLE], ['20261224-47', UTAZZO_TITLE]).replace('</channel>', `<item><title>${UTAZZO_TITLE}</title><link>https://example.com/x.pdf</link></item></channel>`);
    expect(noticesAbout(parseNoticeFeed(xml), UTAZZO.companyName).map((n) => n.id)).toEqual(['20261224-47', '20261224-9']);
  });
});

describe('runBseCircularCheck', () => {
  const ipo = (over: Partial<CircularIpo> = {}): CircularIpo => ({ id: 'u1', ...UTAZZO, status: 'UPCOMING', symbol: null, ...over });
  function deps(targets: CircularIpo[], xml: string, over: Partial<CircularStepDeps> = {}) {
    const claimed = new Set<string>();
    return {
      loadTargets: async () => targets,
      fetchFeed: async () => xml,
      fetchNoticeText: vi.fn(async (_: BseNotice) => utazzo),
      writeStatus: vi.fn(async () => 'updated' as const),
      alertUnwritten: vi.fn(async () => {}),
      env: 'test',
      autoPostpone: true,
      loadLastRead: async (): Promise<LastRead | null> => null,
      saveLastRead: vi.fn(async (_: LastRead) => {}),
      isClaimed: async (k: string) => claimed.has(k),
      claim: async (k: string) => void claimed.add(k),
      send: vi.fn(async () => ({ sent: true }) as never),
      ...over,
    };
  }

  it.each(['mainboard', 'SME'])('writes POSTPONED for a %s IPO named by the circular, and only for it', async () => {
    const d = deps([ipo(), ipo({ id: 'other', companyName: 'Other Foods Limited' })], feed(['20261224-47', UTAZZO_TITLE]));
    const summary = await runBseCircularCheck(d, '2026-12-24');
    expect(summary).toMatchObject({ written: [UTAZZO.companyName], alerted: [], success: true });
    expect(d.writeStatus).toHaveBeenCalledTimes(1);
    expect(d.writeStatus.mock.calls[0]).toMatchObject(['BSE', { status: 'POSTPONED', companyName: UTAZZO.companyName }, 'u1']);
  });

  it('reads no file and writes nothing for an IPO no notice names (NSE SME)', async () => {
    const d = deps([ipo({ companyName: 'Some NSE Sme Limited' })], feed(['20261224-47', UTAZZO_TITLE]));
    await runBseCircularCheck(d, '2026-12-24');
    expect(d.fetchNoticeText).not.toHaveBeenCalled();
    expect(d.writeStatus).not.toHaveBeenCalled();
  });

  it('lets a newer unread notice stop an older postponement, and alerts once', async () => {
    const d = deps([ipo()], feed(['20261224-47', UTAZZO_TITLE], ['20261224-50', 'Revised dates of the SME IPO of Utazzo Services Ltd']));
    await runBseCircularCheck(d, '2026-12-24');
    await runBseCircularCheck(d, '2026-12-24');
    expect(d.writeStatus).not.toHaveBeenCalled();
    expect(d.send).toHaveBeenCalledTimes(1);
  });

  it('is not hidden by a newer circular of a company whose name contains this one', async () => {
    const d = deps([ipo()], feed(['20261224-47', UTAZZO_TITLE], ['20261224-50', 'Postponement of the SME IPO of New Utazzo Services Ltd']));
    const summary = await runBseCircularCheck(d, '2026-12-24');
    expect(summary).toMatchObject({ written: [UTAZZO.companyName], alerted: [] });
  });

  it.each([
    'SME IPO of Utazzo Services Limited to open as per original schedule',
    'Update on the SME IPO of Utazzo Services Limited',
    'Clarification regarding SME IPO of Utazzo Services Limited',
  ])('lets a newer "%s" stop the postponement and alerts', async (title) => {
    const d = deps([ipo()], feed(['20261224-47', UTAZZO_TITLE], ['20261224-50', title]));
    const summary = await runBseCircularCheck(d, '2026-12-24');
    expect(d.writeStatus).not.toHaveBeenCalled();
    expect(summary.alerted).toEqual([UTAZZO.companyName]);
  });

  it.each(['stands withdrawn', '- Cancelled', '- Corrigendum', '- Revised Schedule', 'stands withdrawn by BSE Limited', '- Revised Schedule - BSE Limited', 'and Foo Ltd', 'formerly known as Foo Ltd', 'qzv marlin teapot', 'qzv marlin Ltd', '. 7', '- SME IPO'])('treats "<postponement> %s" as this company\'s own unread notice, alone or newer', async (tail) => {
    const title = `${UTAZZO_TITLE} ${tail}`;
    for (const xml of [feed(['20261224-50', title]), feed(['20261224-47', UTAZZO_TITLE], ['20261224-50', title])]) {
      const d = deps([ipo()], xml);
      const summary = await runBseCircularCheck(d, '2026-12-24');
      expect(d.writeStatus).not.toHaveBeenCalled();
      expect(summary.alerted).toEqual([UTAZZO.companyName]);
    }
  });

  it('names the older postponement circular in the alert a newer notice causes', async () => {
    const d = deps([ipo()], feed(['20261224-47', UTAZZO_TITLE], ['20261224-50', 'Bidding terminals for Utazzo Services Limited, update']));
    await runBseCircularCheck(d, '2026-12-24');
    const body = (d.send.mock.calls as unknown as Array<[string, string, { body: string }]>)[0][2].body;
    expect(body).toContain('BSE circular 20261224-50');
    expect(body).toContain(`earlier circular 20261224-47 announces the postponement: "${UTAZZO_TITLE}"`);
  });

  // Coordinator ruling 30 Dec 12:26: nothing may switch the automatic Postponed on by itself.
  it('no setting or path in the scraper can write a status from a circular', () => {
    const src = join(__dirname, '../../../src');
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
    const mentions = (word: string) => files.flatMap((f) =>
      readFileSync(join(src, f), 'utf8').split('\n').filter((l) => l.includes(word)).map((l) => `${f}: ${l.trim()}`));
    const step = 'services/bse-circular-step.ts';
    // The only caller is the live job's wiring, and the only value it gives is the literal false: no env, flag or argument.
    expect([...new Set(mentions('runBseCircularCheck').map((m) => m.split(':')[0]))].sort()).toEqual(['scheduler/live-dates-wiring.ts', step]);
    expect(mentions('autoPostpone').filter((m) => !m.startsWith(step))).toEqual(['scheduler/live-dates-wiring.ts: autoPostpone: false,']);
    // Inside the step, the one status write sits after the switched-off guard and nothing assigns the switch.
    const code = readFileSync(join(src, step), 'utf8');
    expect(code.match(/writeStatus\(/g)).toHaveLength(1);
    expect(code.indexOf("verdict.kind !== 'status' || !deps.autoPostpone")).toBeGreaterThan(-1);
    expect(code.indexOf("verdict.kind !== 'status' || !deps.autoPostpone")).toBeLessThan(code.indexOf('deps.writeStatus('));
    expect(code).not.toMatch(/autoPostpone\s*=(?!=)/);
  });

  describe('alert only (the live setting)', () => {
    it.each([
      ['Billionbrains Garage Ventures (Groww)', 'Billionbrains Garage Ventures Limited'],
      ['Pine Labs (Pine Labs One)', 'Pine Labs Limited'],
      ['Rays of Belief Limited- For Profit Social Enterprise', 'Rays of Belief Limited'],
      ['Utazzo Services Ltd. (Utazzo IPO)', 'Utazzo Services Pvt. Ltd'],
      ['Utazzo Services (P) Limited', 'Utazzo Services Pvt. Ltd'],
      ['KRN Limited', 'KRN Ltd'],
    ])('alerts for the stored name "%s"', async (companyName, printed) => {
      const d = deps([ipo({ companyName })], feed(['20261224-47', `Postponement of the SME IPO of ${printed}`]), { autoPostpone: false });
      expect((await runBseCircularCheck(d, '2026-12-24')).alerted).toEqual([companyName]);
    });

    it('does not find a short name inside another word', () => {
      const notices = parseNoticeFeed(feed(['20261224-47', 'Postponement of the SME IPO of Akrnit Limited']));
      expect(noticesAbout(notices, 'KRN Limited', true)).toEqual([]);
    });

    it('alerts once for a postponed public issue that matches no IPO on the site, and writes nothing', async () => {
      const d = deps([ipo()], feed(['20261224-60', 'Withdrawal of Public Issue of Unknown Foods Limited']), { autoPostpone: false });
      expect((await runBseCircularCheck(d, '2026-12-24')).alerted).toEqual(['BSE notice 20261224-60']);
      await runBseCircularCheck(d, '2026-12-24');
      expect(d.send).toHaveBeenCalledTimes(1);
      expect(d.writeStatus).not.toHaveBeenCalled();
    });

    it('keeps the old read mark when the unmatched alert is not sent', async () => {
      const d = deps([ipo()], feed(['20261224-60', 'Postponement of the SME IPO of Unknown Foods Limited']), {
        autoPostpone: false,
        send: vi.fn(async () => ({ sent: false, reason: 'down' }) as never),
      });
      await runBseCircularCheck(d, '2026-12-24');
      expect(d.saveLastRead).not.toHaveBeenCalled();
    });

    it('names an older postponement of unlisted wording when a newer harmless notice causes the alert', async () => {
      const d = deps([ipo()], feed(['20261224-47', 'Postponement of IPO of Utazzo Services Limited'], ['20261224-50', 'Bidding terminals for Utazzo Services Limited']), { autoPostpone: false });
      await runBseCircularCheck(d, '2026-12-24');
      const body = (d.send.mock.calls as unknown as Array<[string, string, { body: string }]>)[0][2].body;
      expect(body).toContain('earlier circular 20261224-47 may postpone or withdraw the issue');
    });

    const run = async (xml: string, over: Partial<CircularIpo> = {}) => {
      const d = deps([ipo(over)], xml, { autoPostpone: false });
      const summary = await runBseCircularCheck(d, '2026-12-24');
      expect(d.writeStatus).not.toHaveBeenCalled();
      return { d, summary };
    };

    it.each([
      UTAZZO_TITLE,
      'Postponement of the SME IPO of Utazzo Services stands withdrawn by BSE Limited',
      'Postponement of the SME IPO of Utazzo Services (P) Ltd',
      'Postponement of the SME IPO of New Utazzo Services Ltd',
    ])('writes nothing and alerts for "%s"', async (title) => {
      expect((await run(feed(['20261224-47', title]))).summary.alerted).toEqual([UTAZZO.companyName]);
    });

    it('says nothing once the page already shows Postponed', async () => {
      expect((await run(feed(['20261224-47', UTAZZO_TITLE]), { status: 'POSTPONED' })).summary.alerted).toEqual([]);
    });
  });

  const timed = (when: string) =>
    feed(['20261224-47', 'Daily Bulletin']).replace('</item>', `<pubDate>${when}</pubDate></item>`);
  const lastRead = Date.parse('2026-12-24T10:00:00Z');
  const after = 'Thu, 24 Dec 2026 10:10:00 GMT';
  const run = async (when: string, day: string, now: number) => {
    const d = deps([ipo()], timed(when), { loadLastRead: async () => ({ at: lastRead, day }) });
    const summary = await runBseCircularCheck(d, '2026-12-24', now);
    return { d, summary };
  };

  it('alerts once when the same day\'s feed no longer holds anything from before the last read', async () => {
    const { d, summary } = await run(after, '20261224', lastRead + 30 * 60_000);
    expect(summary.alerted).toEqual(['BSE notice feed']);
    await runBseCircularCheck(d, '2026-12-24', lastRead + 30 * 60_000);
    expect(d.send).toHaveBeenCalledTimes(1);
  });

  it('does not alert when a new day emptied the feed and the last read is one interval old', async () => {
    const { d } = await run(after, '20261223', lastRead + 30 * 60_000);
    expect(d.send).not.toHaveBeenCalled();
    expect(d.saveLastRead).toHaveBeenCalledWith({ at: lastRead + 30 * 60_000, day: '20261224' });
  });

  it('alerts at a new day when reads were missed', async () => {
    const { summary } = await run(after, '20261223', lastRead + 3 * 3_600_000);
    expect(summary.alerted).toEqual(['BSE notice feed']);
  });

  it('does not alert while the feed still holds a notice from before the last good read', async () => {
    const { d } = await run('Thu, 24 Dec 2026 09:00:00 GMT', '20261224', lastRead + 3 * 3_600_000);
    expect(d.send).not.toHaveBeenCalled();
  });

  it('keeps the old read mark when a notice file fails', async () => {
    const d = deps([ipo()], feed(['20261224-47', UTAZZO_TITLE]), { fetchNoticeText: vi.fn(async () => Promise.reject(new Error('HTTP 403'))) });
    await runBseCircularCheck(d, '2026-12-24');
    expect(d.saveLastRead).not.toHaveBeenCalled();
  });

  it('does not write again once the page says postponed', async () => {
    const d = deps([ipo({ status: 'POSTPONED' })], feed(['20261224-47', UTAZZO_TITLE]));
    await runBseCircularCheck(d, '2026-12-24');
    expect(d.writeStatus).not.toHaveBeenCalled();
  });

  it('tells the admin when the write stored nothing', async () => {
    const d = deps([ipo()], feed(['20261224-47', UTAZZO_TITLE]), { writeStatus: vi.fn(async () => 'skipped' as const) });
    await runBseCircularCheck(d, '2026-12-24');
    expect(d.alertUnwritten).toHaveBeenCalledWith(expect.objectContaining({ ipoId: 'u1', status: 'POSTPONED', outcome: 'skipped' }));
  });

  it('fails loudly on a refused notice file and on a feed with no notice', async () => {
    const d = deps([ipo()], feed(['20261224-47', UTAZZO_TITLE]), { fetchNoticeText: vi.fn(async () => Promise.reject(new Error('HTTP 403'))) });
    expect(await runBseCircularCheck(d, '2026-12-24')).toMatchObject({ success: false, errors: [expect.stringContaining('HTTP 403')] });
    await expect(runBseCircularCheck(deps([ipo()], '<html/>'), '2026-12-24')).rejects.toThrow('no readable notice');
  });
});
