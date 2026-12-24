/**
 * OD-321: a final offer document that is linked but was never read, on an IPO past the live window.
 * Discovery downloads live-window IPOs only and the extraction-only pass reads stored files only, so
 * nothing ever picked these up (75 IPOs on production, 24 Dec 2026). This is the owner's night job
 * for old IPOs (OD-19): latest closed first, at most 10 a night, never repeating a settled outcome.
 */
import { THIRD_PARTY_URL_PATTERN } from '@ipodhan/shared/utils/third-party-hosts';
import { documentExtractionBlocked } from './filing-auto-persist.js';
import type { FetchAttempt } from '@ipodhan/shared/repositories/document-fetch-state-repository';

export const LINKED_DOC_IPOS_PER_NIGHT = 10;
/** A link that did not answer is asked this many nights per reader version. */
export const LINKED_DOC_MAX_TRIES = 3;

export interface LinkedDocRow {
  ipoId: string;
  companyName: string;
  slug: string | null;
  symbol: string | null;
  segment: string | null;
  cin: string | null;
  openDate: string | Date | null;
  closeDate: string | Date | null;
  listingDate: string | Date | null;
  documentId: string;
  type: string;
  url: string;
  exchange: string | null;
  sha256: string | null;
  extractionStatus: string | null;
  extractionError: string | null;
  retryCount: number;
}

export interface LinkedDocIpo {
  ipoId: string;
  closeDate: LinkedDocRow['closeDate'];
  docs: LinkedDocRow[];
}

export type LinkedFetchOutcome = 'link_dead' | 'unreachable' | 'scan' | 'refused' | 'store_full';
export type LinkedOutcome = LinkedFetchOutcome | 'read' | 'read_refused' | 'stored_unread' | 'error';

const MARK_RE = /^linked_fetch:([a-z_]+) tries=(\d+) at=([^;]+); ?/;

export function parseLinkedFetch(error: string | null | undefined): { outcome: string; tries: number; version: string } | null {
  const m = MARK_RE.exec(error ?? '');
  return m ? { outcome: m[1], tries: Number(m[2]), version: m[3] } : null;
}

/** The mark goes in front so the version tags other readers parse at the end of the text survive. */
export function markLinkedFetch(previous: string | null, outcome: LinkedFetchOutcome, version: string): string {
  const before = parseLinkedFetch(previous);
  const tries = before && before.version === version ? before.tries + 1 : 1;
  return `linked_fetch:${outcome} tries=${tries} at=${version}; ${(previous ?? '').replace(MARK_RE, '')}`.slice(0, 1000);
}

function settled(error: string | null, version: string): boolean {
  const mark = parseLinkedFetch(error);
  if (!mark || mark.version !== version) return false;
  return mark.outcome !== 'unreachable' || mark.tries >= LINKED_DOC_MAX_TRIES;
}

const thirdParty = new RegExp(THIRD_PARTY_URL_PATTERN, 'i');
/** For ordering only: a pg date arrives as a local-midnight Date, a text date sorts as it is. */
const at = (v: LinkedDocRow['closeDate']): number => (!v ? 0 : v instanceof Date ? v.getTime() : Date.parse(v));

export function selectLinkedFinalDocs(
  rows: LinkedDocRow[],
  options: { version: string; hasFile: (row: LinkedDocRow) => boolean }
): LinkedDocIpo[] {
  const byIpo = new Map<string, LinkedDocIpo>();
  for (const row of rows) {
    if (thirdParty.test(row.url) || settled(row.extractionError, options.version)) continue;
    // A file still on disk is the extraction-only pass's work (OD-98).
    if (row.sha256 && options.hasFile(row)) continue;
    const gate = documentExtractionBlocked(
      {
        extractionStatus: row.extractionStatus,
        extractionError: row.extractionError,
        retryCount: row.retryCount,
        updatedAt: null,
        sha256: row.sha256,
      },
      options.version
    );
    if (row.sha256 && gate.blocked) continue;
    const ipo = byIpo.get(row.ipoId) ?? { ipoId: row.ipoId, closeDate: row.closeDate, docs: [] };
    ipo.docs.push(row);
    byIpo.set(row.ipoId, ipo);
  }
  const ipos = [...byIpo.values()];
  for (const ipo of ipos) ipo.docs.sort((a, b) => Number(a.type !== 'PROSPECTUS') - Number(b.type !== 'PROSPECTUS'));
  return ipos.sort((a, b) => at(b.closeDate) - at(a.closeDate) || a.ipoId.localeCompare(b.ipoId));
}

