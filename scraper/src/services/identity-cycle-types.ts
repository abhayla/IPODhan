// What the identity step needs from outside, so a test can stand in for every read.
import type { Redis } from 'ioredis';
import type { BseScripMaster } from '../scrapers/bse-scrip-master.js';
import { reportPagesOf } from './chittorgarh-page-link.js';
import type { ReportPage } from './chittorgarh-page-link-plan.js';
import type { IdentityDb } from './identity-db.js';

export interface IdentityCycleDeps {
  db: IdentityDb;
  redis: Redis | null;
  now: Date;
  /** IST calendar day, yyyy-mm-dd. */
  today: string;
  logger: { info: (o: unknown, m: string) => void };
  notify: (title: string, body: string, dedupeKey: string) => Promise<boolean>;
  dailyDue: () => Promise<boolean>;
  markDailyRan: () => Promise<void>;
  fetchReport: () => Promise<ReadonlyArray<Record<string, unknown>>>;
  fetchScripMaster: () => Promise<BseScripMaster>;
  readBseIssueName?: (bseIpoNo: number) => Promise<string | null>;
}

export async function collectReportPagesFor(deps: IdentityCycleDeps): Promise<ReportPage[]> {
  const pages = reportPagesOf(await deps.fetchReport());
  if (pages.length === 0) throw new Error('report 82 gave no usable page');
  return pages;
}
