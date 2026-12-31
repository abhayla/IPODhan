/**
 * The provenance marks the final-subscription pass writes (field_sources: subscriptions.totalSubscription).
 * A mark keeps the source's own reading time (`readAt`): a row may be stored later than that so it is the one
 * shown, and the page prints the source's time, never the stored one (R-PR2171 W9).
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { SUBSCRIPTION_CONFIRMED_METHOD, subscriptionFinality, type SubscriptionFinality } from '@ipodhan/shared/utils/subscription-finality';

/** An exchange reading as stored by the pass; not final until another read agrees. */
export const SUBSCRIPTION_READ_METHOD = 'final-subscription-read';

type Marker = { source?: string | null; dataLineage?: unknown } | null | undefined;

export interface MarkStore {
  findByField(ipoId: string, tableName: string, fieldName: string): Promise<Marker>;
  trackFieldUpdate(input: never): Promise<unknown>;
}

/** No reading is called final on its own close day (R-PR2171 W2): the book may still be filling. */
export const isLaterIstDay = (closeDate: string, now: Date): boolean => istDayIso(now) > closeDate.slice(0, 10);

/**
 * A second site's table confirms only a reading the exchange timed at 19:00 IST on the close day or later
 * (OD-176, 31 Dec 2026): bidding ends at 17:00 but the exchange's figure can still move until then.
 */
export const isTimedAfterExchangeClose = (closeDate: string, readAt: string | Date): boolean =>
  (readAt instanceof Date ? readAt.getTime() : Date.parse(readAt)) >= Date.parse(`${closeDate.slice(0, 10)}T19:00:00+05:30`);

/** Nothing more to ask: recorded final, or a Chittorgarh reading the exchange has agreed with. */
export const isSettled = (f: SubscriptionFinality): boolean =>
  f.state === 'confirmed' || (f.state === 'chittorgarh' && !!f.exchangeAgreed);

/** What a mark says about one reading. */
const READING_KEYS = ['method', 'readAt', 'asOn', 'basis', 'agreedWith', 'exchangeAgreed', 'computedFromBids', 'url', 'fetchedAt', 'untimed'];

/**
 * The repository merges a new lineage into the stored one, so a mark for another reading must blank what it does
 * not say itself; otherwise the new reading inherits the old one's agreement with Chittorgarh and its time.
 */
export function ownReadingLineage(prior: Marker, snapshotId: string, lineage: object): object {
  const held = prior?.dataLineage as Record<string, unknown> | null | undefined;
  if (!held || held.snapshotId === snapshotId) return lineage;
  return { ...Object.fromEntries(READING_KEYS.filter((k) => held[k] != null).map((k) => [k, null])), ...lineage };
}

const write = (store: MarkStore, ipoId: string, source: string, confidence: number, dataLineage: object) =>
  store.trackFieldUpdate({
    ipoId, tableName: 'subscriptions', rowKey: '', fieldName: 'totalSubscription', source, confidence,
    dataLineage, updatedBy: 'FINAL_SUBSCRIPTION_PASS',
  } as never);

/** A total computed from BSE's bids (OD-310) stays marked as computed on the same snapshot's later marks. */
const computedMark = (prior: Marker, snapshotId: string) => {
  const lineage = prior?.dataLineage as { snapshotId?: string; computedFromBids?: boolean } | null | undefined;
  return lineage?.computedFromBids && lineage.snapshotId === snapshotId ? { computedFromBids: true } : {};
};

/** Records a reading the pass stored, with the time its source gave; `untimed` when the source gave none. */
export async function markReading(store: MarkStore, ipoId: string, source: 'NSE' | 'BSE', snapshotId: string, readAt: string, untimed = false): Promise<void> {
  const prior = await store.findByField(ipoId, 'subscriptions', 'totalSubscription');
  await write(store, ipoId, source, 100, ownReadingLineage(prior, snapshotId, { method: SUBSCRIPTION_READ_METHOD, snapshotId, readAt, ...(untimed ? { untimed: true } : {}), ...computedMark(prior, snapshotId) }));
}

/**
 * The exchange agrees with the stored snapshot. A snapshot Chittorgarh wrote keeps its categories, so it keeps
 * Chittorgarh's mark and source line (R-PR2171 W7); only the agreement is added.
 */
export async function confirmReading(store: MarkStore, ipoId: string, exchange: 'NSE' | 'BSE', snapshotId: string): Promise<void> {
  const prior = await store.findByField(ipoId, 'subscriptions', 'totalSubscription');
  const finality = subscriptionFinality(prior, snapshotId);
  if (finality.state === 'chittorgarh') {
    await write(store, ipoId, 'CHITTORGARH', 100, { ...(prior!.dataLineage as object), exchangeAgreed: exchange });
    return;
  }
  await write(store, ipoId, exchange, 100, ownReadingLineage(prior, snapshotId, {
    method: SUBSCRIPTION_CONFIRMED_METHOD, snapshotId, ...(finality.readAt ? { readAt: finality.readAt } : {}), ...computedMark(prior, snapshotId),
  }));
}
