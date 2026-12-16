/**
 * Calendar feed for one IPO (RFC 5545), built only from stored dates.
 *
 * A blank date produces no event, never a guess. A withdrawn or postponed IPO keeps its stored dates, marked
 * cancelled and titled with the state; a feed that would hold no event gets one cancelled placeholder. Events are all-day with a stable UID, so a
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

// Statuses whose stored dates no longer hold. A DELISTED IPO did list, so its dates stay as ordinary events.
const CANCEL_LABELS: Record<string, { label: string; note: string }> = {
  WITHDRAWN: { label: 'Withdrawn', note: 'this IPO is no longer going ahead.' },
  POSTPONED: { label: 'Postponed', note: 'this IPO was postponed; new dates will appear here once announced.' },
};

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
  const cancel = CANCEL_LABELS[(ipo.status || '').toUpperCase()];
  const terminal = Boolean(cancel);
  const spec: Record<(typeof EVENT_KINDS)[number], [DateLike, string, string]> = {
    open: [ipo.openDate, `${name} IPO opens`, 'Subscription opens.'],
    close: [ipo.closeDate, `${name} IPO closes`, `Last day to bid.${closeNote}`],
    allotment: [ipo.allotmentDate, `${name} IPO allotment`, 'Basis of allotment.'],
    refund: [ipo.refundDate, `${name} IPO refunds begin`, 'Initiation of refunds.'],
    credit: [ipo.creditOfSharesDate, `${name} IPO shares credited`, 'Credit of shares to demat accounts.'],
    listing: [ipo.listingDate, `${name} IPO listing`, 'Listing on the exchange.'],
  };
  const today = toDay(now) as string;
  const stateLabel = cancel ? `${cancel.label}: ` : '';
  const events: IpoCalendarEvent[] = [];
  for (const kind of EVENT_KINDS) {
    const [date, summary, description] = spec[kind];
    const day = toDay(date);
    // A blank date sends nothing: leaving an event out of a valid feed already removes it from a subscriber.
    if (!day) continue;
    const uid = `${ipo.slug}-${kind}@ipodhan.com`;
    events.push(
      terminal
        ? { uid, day, summary: `${stateLabel}${summary}`, description: `${stateLabel}${cancel.note} ${description}`, cancelled: true }
        : { uid, day, summary, description },
    );
  }
  if (events.length === 0) {
    // RFC 5545 3.6 needs at least one component. The placeholder is cancelled and its title says why, so an
    // app that ignores STATUS still shows the truth.
    const reason = terminal ? `${stateLabel}${name} IPO` : `${name} IPO: dates not announced yet`;
    events.push({
      uid: `${ipo.slug}-status@ipodhan.com`,
      day: today,
      summary: reason,
      description: cancel ? `${cancel.label}: ${cancel.note}` : 'No dates have been announced yet; they will appear here when they are.',
      cancelled: true,
    });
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
