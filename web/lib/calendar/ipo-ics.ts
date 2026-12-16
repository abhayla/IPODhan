/**
 * Calendar feed for one IPO (RFC 5545), built only from stored dates.
 *
 * A blank date produces no event, never a guess. Events are all-day with a stable UID, so a
 * calendar that re-reads the feed moves an event when its date changes instead of duplicating it.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';

export type DateLike = string | Date | null | undefined;

export interface IpoCalendarInput {
  slug: string;
  companyName: string;
  status: string;
  openDate: DateLike;
  closeDate: DateLike;
  allotmentDate: DateLike;
  refundDate: DateLike;
  creditOfSharesDate: DateLike;
  listingDate: DateLike;
  upiCutoffTime: string | null;
}

export interface IpoCalendarEvent {
  uid: string;
  /** YYYYMMDD */
  day: string;
  summary: string;
  description: string;
  /** Emitted as STATUS:CANCELLED so a calendar that holds an older copy drops it. */
  cancelled?: boolean;
}

const TERMINAL_STATUSES = new Set(['WITHDRAWN', 'DELISTED']);

/** "YYYYMMDD" for a stored date (date-only string, or a Date read as an IST day), else null. */
function toDay(d: DateLike): string | null {
  if (!d) return null;
  const iso = typeof d === 'string' ? d.slice(0, 10) : Number.isNaN(d.getTime()) ? '' : istDayIso(d);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.replace(/-/g, '') : null;
}

export function nextDay(day: string): string {
  const t = Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8)) + 86_400_000;
  const n = new Date(t);
  return `${n.getUTCFullYear()}${String(n.getUTCMonth() + 1).padStart(2, '0')}${String(n.getUTCDate()).padStart(2, '0')}`;
}

const EVENT_KINDS = ['open', 'close', 'allotment', 'refund', 'credit', 'listing'] as const;

export function buildIpoEvents(ipo: IpoCalendarInput, now: Date = new Date()): IpoCalendarEvent[] {
  const name = ipo.companyName;
  const closeNote = ipo.upiCutoffTime ? ` UPI mandate cut-off: ${ipo.upiCutoffTime}.` : '';
  const terminal = TERMINAL_STATUSES.has((ipo.status || '').toUpperCase());
  const spec: Record<(typeof EVENT_KINDS)[number], [DateLike, string, string]> = {
    open: [ipo.openDate, `${name} IPO opens`, 'Subscription opens.'],
    close: [ipo.closeDate, `${name} IPO closes`, `Last day to bid.${closeNote}`],
    allotment: [ipo.allotmentDate, `${name} IPO allotment`, 'Basis of allotment.'],
    refund: [ipo.refundDate, `${name} IPO refunds begin`, 'Initiation of refunds.'],
    credit: [ipo.creditOfSharesDate, `${name} IPO shares credited`, 'Credit of shares to demat accounts.'],
    listing: [ipo.listingDate, `${name} IPO listing`, 'Listing on the exchange.'],
  };
  const today = toDay(now) as string;
  const events: IpoCalendarEvent[] = [];
  for (const kind of EVENT_KINDS) {
    const [date, summary, description] = spec[kind];
    const uid = `${ipo.slug}-${kind}@ipodhan.com`;
    const day = terminal ? null : toDay(date);
    // A kind with no date is sent as a cancelled event: a subscribed calendar removes its older copy,
    // and the feed always holds a component (RFC 5545 3.6).
    events.push(day ? { uid, day, summary, description } : { uid, day: today, summary, description, cancelled: true });
  }
  return events;
}

function esc(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Fold to 75 octets per line (RFC 5545 3.1), continuation lines start with one space. */
function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > (out.length === 0 ? 75 : 74)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export function renderIcs(events: IpoCalendarEvent[], opts: { companyName: string; url: string; now?: Date }): string {
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//IPODhan//IPO calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(`${opts.companyName} IPO`)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT6H',
    'X-PUBLISHED-TTL:PT6H',
  ];
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${e.day}`,
      `DTEND;VALUE=DATE:${nextDay(e.day)}`,
      `SUMMARY:${esc(e.summary)}`,
      `DESCRIPTION:${esc(`${e.description} Details: ${opts.url}`)}`,
      `URL:${opts.url}`,
      'TRANSP:TRANSPARENT',
      ...(e.cancelled ? ['STATUS:CANCELLED'] : []),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
