// What the identity step needs from outside, so a test can stand in for every read.
import type { Redis } from 'ioredis';
import type { BseScripMaster } from '../scrapers/bse-scrip-master.js';
import type { NseMasterIndex } from '../scrapers/nse-equity-master.js';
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
  /** A prior year that could not be read is reported through `onFailedYears`; the years read are still returned. */
  fetchReport: (lookbackDays: number, onFailedYears?: (years: number[]) => void) => Promise<ReadonlyArray<Record<string, unknown>>>;
  fetchNseMaster: () => Promise<NseMasterIndex>;
  fetchScripMaster: () => Promise<BseScripMaster>;
  /** Defaults to the live read of BSE's daily file. */
  fetchTrustUnits?: typeof import('../scrapers/bse-trust-units.js').fetchBseTrustUnits;
  /** Defaults to the live read of the exchanges' daily files. */
  fetchDailyFile?: typeof import('../scrapers/exchange-daily-file.js').fetchDailyFile;
  readBseIssueName?: (bseIpoNo: number) => Promise<string | null>;
}

export async function collectReportPagesFor(deps: IdentityCycleDeps, lookbackDays: number, onFailedYears?: (years: number[]) => void): Promise<ReportPage[]> {
  const pages = reportPagesOf(await deps.fetchReport(lookbackDays, onFailedYears));
  if (pages.length === 0) throw new Error('report 82 gave no usable page');
  return pages;
}

/** A held-claim notice counts as sent only when the notifier took it; a refusal is logged with its cause and retried. */
export const ownerNotice = (
  send: (severity: 'P2', title: string, opts: { body: string; type: string; dedupeKey: string }) => Promise<{ sent: boolean; reason?: string }>,
  warn: (o: unknown, m: string) => void
): IdentityCycleDeps['notify'] => async (title, body, dedupeKey) => {
  const result = await send('P2', title, { body, type: 'identity-hold', dedupeKey });
  if (!result.sent) warn({ reason: result.reason, dedupeKey }, 'Identity holds: notice not delivered');
  return result.sent;
};
