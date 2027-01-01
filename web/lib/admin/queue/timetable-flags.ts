/**
 * Requirement 4.3: a stored date in the right order but outside the SEBI T+3 timetable. It only flags:
 * nothing is refused or rewritten, and the item leaves the queue when the stored date is put right.
 */
import { validateFieldRules, type RegulatoryLimitRow, type TimetableHolidays } from '@ipodhan/shared/write-path';
import { isoDay } from '@ipodhan/shared/utils/company-identity-fold';
import { editorHref, FAILED_VALIDATION, type QueueItem } from './queue-order';

export interface HolidayRow {
  date: string;
  type: string;
}

/** Open, upcoming and closed within this many days are the IPOs still worth putting right. */
const RECENT_DAYS = 7;
const FIELDS: Readonly<Record<string, { tableName: string; fieldName: string }>> = {
  ALLOTMENT_NOT_TN: { tableName: 'ipos', fieldName: 'allotmentDate' },
  REFUND_NOT_TN: { tableName: 'ipo_details', fieldName: 'initiationOfRefundsDate' },
  CREDIT_NOT_TN: { tableName: 'ipo_details', fieldName: 'creditOfSharesDate' },
  LISTING_NOT_TN: { tableName: 'ipos', fieldName: 'listingDate' },
};

function holidaysOf(rows: readonly HolidayRow[]): TimetableHolidays {
  const trading = rows.filter((r) => r.type === 'TRADING').map((r) => r.date.slice(0, 10));
  return {
    exchange: new Set(trading),
    all: new Set(rows.map((r) => r.date.slice(0, 10))),
    years: new Set(trading.map((d) => Number(d.slice(0, 4)))),
  };
}

/** True for an IPO whose timetable is still judged. */
export function onTimetableWatch(row: Record<string, unknown>, today: string): boolean {
  if (row.offeringType !== 'IPO') return false;
  if (row.status === 'UPCOMING' || row.status === 'OPEN') return true;
  if (row.status !== 'CLOSED' && row.status !== 'LISTED') return false;
  const close = isoDay(row.closeDate);
  return close !== null && (Date.parse(today) - Date.parse(close)) / 86_400_000 <= RECENT_DAYS;
}

export function timetableItems(
  iposRows: ReadonlyArray<Record<string, unknown>>,
  details: ReadonlyMap<string, Record<string, unknown>>,
  limits: readonly RegulatoryLimitRow[],
  holidayRows: readonly HolidayRow[],
  today: string
): QueueItem[] {
  const holidays = holidaysOf(holidayRows);
  const items: QueueItem[] = [];
  for (const row of iposRows) {
    if (!onTimetableWatch(row, today)) continue;
    const id = String(row.id);
    const slug = String(row.slug);
    const stored = {
      openDate: isoDay(row.openDate),
      closeDate: isoDay(row.closeDate),
      allotmentDate: isoDay(row.allotmentDate),
      refundDate: isoDay(details.get(id)?.initiationOfRefundsDate),
      creditDate: isoDay(details.get(id)?.creditOfSharesDate),
      listingDate: isoDay(row.listingDate),
    };
    const segment = row.segment === 'MAINBOARD' || row.segment === 'SME' ? row.segment : null;
    for (const issue of validateFieldRules(stored, { segment, limits, today, holidays })) {
      const field = FIELDS[issue.code];
      if (!field) continue;
      const value = { allotmentDate: stored.allotmentDate, initiationOfRefundsDate: stored.refundDate, creditOfSharesDate: stored.creditDate, listingDate: stored.listingDate }[field.fieldName];
      items.push({
        id: `flag:${id}:${field.fieldName}`,
        kind: 'flagged',
        ipo: {
          id,
          slug,
          companyName: String(row.companyName ?? slug),
          status: String(row.status),
          openDate: stored.openDate,
          closeDate: stored.closeDate,
          listingDate: stored.listingDate,
        },
        ...field,
        rowKey: '',
        ruleFilter: null,
        reason: FAILED_VALIDATION,
        reasons: [FAILED_VALIDATION],
        messages: [issue.message],
        storedValue: value,
        editorHref: editorHref(slug, field.tableName, field.fieldName, ''),
      });
    }
  }
  return items;
}
