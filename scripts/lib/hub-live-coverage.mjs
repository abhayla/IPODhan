// E1676 (design reviews/20261214-D-E1676-4): the live half of "the hub pages list every IPO that belongs in
// Upcoming, Open or Closed (last 30 days)". The hub keeps rows across the year boundary with keepForHubYear
// (web/lib/services/ipo-live-status.ts); this file is its plain-Node twin for the audit. Both read the same
// fixture, scripts/lib/fixtures/hub-keep-table.json, so a change to one without the other turns a test red.
//
// A slug is REQUIRED in the first HTML only when the row is in an unpaginated hub section:
//   UPCOMING or OPEN, or CLOSED with a close date strictly inside the 30 day window.
// In-year CLOSED rows older than 30 days (or with no close date) sit in the paginated Listed section; those
// stuck rows are owned by floor check d_closed_without_listing_date, not by this check.

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 30;

export function istDayMinus(todayIst, days) {
  return new Date(Date.parse(`${todayIst}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);
}

export function keepForHubYear(row, year, includeLiveOtherYears, todayIst) {
  if (!row.openDate) return false;
  if (Number(row.openDate.slice(0, 4)) === year) return true;
  if (!includeLiveOtherYears) return false;
  const cutoff30 = istDayMinus(todayIst, WINDOW_DAYS);
  if (['UPCOMING', 'OPEN', 'CLOSED'].includes(row.status) && row.closeDate && row.closeDate >= cutoff30) return true;
  return row.status === 'UPCOMING' && !row.closeDate && row.openDate >= todayIst;
}

export function requiredOnHub(row, todayIst) {
  const year = Number(todayIst.slice(0, 4));
  if (!keepForHubYear(row, year, true, todayIst)) return false;
  if (row.status === 'UPCOMING' || row.status === 'OPEN') return true;
  // one day inside the service cutoff, so the one-day edge against the client's cut never fires
  return row.status === 'CLOSED' && !!row.closeDate && row.closeDate > istDayMinus(todayIst, WINDOW_DAYS);
}

export function linksSlug(html, slug) {
  const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`/ipos/${escaped}(?=["'?#/\\s>]|$)`).test(html || '');
}

/** Rows the hub must link but its first HTML does not. */
export function hubMissingRows(rows, html, todayIst) {
  const text = html || '';
  // the slug must end at a delimiter: `x-ltd` must not count as linked because `x-ltd-2` is
  return rows.filter((r) => requiredOnHub(r, todayIst) && !linksSlug(text, r.slug));
}

export function hubMissingLine(segment, r) {
  return `HUB_MISSING ${segment} ${r.slug} ${r.status} ${r.openDate}..${r.closeDate ?? 'none'}`;
}
