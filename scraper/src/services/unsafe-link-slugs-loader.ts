// Hand tools read the unsafe-link set from the database (E1674). Kept apart from unsafe-link-slugs.ts so the passes,
// which import only the pure helpers, do not pull in the page-link loader.
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '@ipodhan/shared/db/schema';
import { foldCompanyIdentity } from '@ipodhan/shared/utils/company-identity-fold';
import { loadPageLinkRows, reportPagesOf } from './chittorgarh-page-link.js';
import { planLinkedPageChecks } from './linked-page-check.js';
import { unsafeLinkSlugs } from './unsafe-link-slugs.js';

/** Hand tools: the set from ALL stored rows and the list read, never from the tool's own scope (a shared page needs every holder). */
export async function loadUnsafeLinkSlugs(db: NodePgDatabase<typeof schema>, records: ReadonlyArray<Record<string, unknown>>): Promise<ReadonlySet<string>> {
  const rows = await loadPageLinkRows(db);
  return unsafeLinkSlugs(planLinkedPageChecks(rows, reportPagesOf(records), foldCompanyIdentity));
}