/**
 * Where the bytes come from, for the identity check: a copy off the exchange and SEBI hosts must
 * prove itself by CIN or date, whatever exchange column the row carries.
 */
export function linkSource(row: Pick<LinkedDocRow, 'url'>): 'NSE' | 'BSE' | 'SEBI' | 'COMPANY' {
  let host = '';
  try {
    host = new URL(row.url).hostname.toLowerCase();
  } catch {
    return 'COMPANY';
  }
  const on = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (on('sebi.gov.in')) return 'SEBI';
  if (on('nseindia.com')) return 'NSE';
  if (on('bseindia.com') || on('bsesme.com')) return 'BSE';
  return 'COMPANY';
}

export function fetchOutcomeFromAttempts(attempts: Array<Pick<FetchAttempt, 'outcome' | 'http'>>): LinkedFetchOutcome {
  if (attempts.some((a) => a.outcome === 'store_full')) return 'store_full';
  const last = [...attempts].reverse().find((a) => /^rejected:|^identity_|refus/i.test(a.outcome));
  if (!last) return 'unreachable';
  if (last.outcome === 'rejected:unreadable_cover' || last.outcome === 'rejected:unreadable_pdf') return 'scan';
  if (last.outcome === 'rejected:http_error') {
    return last.http === 404 || last.http === 410 ? 'link_dead' : 'unreachable';
  }
  if (last.outcome === 'rejected:html_body') return 'link_dead';
  return 'refused';
}

export interface LinkedFinalDocDeps {
  loadRows: () => Promise<LinkedDocRow[]>;
  version: string;
  hasFile: (row: LinkedDocRow) => boolean;
  /** Null when another process holds the extraction lock. */
  acquireLock: () => Promise<(() => Promise<void>) | null>;
  fetch: (ipo: LinkedDocIpo, doc: LinkedDocRow) => Promise<{ stored: boolean; attempts: Array<Pick<FetchAttempt, 'outcome' | 'http'>> }>;
  /** Reads the IPO's stored documents and returns the fetched row's status afterwards. */
  read: (doc: LinkedDocRow) => Promise<{ status: string | null }>;
  mark: (doc: LinkedDocRow, outcome: LinkedFetchOutcome) => Promise<void>;
  now: () => number;
  deadlineMs: number;
  cap: number;
  log?: (ipo: LinkedDocRow, outcome: LinkedOutcome, detail?: string) => void;
}

export interface LinkedFinalDocSummary {
  queued: number;
  attempted: number;
  outcomes: Partial<Record<LinkedOutcome, number>>;
  stopped?: 'deadline' | 'locked' | 'store_full';
}

export async function runLinkedFinalDocBackfill(deps: LinkedFinalDocDeps): Promise<LinkedFinalDocSummary> {
  const queue = selectLinkedFinalDocs(await deps.loadRows(), deps);
  const summary: LinkedFinalDocSummary = { queued: queue.length, attempted: 0, outcomes: {} };
  const count = (doc: LinkedDocRow, outcome: LinkedOutcome, detail?: string) => {
    summary.outcomes[outcome] = (summary.outcomes[outcome] ?? 0) + 1;
    deps.log?.(doc, outcome, detail);
  };

  for (const ipo of queue.slice(0, deps.cap)) {
    if (deps.now() >= deps.deadlineMs) {
      summary.stopped = 'deadline';
      break;
    }
    const release = await deps.acquireLock();
    if (!release) {
      summary.stopped = 'locked';
      break;
    }
    summary.attempted++;
    let current = ipo.docs[0];
    try {
      for (const doc of ipo.docs) {
        current = doc;
        const fetched = await deps.fetch(ipo, doc);
        if (!fetched.stored) {
          const outcome = fetchOutcomeFromAttempts(fetched.attempts);
          if (outcome === 'store_full') {
            summary.stopped = 'store_full';
          } else {
            await deps.mark(doc, outcome);
          }
          count(doc, outcome, fetched.attempts.map((a) => a.outcome).join(' | '));
          if (summary.stopped) break;
          continue;
        }
        const { status } = await deps.read(doc);
        count(doc, status === 'COMPLETED' ? 'read' : status === 'PENDING' ? 'stored_unread' : 'read_refused');
        break;
      }
    } catch (error) {
      count(current, 'error', error instanceof Error ? error.message : String(error));
    } finally {
      await release();
    }
    if (summary.stopped) break;
  }
  return summary;
}
