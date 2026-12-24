/** Lots in the smallest individual application, per IPO, for list tables. */

import { db } from '@/lib/db';
import { getRedisClient } from '@/lib/cache/redis-client';
import { RegulatoryLimitsRepository } from '@ipodhan/shared/repositories/regulatory-limits-repository';
import { retailMinLots } from '@ipodhan/shared/utils/retail-min-lots';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';

export async function getMinLotsById(
  ipos: ReadonlyArray<{ id: string; segment?: string | null; openDate?: string | null }>
): Promise<Record<string, number | null>> {
  // Empty on a failed read: SME rows then show blank, never one lot. The try also covers
  // getRedisClient(), which throws synchronously when no cache slot can be derived.
  let rows: Awaited<ReturnType<RegulatoryLimitsRepository['listByRule']>> = [];
  try {
    rows = await new RegulatoryLimitsRepository(db, getRedisClient()).listByRule('min_application');
  } catch {
    rows = [];
  }
  const today = istDayIso(new Date());
  return Object.fromEntries(ipos.map((i) => [i.id, retailMinLots(rows, i.segment, i.openDate ?? today)]));
}
