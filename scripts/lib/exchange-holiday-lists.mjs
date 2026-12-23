/**
 * The exchanges' own trading-holiday notices, per year: the ONE typed copy in this repo
 * (E-holiday-list-wrong). NSE and BSE trading holidays for the equity segment are one set (F-220).
 *
 * TRADING holidays only. SEBI's issue timetable counts trading days of the exchanges, and every
 * reader of market_holidays (working-day rules, scheduler gates, calendars, the public page) wants
 * trading days. Clearing/settlement holidays are a different list and nothing here reads them.
 *
 * A year is added only from the exchange notices themselves (never a broker or news page), with the
 * notice numbers. A year the exchanges have not published has no entry: callers say "awaited".
 * A later circular that adds or moves a day is added here with its notice number.
 */

/** Both exchanges publish next year's list in December; after this day a missing one is a defect. */
export const NEXT_YEAR_LIST_DUE_MMDD = '12-24';

export const EXCHANGE_HOLIDAY_LISTS = {
  2026: {
    notices: [
      'NSE/CMTR/71775 (12 Dec 2025)',
      'NSE/CMTR/72260 (12 Jan 2026, adds 15 Jan)',
      'BSE 20251212-8 (12 Dec 2025)',
    ],
    holidays: [
      ['2026-01-15', 'Municipal Corporation Election - Maharashtra'],
      ['2026-01-26', 'Republic Day'],
      ['2026-02-15', 'Mahashivratri'],
      ['2026-03-03', 'Holi'],
      ['2026-03-21', 'Id-Ul-Fitr (Ramadan Eid)'],
      ['2026-03-26', 'Shri Ram Navami'],
      ['2026-03-31', 'Shri Mahavir Jayanti'],
      ['2026-04-03', 'Good Friday'],
      ['2026-04-14', 'Dr. Baba Saheb Ambedkar Jayanti'],
      ['2026-05-01', 'Maharashtra Day'],
      ['2026-05-28', 'Bakri Id'],
      ['2026-06-26', 'Muharram'],
      ['2026-08-15', 'Independence Day'],
      ['2026-09-14', 'Ganesh Chaturthi'],
      ['2026-10-02', 'Mahatma Gandhi Jayanti'],
      ['2026-10-20', 'Dussehra'],
      ['2026-11-08', 'Diwali Laxmi Pujan*'],
      ['2026-11-10', 'Diwali-Balipratipada'],
      ['2026-11-24', 'Prakash Gurpurb Sri Guru Nanak Dev'],
      ['2026-12-25', 'Christmas'],
    ],
  },
  2027: {
    notices: ['NSE/CMTR/78111 (22 Dec 2026)', 'BSE 20261222-8 (22 Dec 2026)'],
    holidays: [
      ['2027-01-26', 'Republic Day'],
      ['2027-03-06', 'Mahashivratri'],
      ['2027-03-10', 'Id-Ul-Fitr (Ramadan Eid)'],
      ['2027-03-22', 'Holi'],
      ['2027-03-26', 'Good Friday'],
      ['2027-04-14', 'Dr. Baba Saheb Ambedkar Jayanti'],
      ['2027-04-15', 'Shri Ram Navami'],
      ['2027-04-19', 'Shri Mahavir Jayanti'],
      ['2027-05-01', 'Maharashtra Day'],
      ['2027-05-17', 'Bakri Id'],
      ['2027-06-16', 'Muharram'],
      ['2027-08-15', 'Independence Day'],
      ['2027-09-04', 'Ganesh Chaturthi'],
      ['2027-10-02', 'Mahatma Gandhi Jayanti'],
      ['2027-10-09', 'Dussehra'],
      ['2027-10-29', 'Diwali Laxmi Pujan*'],
      ['2027-10-30', 'Diwali-Balipratipada'],
      ['2027-11-14', 'Prakash Gurpurb Sri Guru Nanak Dev'],
      ['2027-12-25', 'Christmas'],
    ],
  },
};

/** @param {number} year @returns {Array<{date: string, description: string}> | null} null = awaited */
export function exchangeHolidays(year) {
  const list = EXCHANGE_HOLIDAY_LISTS[year];
  return list ? list.holidays.map(([date, description]) => ({ date, description })) : null;
}
