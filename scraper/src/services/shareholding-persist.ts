/**
 * Shareholding before and after the issue (spec row 8, part 4b): the one writer of `ipo_shareholding`.
 * The rows come from `scripts/shareholding_tables.py`; they are written only when they pass the new-field
 * contract (two classes, each percentage column adding to 100), otherwise nothing is written.
 */
import { eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { checkNewFieldValue, newField } from '@ipodhan/shared/write-path';

export interface ShareholdingRow {
  holderClass: string;
  sharesPre: number | null;
  pctPre: number | null;
  sharesPost: number | null;
  pctPost: number | null;
}

/** Why the rows must not be stored; empty when they may. */
export function shareholdingIssues(rows: readonly ShareholdingRow[]): string[] {
  const spec = newField('shareholding');
  if (!spec) return ['shareholding is not a registered field'];
  return checkNewFieldValue(spec, rows, { sourceType: 'RHP' })
    .filter((issue) => issue.severity === 'REJECT')
    .map((issue) => issue.message);
}

export class ShareholdingRepository {
  constructor(private readonly db: any) {}

  async findByIpoId(ipoId: string): Promise<unknown[]> {
    return this.db.select().from(schema.ipoShareholding).where(eq(schema.ipoShareholding.ipoId, ipoId));
  }

  /** Both classes change together: a half-replaced table would not add to 100. */
  async replaceForIpo(ipoId: string, rows: readonly ShareholdingRow[]): Promise<void> {
    await this.db.transaction(async (tx: any) => {
      await tx.delete(schema.ipoShareholding).where(eq(schema.ipoShareholding.ipoId, ipoId));
      if (rows.length === 0) return;
      await tx.insert(schema.ipoShareholding).values(
        rows.map((r) => ({
          ipoId,
          holderClass: r.holderClass,
          sharesPre: r.sharesPre,
          pctPre: r.pctPre === null ? null : r.pctPre.toFixed(2),
          sharesPost: r.sharesPost,
          pctPost: r.pctPost === null ? null : r.pctPost.toFixed(2),
        }))
      );
    });
  }
}
