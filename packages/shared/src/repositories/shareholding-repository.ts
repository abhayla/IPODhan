/**
 * Shareholding before and after the issue (spec row 8): reads and the full replace of `ipo_shareholding`.
 * Both holder classes change together, since a half-replaced table would not add to 100.
 */
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import { BaseRepository } from './base-repository';
import { ipoShareholding } from '../db/schema';
import type * as schema from '../db/schema';
import { CacheTTL } from '../cache/cache-keys';
import { DatabaseError } from '../errors/repository-errors';

export interface ShareholdingRow {
  holderClass: string;
  sharesPre: number | null;
  pctPre: number | null;
  sharesPost: number | null;
  pctPost: number | null;
}

const key = (ipoId: string): string => `shareholding:ipo:${ipoId}`;
const fixed = (v: number | null): string | null => (v === null ? null : v.toFixed(2));
const numberOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export class ShareholdingRepository extends BaseRepository {
  constructor(db: NodePgDatabase<typeof schema>, redis: Redis) {
    super(db, redis);
  }

  async listByIpo(ipoId: string): Promise<ShareholdingRow[]> {
    return this.getFromCache(
      key(ipoId),
      async () => {
        try {
          const rows = await this.db.select().from(ipoShareholding).where(eq(ipoShareholding.ipoId, ipoId));
          return rows.map((r) => ({
            holderClass: r.holderClass,
            sharesPre: r.sharesPre,
            pctPre: numberOrNull(r.pctPre),
            sharesPost: r.sharesPost,
            pctPost: numberOrNull(r.pctPost),
          }));
        } catch (error) {
          throw new DatabaseError(`Failed to list shareholding for IPO: ${ipoId}`, undefined, error);
        }
      },
      CacheTTL.FILING_SCHEMA
    );
  }

  async replaceForIpo(ipoId: string, rows: readonly ShareholdingRow[]): Promise<void> {
    try {
      await this.db.transaction(async (tx) => {
        await tx.delete(ipoShareholding).where(eq(ipoShareholding.ipoId, ipoId));
        if (rows.length === 0) return;
        await tx.insert(ipoShareholding).values(
          rows.map((r) => ({
            ipoId,
            holderClass: r.holderClass,
            sharesPre: r.sharesPre,
            pctPre: fixed(r.pctPre),
            sharesPost: r.sharesPost,
            pctPost: fixed(r.pctPost),
          }))
        );
      });
      await this.deleteCache(key(ipoId));
    } catch (error) {
      throw new DatabaseError(`Failed to replace shareholding for IPO: ${ipoId}`, undefined, error);
    }
  }
}
