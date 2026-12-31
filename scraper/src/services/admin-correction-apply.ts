/**
 * The database half of scripts/correct-field.ts. Every value goes through the one admin field write
 * (ADMIN provenance, hold, audit row, the field's own checks); all writes of one correction share a transaction.
 */
import { sql } from 'drizzle-orm';
import { db } from '@ipodhan/shared';
import { readAdminFieldVersion, writeAdminFieldValue } from '@ipodhan/shared/services/admin-field-write';
import type { PlanManifest } from '@ipodhan/shared/services/plan-invalidating-rebuild';
import { loadFieldManifest } from '../config/field-manifest-loader.js';
import { planCorrection, YEAR_FIELDS, type CorrectionRequest, type CorrectionUndo, type CorrectionWrite, type StoredIpo } from './admin-correction-decision.js';

export const CORRECTION_TOOL = 'correct-field';

export interface Correction extends CorrectionRequest {
  slug: string;
  /** Who ran it, written on the provenance and audit rows. */
  actor: { name: string; adminId: string };
}

export type CorrectionOutcome =
  | { kind: 'REFUSED'; reason: string }
  | { kind: 'PLANNED' | 'WRITTEN'; ipoId: string; before: StoredIpo; after: StoredIpo; writes: CorrectionWrite[]; undo: CorrectionUndo };

async function readStored(conn: typeof db, slug: string, lock: boolean): Promise<(StoredIpo & { id: string }) | null> {
  if (lock) await conn.execute(sql`SELECT 1 FROM ipos WHERE slug = ${slug} FOR NO KEY UPDATE`);
  const years = sql.join(Object.entries(YEAR_FIELDS).map(([column, key]) => sql.raw(`f.${column} AS "${key}"`)), sql`, `);
  const res = await conn.execute(sql`
    SELECT i.id::text AS id, i.price_range_min AS "priceRangeMin", i.price_range_max AS "priceRangeMax",
           l.issue_price AS "issuePrice", i.lot_size AS "lotSize", i.face_value AS "faceValue", i.issue_size AS "issueSize",
           i.open_date::text AS "openDate", i.close_date::text AS "closeDate",
           i.allotment_date::text AS "allotmentDate", i.listing_date::text AS "listingDate", i.status::text AS status,
           d.basis_of_allotment_date::text AS "basisOfAllotmentDate", d.initiation_of_refunds_date::text AS "initiationOfRefundsDate",
           d.credit_of_shares_date::text AS "creditOfSharesDate", d.fresh_issue AS "freshIssue", d.ofs_issue AS "ofsIssue",
           ${years}
      FROM ipos i LEFT JOIN listing_performance l ON l.ipo_id = i.id
      LEFT JOIN financial_data f ON f.ipo_id = i.id
      LEFT JOIN ipo_details d ON d.ipo_id = i.id WHERE i.slug = ${slug} LIMIT 1`);
  const row = (res as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
  if (!row) return null;
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    ...(row as unknown as StoredIpo & { id: string }),
    priceRangeMin: num(row.priceRangeMin), priceRangeMax: num(row.priceRangeMax), issuePrice: num(row.issuePrice),
    lotSize: num(row.lotSize), faceValue: num(row.faceValue), issueSize: num(row.issueSize),
    freshIssue: num(row.freshIssue), ofsIssue: num(row.ofsIssue),
    ...Object.fromEntries(Object.values(YEAR_FIELDS).map((key) => [key, num(row[key])])),
  };
}

class Refused extends Error {}
/** Ends a dry run's transaction: every write ran, none is kept. */
class DryRunRollback extends Error {
  constructor(readonly outcome: CorrectionOutcome) { super('dry run'); }
}

export async function runCorrection(database: typeof db, c: Correction, apply: boolean): Promise<CorrectionOutcome> {
  try {
    return await database.transaction(async (txRaw) => {
      const tx = txRaw as unknown as typeof db;
      const before = await readStored(tx, c.slug, true);
      if (!before) throw new Refused(`no IPO with slug ${c.slug}`);
      const plan = planCorrection(c, before);
      if (plan.ok === false) throw new Refused(plan.reason);
      const after = { ...before, ...Object.fromEntries(plan.writes.map((w) => [w.fieldName, w.value])) } as StoredIpo;
      const done = { ipoId: before.id, before, after, writes: plan.writes, undo: plan.undo };
      // A dry run takes the same write path as an apply, so it gives the same refusals, then rolls back.
      for (const write of plan.writes) {
        const version = await readAdminFieldVersion(tx as never, before.id, write.tableName, write.fieldName);
        if (!version) throw new Refused(`${write.tableName}.${write.fieldName} cannot be read`);
        const result = await writeAdminFieldValue(
          tx as never,
          {
            ipoId: before.id,
            tableName: write.tableName,
            fieldName: write.fieldName,
            ...(write.value === null ? { empty: { reason: c.reason!.trim() } } : { value: write.value }),
            mode: { kind: 'typed', sourceNote: c.evidence },
            expectedVersion: version.version,
            actor: c.actor,
            entryPoint: CORRECTION_TOOL,
            // Shown in the admin audit list (requirement 13.1).
            detail: {
              evidence: c.evidence,
              causeRow: c.causeRow!.trim(),
              noFixReason: c.noFixReason!.trim(),
              ...(c.exception?.trim() ? { exception: c.exception.trim() } : {}),
              ...(c.reason ? { reason: c.reason } : {}),
            },
          },
          undefined,
          { planManifest: loadFieldManifest() as unknown as PlanManifest },
        );
        // Throwing rolls back the writes already made: a band is never left half corrected.
        if (result.kind !== 'OK') throw new Refused(`${write.fieldName}: ${result.kind}${'reason' in result ? ` ${result.reason}` : ''}`);
      }
      if (!apply) throw new DryRunRollback({ kind: 'PLANNED', ...done });
      return { kind: 'WRITTEN' as const, ...done };
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return e.outcome;
    if (e instanceof Refused) return { kind: 'REFUSED', reason: e.message };
    throw e;
  }
}
