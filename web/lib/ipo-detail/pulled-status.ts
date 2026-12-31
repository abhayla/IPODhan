/**
 * A pulled or removed offer has no live timetable, so nothing may show its
 * stored dates as events a reader can still act on.
 */
const PULLED = new Set(['WITHDRAWN', 'POSTPONED', 'DELISTED']);

export function isPulledStatus(status: string | null | undefined): boolean {
  return PULLED.has((status || '').toUpperCase());
}

/** A delisted company's past dates happened, so calendars keep them; a postponed or withdrawn timetable did not. */
export function hasCalendarEvents(status: string | null | undefined): boolean {
  return (status || '').toUpperCase() === 'DELISTED' || !isPulledStatus(status);
}

/** OD-388: a withdrawn offer never lists, so a stored listing date is not shown to a reader. */
export function listingDateForReader<T>(status: string | null | undefined, listingDate: T): T | null {
  return (status || '').toUpperCase() === 'WITHDRAWN' ? null : listingDate;
}
