/** One wording for a date that is not published yet, used by the timetable and the allotment table. */
export const DATE_AWAITED = 'Date awaited';

/** A date is promised only where the step can still happen: never on a listed, withdrawn or delisted IPO. */
export function dateCanStillArrive(status: string | null | undefined): boolean {
  return ['UPCOMING', 'OPEN', 'CLOSED'].includes(String(status));
}
