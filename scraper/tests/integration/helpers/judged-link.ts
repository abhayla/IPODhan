// OD-252: a repair or fill writes from a stored Chittorgarh link only when the link is judged safe. These fixtures
// test the write logic, so their rows are given what a safe live row has: a second identifier (an ISIN) and, for a
// page the test's list read does not hold, the verdict the daily cycle would have stored after reading the page.
import { createHash } from 'node:crypto';

/** The ISIN `judgedLinks` gives a slug: put it in the list record when the stored dates differ from the page's. */
export const testIsin = (slug: string): string => `INE${createHash('md5').update(slug).digest('hex').slice(0, 9).toUpperCase()}`;

export async function judgedLinks(exec: (statement: string) => Promise<unknown>, slugPrefix: string): Promise<void> {
  if (!/^[a-z0-9-]+$/.test(slugPrefix)) throw new Error(`judgedLinks: unsafe slug prefix ${slugPrefix}`);
  await exec(`UPDATE ipos SET isin = 'INE' || upper(substr(md5(slug), 1, 9)) WHERE slug LIKE '${slugPrefix}%' AND verifier_url IS NOT NULL`);
  await exec(`INSERT INTO identity_link_verdicts (ipo_id, page_id, page_verdict, judged_at)
    SELECT id, substring(verifier_url from '/([0-9]+)/?$'), 'PASS', now() FROM ipos
     WHERE slug LIKE '${slugPrefix}%' AND substring(verifier_url from '/([0-9]+)/?$') IS NOT NULL
    ON CONFLICT (ipo_id) DO UPDATE SET page_id = excluded.page_id, page_verdict = 'PASS', judged_at = now()`);
}
