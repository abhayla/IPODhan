import { istDayIso } from '@ipodhan/shared/utils/ist-day';

/**
 * Plain arithmetic behind the "Chance of allotment" card.
 *
 * Shown only from the FINAL subscription figure: the spec (OD-176) calls a figure final only when it was read on an
 * IST day AFTER the close day (the close-day evening read is written but is not final). Anything else returns null,
 * so the card stays blank rather than show odds built on a moving number.
 */
export interface AllotmentChanceInput {
  status: string;
  /** IST close date, YYYY-MM-DD (a longer ISO string is cut to its date). */
  closeDate: string | Date | null | undefined;
  /** Retail subscription multiple of the latest stored snapshot. */
  retailSubscription: string | number | null | undefined;
  /** When that snapshot was stored (instant). */
  snapshotAt: string | Date | null | undefined;
}

export type AllotmentChance =
  | { kind: 'oversubscribed'; multiple: number; oneIn: number; percent: number }
  | { kind: 'not-oversubscribed'; multiple: number };

function closeDayIso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const text = value instanceof Date ? istDayIso(value) : value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

export function computeAllotmentChance(input: AllotmentChanceInput): AllotmentChance | null {
  if (input.status !== 'CLOSED' && input.status !== 'LISTED') return null;
  const closeDay = closeDayIso(input.closeDate);
  if (!closeDay || !input.snapshotAt) return null;
  const at = input.snapshotAt instanceof Date ? input.snapshotAt : new Date(input.snapshotAt);
  if (Number.isNaN(at.getTime()) || istDayIso(at) <= closeDay) return null;

  if (input.retailSubscription === null || input.retailSubscription === undefined) return null;
  const multiple = Number(input.retailSubscription);
  if (!Number.isFinite(multiple) || multiple <= 0) return null;

  if (multiple <= 1) return { kind: 'not-oversubscribed', multiple };
  return { kind: 'oversubscribed', multiple, oneIn: multiple, percent: 100 / multiple };
}

/** "5.3" under 10, whole number from 10 up, so "1 in 5.3" and "1 in 42". */
export function formatOneIn(value: number): string {
  return value < 10 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value).toLocaleString('en-IN');
}

export function formatChancePercent(percent: number): string {
  return percent >= 10 ? `${Math.round(percent)}%` : `${percent.toFixed(1)}%`;
}
