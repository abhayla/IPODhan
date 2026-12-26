/**
 * Item 9 — the corrigendum step of the document cycle (OD-90, spec section 2.5.5 as amended).
 *
 * A stored CORRIGENDUM is read ONCE per document (its sha256 names the stored file; a new file is
 * a new document row), never on a timer (OD-33, F-151/F-152): text layer first, OCR only for a
 * page with no usable text (`read_corrigendum_pages.py`, same order as `extract_filing.py`). Its
 * correction sentences become SUGGESTIONS in the admin conflicts queue. This step writes NO field:
 * the admin accepts a suggestion (an ADMIN write) or dismisses it.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, recordCorrigendumSuggestions, type CorrigendumPage, type RecordResult } from '@ipodhan/shared';
import { documentPages } from '@ipodhan/shared/db/schema';
import { sql } from 'drizzle-orm';
import logger from '../utils/logger.js';
import { EXTRACTOR_BUSY_EXIT_CODE, withLowPriority } from '../utils/low-priority-spawn.js';
import { pythonBin } from '../utils/python-bin.js';

export const CORRIGENDUM_DOC_TYPE = 'CORRIGENDUM';
export const CORRIGENDUM_READER_VERSION = 'read_corrigendum_pages.py@2026-09-24';

export function corrigendumReaderScriptPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, '..', '..', 'scripts', 'read_corrigendum_pages.py');
}

export type CorrigendumPageReader = (pdfPath: string) => Promise<CorrigendumPage[]>;

/**
 * #151 round 3 (W-178c): the reader exited EXTRACTOR_BUSY_EXIT_CODE - another extractor (either
 * slot's) holds the box lock. Not a failure of the document: the caller leaves it untouched and
 * ends the pass, exactly like a busy `extract_filing.py`.
 */
export class CorrigendumReaderBusyError extends Error {
  readonly busy = true;
  constructor() {
    super('corrigendum reader skipped this cycle: another extractor holds the box lock (W-178c)');
    this.name = 'CorrigendumReaderBusyError';
  }
}

export function isCorrigendumReaderBusy(error: unknown): error is CorrigendumReaderBusyError {
  return error instanceof CorrigendumReaderBusyError;
}

/**
 * Spawns the python page reader. Throws with the reader's own cause on any failure (signal-ownership R6).
 *
 * #151 round 3: spawned through `withLowPriority` (nice), the same as `extract_filing.py` and
 * `anchor_report_text.py`, and the reader itself takes the cross-slot fcntl box lock
 * (`scripts/box_lock.py`); exit 75 becomes CorrigendumReaderBusyError.
 */
export const defaultCorrigendumPageReader: CorrigendumPageReader = async (pdfPath) => {
  const wrapped = withLowPriority(pythonBin(), [corrigendumReaderScriptPath(), pdfPath]);
  const run = spawnSync(wrapped.bin, wrapped.args, {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 15 * 60 * 1000,
  });
  if (run.error) throw new Error(`corrigendum reader could not start: ${run.error.message}`);
  if (run.status === EXTRACTOR_BUSY_EXIT_CODE) throw new CorrigendumReaderBusyError();
  const out = (run.stdout ?? '').trim();
  let parsed: { pages?: CorrigendumPage[]; error?: string } = {};
  try {
    parsed = out ? JSON.parse(out) : {};
  } catch {
    throw new Error(`corrigendum reader printed no JSON (exit ${run.status}): ${(run.stderr ?? '').slice(-500)}`);
  }
  if (run.status !== 0 || parsed.error || !Array.isArray(parsed.pages)) {
    throw new Error(parsed.error ?? `corrigendum reader exit ${run.status}: ${(run.stderr ?? '').slice(-500)}`);
  }
  return parsed.pages;
};

/** A read with no text on any page is not a read: the notice stays unread and is tried again. */
export const MAX_NOTICE_READ_ATTEMPTS = 3;
export const NOTICE_READ_RETRY_GAP_MS = 6 * 60 * 60 * 1000;
export const EMPTY_NOTICE_READ_MARKER = 'corrigendum_empty_read';

export class CorrigendumEmptyReadError extends Error {
  constructor() {
    super('the reader found no text on any page of the notice');
    this.name = 'CorrigendumEmptyReadError';
  }
}

export type CorrigendumSuggestionRunner = (args: {
  ipoId: string;
  documentId: string;
  pdfPath: string;
  /** On the last attempt an empty read opens a queue item instead of throwing. */
  lastAttempt?: boolean;
}) => Promise<RecordResult & { unreadable?: boolean }>;

/**
 * One row per page, so a later reading must not be dropped or overwrite what is there: text replaces an
 * empty page, a blank read changes nothing, and different text is added below the earlier reading.
 */
export async function storeNoticePages(documentId: string, pages: CorrigendumPage[], database: typeof db = db): Promise<void> {
  await database
    .insert(documentPages)
    .values(pages.map((p) => ({ documentId, pageNumber: p.page, text: p.text })))
    .onConflictDoUpdate({
      target: [documentPages.documentId, documentPages.pageNumber],
      set: {
        text: sql`CASE WHEN ${documentPages.text} ~ '\\S'
          THEN ${documentPages.text} || E'\\n\\n--- later reading ---\\n' || excluded.text
          ELSE excluded.text END`,
      },
      setWhere: sql`excluded.text ~ '\\S' AND position(excluded.text in ${documentPages.text}) = 0`,
    });
}

/** Read one stored corrigendum and record its suggestions. Idempotent per document. */
export function buildCorrigendumSuggestionRunner(
  readPages: CorrigendumPageReader = defaultCorrigendumPageReader,
  database: Parameters<typeof recordCorrigendumSuggestions>[0] = db as never,
  storePages: (documentId: string, pages: CorrigendumPage[]) => Promise<void> = storeNoticePages
): CorrigendumSuggestionRunner {
  return async ({ ipoId, documentId, pdfPath, lastAttempt }) => {
    const pages = await readPages(pdfPath);
    const unreadable = !pages.some((p) => /\S/.test(p.text));
    if (unreadable && !lastAttempt) throw new CorrigendumEmptyReadError();
    // The page text is kept so the admin can read the notice beside our figure (OD-339).
    await storePages(
      documentId,
      pages.length > 0 ? pages : [{ page: 1, text: '', ocr: false }]
    );
    const result = await recordCorrigendumSuggestions(database, {
      ipoId,
      documentId,
      pages: unreadable
        ? [{ page: 1, ocr: false, text: `This notice could not be read: ${MAX_NOTICE_READ_ATTEMPTS} reads found no text. Open the PDF and check it.` }]
        : pages,
    });
    return unreadable ? { ...result, unreadable } : result;
  };
}
