/**
 * OD-317: a current IPO's final filing whose file was purged is downloaded again from its stored link,
 * so a reader fix can still reach it. Only the SAME bytes are kept (sha256): a link that now serves
 * something else, or nothing, is recorded on the document and asked again a day later.
 */
import { createHash } from 'node:crypto';
import logger from '../utils/logger.js';
import { extractPdfMembersFromZip } from './primary-source-discovery.js';
import type { StoreResult } from './document-store.js';

/** Downloads per run, so a restore never crowds out the reads themselves. */
export const PURGED_REFETCH_PER_RUN = 3;
export const PURGED_REFETCH_RETRY_MS = 24 * 60 * 60 * 1000;
/** Prefix of the reason written to `documents.extraction_error`, followed by `<ISO time> <reason>`. */
export const REFETCH_ERROR_PREFIX = 'refetch_failed: ';

export interface PurgedFinal {
  ipoId: string;
  documentId: string;
  type: string;
  sha256: string;
  url: string | null;
  lastError: string | null;
}

export function isRefetchDue(lastError: string | null, now: Date): boolean {
  if (!lastError?.startsWith(REFETCH_ERROR_PREFIX)) return true;
  const at = Date.parse(lastError.slice(REFETCH_ERROR_PREFIX.length).split(' ')[0]);
  return !Number.isFinite(at) || now.getTime() - at >= PURGED_REFETCH_RETRY_MS;
}

export interface DownloadResponse {
  status: number;
  body: Buffer;
}

/** The stored document's own bytes out of a download (bare PDF, or one member of an exchange zip). */
export function matchDownload(res: DownloadResponse, sha256: string): { pdf: Buffer } | { reason: string } {
  if (res.status < 200 || res.status >= 300) return { reason: `link_failed (HTTP ${res.status})` };
  const isZip = res.body.length > 4 && res.body.readUInt32LE(0) === 0x04034b50;
  const files = isZip ? extractPdfMembersFromZip(res.body).map((m) => m.content) : [res.body];
  const pdf = files.find((f) => createHash('sha256').update(f).digest('hex') === sha256);
  return pdf ? { pdf } : { reason: 'link_changed (the link no longer serves the file that was read)' };
}

export interface RefetchDeps {
  download: (url: string) => Promise<DownloadResponse>;
  store: (params: { ipoId: string; docType: string; pdf: Buffer; sha256: string }) => Promise<StoreResult>;
  /** Null clears the reason after a restore. */
  recordError: (doc: PurgedFinal, error: string | null) => Promise<void>;
  now?: () => Date;
}

export async function restorePurgedFinals(
  purged: readonly PurgedFinal[],
  deps: RefetchDeps
): Promise<{ restored: number; failed: number; waiting: number }> {
  const now = deps.now ?? (() => new Date());
  const due = purged.filter((d) => isRefetchDue(d.lastError, now()));
  const summary = { restored: 0, failed: 0, waiting: purged.length - Math.min(due.length, PURGED_REFETCH_PER_RUN) };
  for (const doc of due.slice(0, PURGED_REFETCH_PER_RUN)) {
    let reason: string;
    try {
      const got = doc.url ? matchDownload(await deps.download(doc.url.split('#')[0]), doc.sha256) : { reason: 'no_stored_link' };
      if ('pdf' in got) {
        const stored = await deps.store({ ipoId: doc.ipoId, docType: doc.type, pdf: got.pdf, sha256: doc.sha256 });
        if (stored.stored) {
          await deps.recordError(doc, null);
          summary.restored++;
          continue;
        }
        reason = 'store_full';
      } else {
        reason = (got as { reason: string }).reason;
      }
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    // Recorded for every failure, thrown or not: an unrecorded one would take a place on every run.
    try {
      await deps.recordError(doc, `${REFETCH_ERROR_PREFIX}${now().toISOString()} ${reason}`);
    } catch (error) {
      logger.warn({ documentId: doc.documentId, cause: error instanceof Error ? error.message : String(error) }, 'Could not record a failed download (non-fatal)');
    }
    summary.failed++;
    logger.warn({ ipoId: doc.ipoId, documentId: doc.documentId, type: doc.type, reason }, 'Purged final filing not restored (OD-317)');
  }
  if (purged.length > 0) logger.info(summary, 'Purged final filings of current IPOs (OD-317)');
  return summary;
}
