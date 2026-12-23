import { eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import type { SellingShareholderRow } from '../services/filing-text-facts.js';

/** ipo_selling_shareholders is one table of the offer: a new read replaces the whole set, in one transaction. */
export class SellingShareholderRepository {
  constructor(private readonly db: any) {}

  async replaceForIpo(ipoId: string, rows: readonly SellingShareholderRow[]): Promise<void> {
    await this.db.transaction(async (tx: any) => {
      await tx.delete(schema.ipoSellingShareholders).where(eq(schema.ipoSellingShareholders.ipoId, ipoId));
      if (rows.length === 0) return;
      await tx.insert(schema.ipoSellingShareholders).values(
        rows.map((r) => ({ ...r, ipoId, amountInr: r.amountInr === null ? null : r.amountInr.toFixed(2) }))
      );
    });
  }
}
