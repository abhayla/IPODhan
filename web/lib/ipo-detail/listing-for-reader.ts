/**
 * OD-388: what a reader is told about the listing day. A website's date alone never reads as a listing: once the date
 * has passed with no exchange record (the row stayed CLOSED) the listing is awaited, and a withdrawn offer has none.
 */
export interface ReaderListing {
  /** The date to print, or null. */
  date: string | null;
  state: 'dated' | 'awaited' | 'none';
}

export function listingForReader(
  ipo: { status: string | null; listingDate: string | null },
  todayIst: string,
  listingNotConfirmed = false
): ReaderListing {
  if (ipo.status === 'WITHDRAWN') return { date: null, state: 'none' };
  if (ipo.status === 'CLOSED' && ipo.listingDate && ipo.listingDate.slice(0, 10) < todayIst) return { date: null, state: 'awaited' };
  return { date: listingNotConfirmed ? null : ipo.listingDate, state: 'dated' };
}
