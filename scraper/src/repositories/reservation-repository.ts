import { and, eq, inArray } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import type { ReservationRow } from '../services/filing-share-facts.js';

/** ipo_reservation is one table of the offer: a new read replaces the whole set, in one transaction. */
export class ReservationRepository {
  constructor(private readonly db: any) {}

  /** `keepOthers` replaces only the categories in `rows`; every other stored row stays. */
  async replaceForIpo(ipoId: string, rows: readonly ReservationRow[], options: { keepOthers?: boolean } = {}): Promise<void> {
    if (options.keepOthers && rows.length === 0) return;
    await this.db.transaction(async (tx: any) => {
      const ofIpo = eq(schema.ipoReservation.ipoId, ipoId);
      const written = inArray(schema.ipoReservation.category, rows.map((r) => r.category));
      await tx.delete(schema.ipoReservation).where(options.keepOthers ? and(ofIpo, written) : ofIpo);
      if (rows.length === 0) return;
      await tx.insert(schema.ipoReservation).values(rows.map((r) => ({ ipoId, category: r.category, shares: r.shares })));
    });
  }
}
