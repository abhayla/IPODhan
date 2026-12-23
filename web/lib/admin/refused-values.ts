/**
 * Values the checks refused (document reading PR 1d): every open refusal or failed read, so a person can see
 * what was kept off the site and why. Read only. A value the document does not print is not listed.
 */
import { sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';

export const REFUSED_LIST_LIMIT = 200;

export interface RefusedValueView {
  id: string;
  company: string;
  slug: string;
  status: string;
  field: string;
  rule: string;
  value: string | null;
  cause: string;
  occurredAt: string;
}

export async function listRefusedValues(): Promise<{ items: RefusedValueView[]; total: number }> {
  // IPOs a reader can act on come first, then the newest.
  const res = (await getDb().execute(sql`
    SELECT f.id::text AS id, i.company_name AS company, i.slug, i.status::text AS status,
           f.table_name AS "tableName", f.field_name AS "fieldName", f.rule_id AS "ruleId",
           f.extracted_value AS value, f.cause, f.occurred_at::text AS "occurredAt", count(*) OVER () AS total
      FROM field_extraction_failures f JOIN ipos i ON i.id = f.ipo_id
     WHERE f.resolved_at IS NULL AND f.rule_id <> 'NOT_PRINTED'
     ORDER BY (i.status IN ('UPCOMING', 'OPEN', 'CLOSED')) DESC, f.occurred_at DESC
     LIMIT ${REFUSED_LIST_LIMIT}`)) as unknown;
  const rows = (res as { rows?: Array<Record<string, unknown>> }).rows ?? (res as Array<Record<string, unknown>>);
  return {
    total: Number(rows[0]?.total ?? 0),
    items: rows.map((r) => ({
      id: String(r.id),
      company: String(r.company),
      slug: String(r.slug),
      status: String(r.status),
      field: `${r.tableName}.${r.fieldName}`,
      rule: String(r.ruleId),
      value: (r.value as string | null) ?? null,
      cause: String(r.cause),
      // Stored times are naive UTC: read as text and marked UTC, never through the server's local zone.
      occurredAt: new Date(`${String(r.occurredAt).replace(' ', 'T')}Z`).toISOString(),
    })),
  };
}
