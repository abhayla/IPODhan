// Database reads and writes of the identity tables (M-ID). Decisions are the pure functions in
// @ipodhan/shared/write-path; this file only loads and stores.
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import type * as schema from '@ipodhan/shared/db/schema';
import { identityRulesFrom, type IdentityRules } from '@ipodhan/shared/write-path';

export type IdentityDb = NodePgDatabase<typeof schema>;
export const sqlRows = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);

export async function loadIdentityRules(db: IdentityDb): Promise<IdentityRules> {
  return identityRulesFrom(sqlRows<{ ruleKey: string; value: string }>(await db.execute(sql`SELECT rule_key AS "ruleKey", value FROM identity_rules`)));
}

export async function loadPageVerdicts(db: IdentityDb): Promise<Map<string, { pageId: string; pageVerdict: 'PASS' | 'FAIL' | null; judgedRow: string | null; attemptedAt: string }>> {
  const rows = sqlRows<{ ipoId: string; pageId: string; pageVerdict: 'PASS' | 'FAIL' | null; judgedRow: string | null; attemptedAt: string | null }>(
    await db.execute(sql`SELECT ipo_id::text AS "ipoId", page_id AS "pageId", page_verdict AS "pageVerdict", judged_row AS "judgedRow", greatest(judged_at, read_failed_at)::text AS "attemptedAt" FROM identity_link_verdicts`)
  );
  return new Map(rows.map((r) => [r.ipoId, { pageId: r.pageId, pageVerdict: r.pageVerdict, judgedRow: r.judgedRow ?? null, attemptedAt: r.attemptedAt ?? '' }]));
}

/** `verdict` null = the page could not be read: the last verdict is kept and the failure is stamped. */
export async function savePageVerdict(db: IdentityDb, ipoId: string, pageId: string, verdict: 'PASS' | 'FAIL' | null, score: number | null, judgedRow: string | null): Promise<void> {
  if (verdict) {
    await db.execute(sql`INSERT INTO identity_link_verdicts (ipo_id, page_id, page_verdict, score, judged_at, judged_row) VALUES (${ipoId}, ${pageId}, ${verdict}, ${score}, now(), ${judgedRow})
      ON CONFLICT (ipo_id) DO UPDATE SET page_id = excluded.page_id, page_verdict = excluded.page_verdict, score = excluded.score, judged_at = now(), judged_row = excluded.judged_row, read_failed_at = NULL`);
    return;
  }
  // A verdict belongs to one page: a relinked row starts unjudged.
  await db.execute(sql`INSERT INTO identity_link_verdicts (ipo_id, page_id, read_failed_at) VALUES (${ipoId}, ${pageId}, now())
    ON CONFLICT (ipo_id) DO UPDATE SET read_failed_at = now(),
      page_verdict = CASE WHEN identity_link_verdicts.page_id = excluded.page_id THEN identity_link_verdicts.page_verdict END,
      judged_row = CASE WHEN identity_link_verdicts.page_id = excluded.page_id THEN identity_link_verdicts.judged_row END,
      page_id = excluded.page_id`);
}

export async function saveObservation(db: IdentityDb, o: { kind: string; claimKey: string; ipoId: string | null; observedOn: string; payload: unknown }): Promise<void> {
  await db.execute(sql`INSERT INTO identity_observations (kind, claim_key, ipo_id, observed_on, payload)
    VALUES (${o.kind}, ${o.claimKey}, ${o.ipoId}, ${o.observedOn}, ${JSON.stringify(o.payload)}::jsonb)`);
}

/**
 * No exchange identifier at all (OD-252): the Chittorgarh page is the row's only source. An ISIN read from
 * Chittorgarh is not a second source, unless one of the IPO's own offer documents printed the same ISIN.
 */
export function hasSecondSourceSql(ipoAlias: string) {
  const a = sql.raw(ipoAlias);
  return sql`(COALESCE(${a}.symbol, '') <> '' OR COALESCE(${a}.bse_scrip_code, '') <> '' OR ${a}.bse_ipo_no IS NOT NULL
    OR (COALESCE(${a}.isin, '') <> '' AND (
      NOT EXISTS (SELECT 1 FROM field_sources f WHERE f.ipo_id = ${a}.id AND f.table_name = 'ipos' AND f.field_name = 'isin' AND f.row_key = '' AND f.source::text = 'CHITTORGARH')
      OR EXISTS (SELECT 1 FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
                  WHERE d.ipo_id = ${a}.id AND d.is_active IS NOT FALSE AND d.type::text IN ('DRHP', 'RHP', 'PROSPECTUS')
                    AND r.table_name = 'ipos' AND r.row_key = '' AND r.field_name = 'isin' AND r.source_text = 'TEXT'
                    AND upper(r.value) = upper(${a}.isin)))))`;
}
