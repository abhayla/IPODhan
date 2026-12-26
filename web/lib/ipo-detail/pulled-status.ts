/**
 * A pulled or removed offer has no live timetable, so nothing may show its
 * stored dates as events a reader can still act on.
 */
const PULLED = new Set(['WITHDRAWN', 'POSTPONED', 'DELISTED']);

export function isPulledStatus(status: string | null | undefined): boolean {
  return PULLED.has((status || '').toUpperCase());
}
