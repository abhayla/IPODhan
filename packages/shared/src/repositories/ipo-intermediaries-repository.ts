/**
 * IPO Intermediaries Repository — T-428 WP C-1.
 *
 * Replaces the free-text `ipos.leadManagers` / `ipo_details.sponsorBanks`
 * arrays with a proper per-role table (BRLM, REGISTRAR, SYNDICATE,
 * SUB_SYNDICATE, SPONSOR_BANK, ESCROW_BANK, PUBLIC_ISSUE_BANK) carrying
 * contact details the price-band ad prints (SEBI reg no, grievance email, etc).
 *
 * Full-replace per IPO on write, same reasoning as PromotersRepository: the
 * intermediary list has no natural per-row key stable across filings.
 */

import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type Redis from 'ioredis';
import { BaseRepository } from './base-repository';
import { ipoIntermediaries } from '../db/schema';
import type * as schema from '../db/schema';
import { CacheTTL } from '../cache/cache-keys';
import { DatabaseError } from '../errors/repository-errors';
import { sameRegistrarFirm, withRegistrarContact } from '../utils/registrar-matcher';
import { lockAndReadListOwnership, recordListSuggestion } from '../services/admin-list-hold';

export type IntermediaryRole =
  | 'BRLM'
  | 'REGISTRAR'
  | 'SYNDICATE'
  | 'SUB_SYNDICATE'
  | 'SPONSOR_BANK'
  | 'ESCROW_BANK'
  | 'PUBLIC_ISSUE_BANK';

export interface IpoIntermediaryRow {
  id: string;
  ipoId: string;
  role: IntermediaryRole;
  name: string;
  // Item 1 slice s1 (row-key prep, F-74): the name half of the future row
  // key (`role:normalizedName`). Never null — '' is the not-yet-backfilled
  // sentinel (schema default), never used by a write path after this slice.
  normalizedName: string;
  sebiRegNo: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  grievanceEmail: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type IpoIntermediaryInsert = Omit<IpoIntermediaryRow, 'id' | 'createdAt' | 'updatedAt'>;

export function getIntermediariesKey(ipoId: string): string {
  return `ipo-intermediaries:ipo:${ipoId}`;
}

const registrarOf = (ipoId: string) => and(eq(ipoIntermediaries.ipoId, ipoId), eq(ipoIntermediaries.role, 'REGISTRAR'));

export class IpoIntermediariesRepository extends BaseRepository {
  constructor(db: NodePgDatabase<typeof schema>, redis: Redis) {
    super(db, redis);
  }

  async listByIpo(ipoId: string): Promise<IpoIntermediaryRow[]> {
    const cacheKey = getIntermediariesKey(ipoId);
    return this.getFromCache(
      cacheKey,
      async () => {
        try {
          const rows = await this.db
            .select()
            .from(ipoIntermediaries)
            .where(eq(ipoIntermediaries.ipoId, ipoId));
          return rows as unknown as IpoIntermediaryRow[];
        } catch (error) {
          throw new DatabaseError(
            `Failed to list intermediaries for IPO: ${ipoId}`,
            undefined,
            error
          );
        }
      },
      CacheTTL.FILING_SCHEMA
    );
  }

  async listByIpoAndRole(ipoId: string, role: IntermediaryRole): Promise<IpoIntermediaryRow[]> {
    try {
      const rows = await this.db
        .select()
        .from(ipoIntermediaries)
        .where(and(eq(ipoIntermediaries.ipoId, ipoId), eq(ipoIntermediaries.role, role)));
      return rows as unknown as IpoIntermediaryRow[];
    } catch (error) {
      throw new DatabaseError(
        `Failed to list ${role} intermediaries for IPO: ${ipoId}`,
        undefined,
        error
      );
    }
  }

  /**
   * Replace the full intermediary list for one IPO inside a transaction. An admin-owned list (§9.2
   * item 8, OD-107) is never touched: the writer's list becomes a suggestion, stored rows returned.
   */
  async replaceForIpo(
    ipoId: string,
    rows: IpoIntermediaryInsert[],
    source = 'DRHP'
  ): Promise<IpoIntermediaryRow[]> {
    try {
      const result = await this.db.transaction(async (tx) => {
        const { owned } = await lockAndReadListOwnership(tx as never, ipoId, 'ipo_intermediaries');
        if (owned) {
          const stored = await tx.select().from(ipoIntermediaries).where(eq(ipoIntermediaries.ipoId, ipoId));
          await recordListSuggestion(tx as never, { ipoId, list: 'ipo_intermediaries', source, stored, incoming: rows as never });
          return stored;
        }
        // The registrar's contact one document printed stays when a later read prints none (a price band
        // advert after the RHP); a contact this write does carry replaces it.
        const [held] = rows.some((r) => r.role === 'REGISTRAR')
          ? await tx.select().from(ipoIntermediaries).where(registrarOf(ipoId))
          : [];
        const next = rows.map((row) => withRegistrarContact(row, held as unknown as IpoIntermediaryRow | undefined));
        await tx.delete(ipoIntermediaries).where(eq(ipoIntermediaries.ipoId, ipoId));
        if (next.length === 0) return [];
        return tx.insert(ipoIntermediaries).values(next as never[]).returning();
      });

      await this.deleteCache(getIntermediariesKey(ipoId));
      return result as unknown as IpoIntermediaryRow[];
    } catch (error) {
      throw new DatabaseError(
        `Failed to replace intermediaries for IPO: ${ipoId}`,
        undefined,
        error
      );
    }
  }

  /**
   * For a list write that was refused whole (a higher document printed the list differently): fills only the
   * blank contact columns of the same firm's REGISTRAR row, or adds that row when none is stored.
   */
  async fillRegistrarContact(ipoId: string, registrar: IpoIntermediaryInsert): Promise<void> {
    try {
      const wrote = await this.db.transaction(async (tx) => {
        const { owned } = await lockAndReadListOwnership(tx as never, ipoId, 'ipo_intermediaries');
        if (owned) return false;
        const [held] = (await tx.select().from(ipoIntermediaries).where(registrarOf(ipoId))) as unknown as IpoIntermediaryRow[];
        if (!held) {
          await tx.insert(ipoIntermediaries).values({ ...registrar, ipoId } as never);
          return true;
        }
        if (!sameRegistrarFirm(held.name, registrar.name)) return false;
        const { sebiRegNo, contactPerson, phone, email, grievanceEmail } = withRegistrarContact(registrar as IpoIntermediaryRow, held);
        await tx
          .update(ipoIntermediaries)
          .set({ sebiRegNo, contactPerson, phone, email, grievanceEmail, updatedAt: sql`now()` })
          .where(eq(ipoIntermediaries.id, held.id));
        return true;
      });
      if (wrote) await this.deleteCache(getIntermediariesKey(ipoId));
    } catch (error) {
      throw new DatabaseError(`Failed to fill the registrar contact for IPO: ${ipoId}`, undefined, error);
    }
  }
}
