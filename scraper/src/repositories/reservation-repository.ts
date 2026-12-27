import { and, eq, notInArray } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import type { ReservationRow } from '../services/filing-share-facts.js';

/** ipo_reservation is one table of the offer: a new read replaces the whole set, in one transaction. */
export class ReservationRepository {
  constructor(private readonly db: any) {}

  /** `keep` names categories whose stored rows are left as they are. */
  async replaceForIpo(ipoId: string, rows: readonly ReservationRow[], options: { keep?: readonly string[] } = {}): Promise<void> {
    const keep = [...(options.keep ?? [])];
    await this.db.transaction(async (tx: any) => {
      const ofIpo = eq(schema.ipoReservation.ipoId, ipoId);
      await tx.delete(schema.ipoReservation).where(keep.length > 0 ? and(ofIpo, notInArray(schema.ipoReservation.category, keep)) : ofIpo);
      if (rows.length === 0) return;
      await tx.insert(schema.ipoReservation).values(rows.map((r) => ({ ipoId, category: r.category, shares: r.shares })));
    });
  }
}
