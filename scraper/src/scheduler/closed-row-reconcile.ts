/**
 * OD-187: the daily reconcile of stored rows against Chittorgarh's IPO list, for EVERY status.
 *
 * The list scraper reads the list for UPCOMING and OPEN IPOs only, so anything the list says after an
 * issue closes never reached the row: the page link, the final issue size, the final dates. Each of
 * those was repaired once by a hand-started tool on 2026-12-13; this step runs the same decision
 * functions every day, so a new IPO needs no tool run.
 *
 * Steps are added here one at a time, each behind its own verdict. Order matters: the page link is
 * the identity every later step keys on, so it runs first.
 */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '@ipodhan/shared/db/schema';
import type { Redis } from 'ioredis';
import { runPageLinkPass, type PageLinkPassResult } from '../services/chittorgarh-page-link.js';

/** Written to `ipo_source_keys.bound_by`, so a daily link and a hand-run link can be told apart. */
export const CLOSED_ROW_RECONCILE_JOB = 'closed-row-reconcile';

export interface ClosedRowReconcileDeps {
  db: NodePgDatabase<typeof schema>;
  redis: Redis | null;
  /** One read of report 82 (the caller's row floor has already refused a short read). */
  fetchReport: () => Promise<ReadonlyArray<Record<string, unknown>>>;
  /** Fewer rows than this is a short read, not a quiet year: nothing is judged against it. */
  minReportRows: number;
  logger: { info: (obj: object, msg: string) => void; warn: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void };
}

export interface ClosedRowReconcileResult {
  success: boolean;
  errors: string[];
  pageLink?: Pick<PageLinkPassResult, 'counts' | 'linked' | 'linkedSlugs' | 'changedSinceRead' | 'failed' | 'failedSlugs'>;
}

export async function runClosedRowReconcile(deps: ClosedRowReconcileDeps): Promise<ClosedRowReconcileResult> {
  const records = await deps.fetchReport();
  if (records.length < deps.minReportRows) {
    return { success: false, errors: [`closed-row reconcile: report 82 returned ${records.length} rows (floor ${deps.minReportRows}); nothing judged against a short list`] };
  }
  const errors: string[] = [];
  const link = await runPageLinkPass({
    db: deps.db,
    redis: deps.redis,
    records,
    apply: true,
    boundBy: CLOSED_ROW_RECONCILE_JOB,
    onError: (d, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      deps.logger.error(
        { slug: d.row.slug, ipoId: d.row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code },
        'Closed-row reconcile: page link write failed'
      );
    },
  });
  const pageLink = { counts: link.counts, linked: link.linked, linkedSlugs: link.linkedSlugs, changedSinceRead: link.changedSinceRead, failed: link.failed, failedSlugs: link.failedSlugs };
  deps.logger.info({ reportRows: records.length, pages: link.pages, ...pageLink }, 'Closed-row reconcile: page link pass complete');
  if (link.failed > 0) errors.push(`closed-row reconcile: page link write failed for ${link.failedSlugs.join(', ')}`);
  return { success: errors.length === 0, errors, pageLink };
}
