// Hand tools that write from a row's stored Chittorgarh page need the same unsafe-link set as the daily job (E1675, OD-204).
// The set is only as good as the list read behind it: an empty or short list marks every link PAGE_NOT_IN_LIST and the set
// comes out empty, so a short read must stop the tool, never pass as "nothing unsafe".
import fs from 'node:fs';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '@ipodhan/shared/db/schema';
import { REPORT82_MIN_ROWS } from '../../src/services/chittorgarh-issue-type-job.js';
import { loadUnsafeLinkVerdicts } from '../../src/services/unsafe-link-slugs-loader.js';
import { fetchReport82CurrentYear } from './chittorgarh-report82-discovery.js';

const CATEGORIES = ['mainboard', 'sme'] as const;

/** Every year x category of report 82 (or a saved copy), refusing a year that returns nothing. */
export async function readReport82ForLinkCheck(years: readonly number[], reportFile?: string): Promise<Array<Record<string, unknown>>> {
  if (reportFile) return JSON.parse(fs.readFileSync(reportFile, 'utf8')) as Array<Record<string, unknown>>;
  const all: Array<Record<string, unknown>> = [];
  for (const year of years) {
    for (const category of CATEGORIES) {
      const rows = (await fetchReport82CurrentYear(category, year)) as Array<Record<string, unknown>>;
      if (rows.length === 0) throw new Error(`report 82 ${year} ${category} returned no rows; refusing to build the unsafe-link set from a partial list`);
      all.push(...rows);
    }
  }
  return all;
}

/** The set the tool skips. Throws on a short read; a size mismatch is already fail-closed inside the loader (every linked row). */
export async function unsafeSetForTool(db: NodePgDatabase<typeof schema>, records: ReadonlyArray<Record<string, unknown>>, tool: string): Promise<ReadonlySet<string>> {
  if (records.length < REPORT82_MIN_ROWS) {
    throw new Error(`${tool}: report 82 gave ${records.length} rows, below the floor of ${REPORT82_MIN_ROWS}; refusing, the unsafe-link set cannot be built from a short list`);
  }
  const v = await loadUnsafeLinkVerdicts(db, records);
  console.log(`${tool}: stored page link verdicts ${JSON.stringify(v.counts)}; unsafe-link rows skipped ${v.slugs.size}${v.sizeMismatch ? ' (SET SIZE MISMATCH: every linked row skipped)' : ''}`);
  return v.slugs;
}
