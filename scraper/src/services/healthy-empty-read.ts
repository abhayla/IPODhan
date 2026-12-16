/**
 * E-aggregator-quiet-week: a status-restricted source run (the Chittorgarh list scrape reads the whole
 * year but may only touch UPCOMING/OPEN rows) legitimately processes 0 rows when no IPO is upcoming or
 * open. That is a healthy read, not a dead source, so it must not feed the zero-yield DEGRADED streak
 * (which would page the owner every hour for a quiet week through the freshness limit).
 *
 * Healthy only when the database itself holds NO IPO in the allowed statuses (a source that simply stopped
 * listing an in-scope IPO is a dead read, not a quiet week; review R1845-1), the source returned rows, every one
 * was skipped by the status restriction alone, nothing failed and no scrape error was recorded. A read that returned no rows, or any error, stays a strike.
 */
export interface HealthyEmptyReadInput {
  statusRestricted: boolean;
  /** IPOs the database holds in the allowed statuses; null when the count could not be read (fail closed). */
  inScopeDbCount: number | null;
  scrapedRows: number;
  statusRestrictedSkips: number;
  iposProcessed: number;
  iposFailed: number;
  errorCount: number;
}

export function isHealthyEmptyRead(i: HealthyEmptyReadInput): boolean {
  return (
    i.statusRestricted &&
    i.inScopeDbCount === 0 &&
    i.scrapedRows > 0 &&
    i.statusRestrictedSkips === i.scrapedRows &&
    i.iposProcessed === 0 &&
    i.iposFailed === 0 &&
    i.errorCount === 0
  );
}
