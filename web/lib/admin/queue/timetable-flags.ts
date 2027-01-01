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

/**
 * Weekday settlement holidays from NSE Clearing's own circulars. `market_holidays` holds trading days
 * only, and a bank holiday moves allotment, refund and listing too. A year with no entry is not judged.
 */
const SETTLEMENT_HOLIDAYS: Readonly<Record<number, readonly string[]>> = {
  // NCL/CMPT/71904 (22 Dec 2025), NCL/CMPT/72278 (12 Jan 2026, adds 15 Jan)
  2026: [
    '01-15', '01-26', '02-19', '03-03', '03-19', '03-26', '03-31', '04-01', '04-03', '04-14',
    '05-01', '05-28', '06-26', '08-26', '09-14', '10-02', '10-20', '11-10', '11-24', '12-25',
  ],
  // NCL/CMPT/78129 (22 Dec 2026)
  2027: [
    '01-26', '02-19', '03-10', '03-22', '03-26', '04-01', '04-07', '04-14', '04-15', '04-19',
    '05-17', '05-20', '06-16', '10-29',
  ],
};

function holidaysOf(rows: readonly HolidayRow[]): TimetableHolidays {
  const trading = rows.filter((r) => r.type === 'TRADING').map((r) => r.date.slice(0, 10));
  const settlement = Object.entries(SETTLEMENT_HOLIDAYS).flatMap(([year, days]) => days.map((d) => `${year}-${d}`));
  return {
    exchange: new Set(trading),
    all: new Set([...rows.map((r) => r.date.slice(0, 10)), ...settlement]),
    years: new Set(trading.map((d) => Number(d.slice(0, 4))).filter((y) => y in SETTLEMENT_HOLIDAYS)),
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
