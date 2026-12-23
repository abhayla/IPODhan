/** True when the display cell is blank and the ISO field carries a non-midnight time (a clock-made placeholder). */
export function isPlaceholderIsoDate(displayDate: string | undefined, isoDate: string | undefined): boolean {
  if (!isoDate || (displayDate ?? '').trim() !== '') return false;
  const time = /T(\d{2}:\d{2}:\d{2})/.exec(isoDate);
  return !!time && time[1] !== '00:00:00';
}

/**
 * Report 82's listing date is the date the list SHOWS. Its hidden `~ListingDate` field disagrees with the shown cell
 * on some rows, and the shown one is what the exchange's first trading day matched (Hannah Joseph: shown 02-Feb-2026,
 * hidden 2026-02-01; row E-listing-date-hannah). The hidden field is used only when the cell is blank or unreadable.
 * Open and close dates agreed with their hidden fields on all 664 rows read, so they are not read here.
 */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function report82ListingDate(row: Record<string, unknown>): string | undefined {
  // The cell may carry badge markup after the date ("31-Jul-2026 <span ...>T</span>").
  const shown = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(String(row['Listing Date'] ?? ''));
  const month = shown ? MONTHS.indexOf(shown[2].toLowerCase()) + 1 : 0;
  if (shown && month > 0) return `${shown[3]}-${String(month).padStart(2, '0')}-${shown[1].padStart(2, '0')}`;
  const iso = String(row['~ListingDate'] ?? '');
  if (isPlaceholderIsoDate(String(row['Listing Date'] ?? ''), iso)) return undefined;
  return /^\d{4}-\d{2}-\d{2}/.exec(iso)?.[0];
}
