/** The years the holiday calendar offers: 2024 (the first stored year) to next year, on the IST calendar. */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';

export const FIRST_HOLIDAY_YEAR = 2024;

export const currentIstYear = (): number => Number(istDayIso().slice(0, 4));
export const lastHolidayYear = (): number => currentIstYear() + 1;

export function holidayYears(): number[] {
  return Array.from({ length: lastHolidayYear() - FIRST_HOLIDAY_YEAR + 1 }, (_, i) => FIRST_HOLIDAY_YEAR + i);
}
