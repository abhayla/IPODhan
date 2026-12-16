import { describe, it, expect } from 'vitest';
import { buildIpoEvents, renderIcs, nextDay, type IpoCalendarInput } from '@/lib/calendar/ipo-ics';

const base: IpoCalendarInput = {
  slug: 'acme-ltd',
  companyName: 'Acme, Ltd',
  status: 'UPCOMING',
  openDate: '2026-12-18',
  closeDate: '2026-12-22',
  allotmentDate: '2026-12-23',
  refundDate: '2026-12-24',
  creditOfSharesDate: '2026-12-24',
  listingDate: '2026-12-26',
  upiCutoffTime: '5:00 PM on last day',
};

describe('IPO calendar feed', () => {
  it('builds one event per stored date with stable UIDs', () => {
    const ev = buildIpoEvents(base);
    expect(ev.map((e) => e.uid)).toEqual([
      'acme-ltd-open@ipodhan.com',
      'acme-ltd-close@ipodhan.com',
      'acme-ltd-allotment@ipodhan.com',
      'acme-ltd-refund@ipodhan.com',
      'acme-ltd-credit@ipodhan.com',
      'acme-ltd-listing@ipodhan.com',
    ]);
    expect(ev[1].description).toContain('5:00 PM on last day');
  });

  it('skips blank dates and emits nothing for terminal IPOs', () => {
    const ev = buildIpoEvents({ ...base, allotmentDate: null, listingDate: undefined, refundDate: null, creditOfSharesDate: null });
    expect(ev.filter((e) => !e.cancelled).map((e) => e.day)).toEqual(['20261218', '20261222']);
    expect(ev.filter((e) => e.cancelled).map((e) => e.uid)).toEqual([
      'acme-ltd-allotment@ipodhan.com',
      'acme-ltd-refund@ipodhan.com',
      'acme-ltd-credit@ipodhan.com',
      'acme-ltd-listing@ipodhan.com',
    ]);
    expect(buildIpoEvents({ ...base, status: 'WITHDRAWN' }).every((e) => e.cancelled)).toBe(true);
  });

  it('moves the event, not the UID, when a date changes', () => {
    const a = buildIpoEvents(base)[0];
    const b = buildIpoEvents({ ...base, openDate: '2026-12-19' })[0];
    expect(b.uid).toBe(a.uid);
    expect(b.day).toBe('20261219');
  });

  it('reads a Date as the IST day', () => {
    const ev = buildIpoEvents({ ...base, openDate: new Date('2026-12-17T19:00:00Z') });
    expect(ev[0].day).toBe('20261218');
  });

  it('renders valid all-day VEVENTs with CRLF, escaping and exclusive end', () => {
    const out = renderIcs(buildIpoEvents(base), { companyName: base.companyName, url: 'https://ipodhan.com/ipos/acme-ltd', now: new Date('2026-12-16T00:00:00Z') });
    expect(out.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(out.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(out).toContain('DTSTART;VALUE=DATE:20261218\r\nDTEND;VALUE=DATE:20261219');
    expect(out).toContain('X-WR-CALNAME:Acme\\, Ltd IPO');
    expect(out.match(/BEGIN:VEVENT/g)).toHaveLength(6);
    for (const line of out.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });

  it('escapes semicolons, commas and backslashes in text', () => {
    const ev = buildIpoEvents({ ...base, companyName: 'A;B, C\\D', upiCutoffTime: '5 PM; last day' });
    const out = renderIcs(ev, { companyName: 'A;B', url: 'https://ipodhan.com/ipos/x' });
    expect(out).toContain('SUMMARY:A\\;B\\, C\\\\D IPO opens');
    expect(out).toContain('5 PM\\; last day');
  });

  it('sends a withdrawn IPO as six CANCELLED events so subscribed copies are dropped', () => {
    const out = renderIcs(buildIpoEvents({ ...base, status: 'WITHDRAWN' }, new Date('2026-12-16T00:00:00Z')), { companyName: 'Acme', url: 'https://ipodhan.com/ipos/acme-ltd' });
    expect(out.match(/BEGIN:VEVENT/g)).toHaveLength(6);
    expect(out.match(/STATUS:CANCELLED/g)).toHaveLength(6);
    expect(out).toContain('DTSTART;VALUE=DATE:20261216');
    expect(out.endsWith('END:VCALENDAR\r\n')).toBe(true);
  });

  it('rolls the end day over month and year', () => {
    expect(nextDay('20261231')).toBe('20270101');
    expect(nextDay('20260228')).toBe('20260301');
  });

  it('has no GMP or advice wording', () => {
    const t = JSON.stringify(buildIpoEvents(base)).toLowerCase();
    for (const w of ['gmp', 'apply', 'avoid', 'recommend']) expect(t).not.toContain(w);
  });
});
