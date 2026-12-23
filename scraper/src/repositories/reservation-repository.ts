import { eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import type { ReservationRow } from '../services/filing-share-facts.js';

/** ipo_reservation is one table of the offer: a new read replaces the whole set, in one transaction. */
export class ReservationRepository {
  constructor(private readonly db: any) {}

  async replaceForIpo(ipoId: string, rows: readonly ReservationRow[]): Promise<void> {
    await this.db.transaction(async (tx: any) => {
      await tx.delete(schema.ipoReservation).where(eq(schema.ipoReservation.ipoId, ipoId));
      if (rows.length === 0) return;
      await tx.insert(schema.ipoReservation).values(rows.map((r) => ({ ipoId, category: r.category, shares: r.shares })));
    });
  }
}
