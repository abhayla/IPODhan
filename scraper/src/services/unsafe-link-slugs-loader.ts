// Hand tools read the unsafe-link set from the database (E1674). Kept apart from unsafe-link-slugs.ts so the passes,
// which import only the pure helpers, do not pull in the page-link loader.
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '@ipodhan/shared/db/schema';
import { foldListIdentity } from './list-name-fold.js';
import { loadPageLinkRows, reportPagesOf } from './chittorgarh-page-link.js';
import { planLinkedPageChecks } from './linked-page-check.js';
import { judgeLinkedChecks } from './page-link-judge.js';
import { countLinkVerdicts, unsafeLinkSlugs, unsafeVerdictCount } from './unsafe-link-slugs.js';
import type { LinkedPageVerdict } from './linked-page-check.js';

export interface UnsafeLinkVerdicts {
  /** Rows no step may write from. On a size mismatch this is EVERY linked row (fail closed). */
  slugs: ReadonlySet<string>;
  counts: Record<LinkedPageVerdict, number>;
  /** The set builder disagreed with the independent verdict count: every linked row is skipped. */
  sizeMismatch: boolean;
}

/** The set from ALL stored rows and the list read, never from the caller's own scope (a shared page needs every holder). */
export async function loadUnsafeLinkVerdicts(db: NodePgDatabase<typeof schema>, records: ReadonlyArray<Record<string, unknown>>): Promise<UnsafeLinkVerdicts> {
  const rows = await loadPageLinkRows(db);
  const pages = reportPagesOf(records);
  const checks = await judgeLinkedChecks({ db, checks: planLinkedPageChecks(rows, pages, foldListIdentity), pages, apply: false });
  const counts = countLinkVerdicts(checks);
  const expected = unsafeVerdictCount(counts);
  const built = unsafeLinkSlugs(checks);
  const sizeMismatch = built.size !== expected;
  return { slugs: sizeMismatch ? new Set(checks.map((c) => c.row.slug)) : built, counts, sizeMismatch };
}

/** Hand tools: the set only. */
export async function loadUnsafeLinkSlugs(db: NodePgDatabase<typeof schema>, records: ReadonlyArray<Record<string, unknown>>): Promise<ReadonlySet<string>> {
  return (await loadUnsafeLinkVerdicts(db, records)).slugs;
}
