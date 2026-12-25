/**
 * Is there a corrigendum on file for this IPO that nobody has checked against the offer document?
 * A corrigendum can revise any figure the offer document prints (Apar Advertisers, 16 Dec 2026: issue
 * size and category share counts), so a reader of the older filing asks here before it writes one.
 *
 * Nothing records yet that a corrigendum was checked, so every one on file counts as unchecked. When
 * such a record exists, exclude the checked documents here and every caller follows.
 */
import { sql } from 'drizzle-orm';

export interface DocumentRef {
  type: string | null;
  url: string | null;
  title?: string | null;
}

/** Price band advertisements were once stored as ADDENDUM; they correct nothing. */
const PRICE_BAND_NAME = /price[\s_%20-]*band/i;

/** Some corrigenda are filed under the RHP type (Apar's BSE zip), so the file name counts too. */
export function isCorrigendum(document: DocumentRef): boolean {
  if (document.type === 'CORRIGENDUM' || /corrigend/i.test(document.url ?? '')) return true;
  return document.type === 'ADDENDUM' && !PRICE_BAND_NAME.test(`${document.url ?? ''} ${document.title ?? ''}`);
}

export async function hasUncheckedCorrigendum(
  db: { execute(query: ReturnType<typeof sql>): Promise<unknown> },
  ipoId: string
): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT d.type::text AS type, d.url, d.title FROM documents d
     WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE`);
  const rows = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as DocumentRef[];
  return rows.some(isCorrigendum);
}
