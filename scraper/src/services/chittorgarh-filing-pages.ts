import { sql } from 'drizzle-orm';
import type { FilingPages } from './chittorgarh-filing-proof.js';

/**
 * D104: the stored text of this IPO's own RHP and prospectus, one entry per page, the RHP first. Empty when no text
 * is stored, which leaves every figure that needs proof blank.
 */
export async function loadFilingPages(dbx: { execute(query: ReturnType<typeof sql>): Promise<unknown> }, ipoId: string): Promise<FilingPages> {
  const result = (await dbx.execute(sql`
    select p.text from document_pages p join documents d on d.id = p.document_id
     where d.ipo_id = ${ipoId}::uuid and d.is_active and d.type::text in ('RHP', 'PROSPECTUS')
     order by (d.type::text = 'RHP') desc, d.id, p.page_number`)) as { rows: Array<{ text: string }> };
  return result.rows.map((r) => r.text);
}
