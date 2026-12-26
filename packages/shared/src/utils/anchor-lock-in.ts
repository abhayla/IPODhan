/**
 * Anchor lock-in end dates (spec Appendix A rows 182/183, F-22).
 *
 * SEBI ICDR 2018 Schedule XIII Part A, as every offer document restates it: 50% of an anchor's
 * allotment is locked in for 30 days FROM THE DATE OF ALLOTMENT and the other 50% for 90 days.
 * The exchanges count the allotment day as day 1, so the last locked day is allotment + 29 and + 89
 * (BSE lock-in annexures, notices 20250825-56 and 20251209-62: allotment 22 Aug 2025, "upto" 20 Sep
 * and 19 Nov). The clock is not the anchor bid date. The dates are computed, never stored, so a moved allotment
 * date moves them.
 */

/** The 30/90 split applies to issues opening on or after this day; earlier it did not exist. */
const SPLIT_RULE_FROM = '2022-04-01';

export interface AnchorLockInDates {
  /** false for an issue older than the split rule: there are no 30/90 dates to wait for. */
  lockInSplitApplies: boolean;
  /** null while the allotment date is unknown, and for issues older than the split rule. */
  lockIn50PercentDate: string | null;
  lockInRemainingDate: string | null;
}

const dayOf = (value: string | Date | null | undefined): string | null => {
  if (!value) return null;
  const text = value instanceof Date ? value.toISOString() : value;
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
};

const addDays = (day: string, days: number): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

export function anchorLockInDates(input: {
  allotmentDate: string | Date | null | undefined;
  openDate?: string | Date | null;
}): AnchorLockInDates {
  const allotment = dayOf(input.allotmentDate);
  const issueDay = dayOf(input.openDate) ?? allotment;
  const lockInSplitApplies = !issueDay || issueDay >= SPLIT_RULE_FROM;
  if (!allotment || !lockInSplitApplies) {
    return { lockInSplitApplies, lockIn50PercentDate: null, lockInRemainingDate: null };
  }
  return { lockInSplitApplies, lockIn50PercentDate: addDays(allotment, 29), lockInRemainingDate: addDays(allotment, 89) };
}
