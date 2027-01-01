/** IST wall-clock wording of a source read time and of a live figure time (OD-72). */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * The instant's wall-clock parts in IST (ist-timezone rule: every time a human
 * reads is IST; storage is UTC). Built from the offset, not from a locale's
 * month names: ICU prints "Sept" for en-GB on some runtimes, so a server and a
 * test runner could disagree about the same date.
 */
function istParts(at: Date) {
  const ist = new Date(at.getTime() + (5 * 60 + 30) * 60_000);
  return {
    day: ist.getUTCDate(),
    month: MONTHS[ist.getUTCMonth()],
    year: ist.getUTCFullYear(),
    hours: ist.getUTCHours(),
    minutes: ist.getUTCMinutes(),
  };
}

/** "21 Sep 2026" -- OD-72's wording, the IST calendar date the source was read. */
export function readDateIst(at: Date): string {
  const p = istParts(at);
  return `${p.day} ${p.month} ${p.year}`;
}

/** "10:30 PM, 22 Sep" -- OD-72's wording for the time of a live figure, IST. */
export function figureTimeIst(at: Date): string {
  const p = istParts(at);
  const h12 = p.hours % 12 === 0 ? 12 : p.hours % 12;
  const mm = String(p.minutes).padStart(2, '0');
  return `${h12}:${mm} ${p.hours < 12 ? 'AM' : 'PM'}, ${p.day} ${p.month}`;
}
