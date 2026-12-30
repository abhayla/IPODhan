/**
 * Local PDF store for downloaded filings — T-403 WP B storage + purge (D4).
 *
 * Layout:   $PROSPECTUS_STORE_DIR/<ipo_id>/<doc_type>-<sha8>.pdf
 *
 * Three properties this module is responsible for:
 *
 *  1. A reader never sees a half-written file. Bytes go to `<name>.tmp-<pid>`
 *     and are then `rename`d, which is atomic within a filesystem. The previous
 *     code had no store at all; a naive `writeFile` would let the extractor
 *     (WP C) open a truncated PDF on a crash.
 *  2. The disk cannot fill. `PROSPECTUS_STORE_MAX_GB` (default 5) and the
 *     disk's own free space (5 GB must remain) are checked BEFORE a write; the
 *     write is REFUSED. The discovery runner tells the owner of a refusal and of
 *     a store at 80% or more. IPODhan has been here: the 2026-06-13 VPS incident took prod's DB,
 *     SSH and runner down because a deploy-backup filled the disk.
 *  3. Files are transient, rows are permanent. `purgeIpoDocuments` deletes the
 *     IPO's DIRECTORY once `close_date + PROSPECTUS_RETENTION_DAYS` has passed
 *     (or on withdrawal). D292: more than one calendar month after close it goes
 *     whatever held it (`closed-ipo-removal.ts`). The purge never touches the database — the `documents` and
 *     `document_fetch_state` rows, and everything extracted from the PDF,
 *     survive. We keep what we learned, not the 23 MB we learned it from.
 *
 * Non-fatal by discipline (`non-fatal-side-effects.md`): purge failures are
 * logged and returned, never thrown into the cycle.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import logger from '../utils/logger.js';
import { closedRemovalVerdict, type ClosedRemovalVerdict } from './closed-ipo-removal.js';

export const DEFAULT_RETENTION_DAYS = 7;

/**
 * Hard ceiling on keeping a downloaded-but-unread filing (T-403 M7).
 *
 * The soft retention (7 days after close) assumes the document has been read.
 * Deleting a FOUND-but-unextracted file at 7 days would throw away the only
 * copy of something we fetched and never used — and WP C would have to re-fetch
 * it from an exchange that has often already taken it down. So an unread file is
 * kept longer. It is not kept FOREVER: RHPs are 15-25 MB, and this project has
 * already lost prod's database, SSH and runner to a full disk once (2026-06-13),
 * so 30 days is the point where disk safety outranks the unread copy.
 */
export const DEFAULT_MAX_RETENTION_DAYS = 30;
export const DEFAULT_MAX_STORE_GB = 5;
const BYTES_PER_GB = 1024 * 1024 * 1024;
/** A write is refused if it would leave the disk with less than this: the database shares it. */
export const MIN_FREE_DISK_BYTES = 5 * BYTES_PER_GB;
export const STORE_WARN_FRACTION = 0.8;

/** Root of the local store. Overridable per environment/slot. */
export function getStoreDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.PROSPECTUS_STORE_DIR;
  if (configured && configured.trim() !== '') return configured.trim();
  // Default mirrors the deploy layout: a `prospectus/<slot>` dir beside the app.
  const slot = env.DEPLOY_SLOT && env.DEPLOY_SLOT.trim() !== '' ? env.DEPLOY_SLOT.trim() : 'default';
  return path.join(process.cwd(), 'prospectus', slot);
}

export function getMaxRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.PROSPECTUS_MAX_RETENTION_DAYS);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_RETENTION_DAYS;
}

export function getRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.PROSPECTUS_RETENTION_DAYS);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_RETENTION_DAYS;
}

export function getMaxStoreBytes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.PROSPECTUS_STORE_MAX_GB);
  return (Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_STORE_GB) * BYTES_PER_GB;
}

/** `<doc_type>-<first 8 hex of sha256>.pdf` — stable, collision-resistant, greppable. */
export function documentFileName(docType: string, sha256: string): string {
  return `${docType}-${sha256.slice(0, 8)}.pdf`;
}

/** Absolute path a document will occupy. Pure — computes, never creates. */
export function documentPath(
  ipoId: string,
  docType: string,
  sha256: string,
  storeDir: string = getStoreDir()
): string {
  return path.join(storeDir, ipoId, documentFileName(docType, sha256));
}

/** Total bytes currently held under `storeDir`. 0 when the store does not exist. */
export async function getStoreSizeBytes(storeDir: string = getStoreDir()): Promise<number> {
  let total = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return; // missing or unreadable directory contributes nothing
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        try {
          total += (await fsp.stat(full)).size;
        } catch {
          /* raced with a purge — ignore */
        }
      }
    }
  };
  await walk(storeDir);
  return total;
}

/**
 * N3: cached total bytes per store directory.
 *
 * `getStoreSizeBytes` walks the whole tree, and the cap check runs before EVERY
 * write — so a cycle storing 10 documents re-walked a multi-gigabyte directory
 * 10 times. The cache is seeded by one walk and then adjusted by the deltas we
 * ourselves cause (a write adds, a purge subtracts), with a short TTL so an
 * external change is picked up rather than trusted forever.
 */
const storeSizeCache = new Map<string, { bytes: number; at: number }>();
const STORE_SIZE_TTL_MS = 60_000;

async function cachedStoreSize(storeDir: string): Promise<number> {
  const hit = storeSizeCache.get(storeDir);
  if (hit && Date.now() - hit.at < STORE_SIZE_TTL_MS) return hit.bytes;
  const bytes = await getStoreSizeBytes(storeDir);
  storeSizeCache.set(storeDir, { bytes, at: Date.now() });
  return bytes;
}

/** Adjust the cached size after a write or a purge, keeping the TTL window. */
function adjustCachedStoreSize(storeDir: string, delta: number): void {
  const hit = storeSizeCache.get(storeDir);
  if (!hit) return;
  storeSizeCache.set(storeDir, { bytes: Math.max(0, hit.bytes + delta), at: hit.at });
}

/** Drop the cache for a directory — used by tests and after an external change. */
export function resetStoreSizeCache(storeDir?: string): void {
  if (storeDir) storeSizeCache.delete(storeDir);
  else storeSizeCache.clear();
}

/** Free bytes on the disk that will hold `dir` (its nearest existing parent). Null when unreadable. */
async function freeDiskBytes(dir: string): Promise<number | null> {
  try {
    const st = await fsp.statfs(dir);
    return st.bavail * st.bsize;
  } catch (error) {
    const parent = path.dirname(dir);
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && parent !== dir) return freeDiskBytes(parent);
    logger.warn({ dir, cause: error instanceof Error ? error.message : String(error) }, 'Could not read free disk space');
    return null;
  }
}

export type StoreResult =
  | { stored: true; filePath: string; bytes: number; sha256: string; alreadyPresent: boolean; nearlyFull?: string }
  | { stored: false; reason: 'store_full'; detail: string };

/**
 * Write a verified PDF into the store, atomically.
 *
 * Idempotent by content: the file name carries the sha256 prefix, so re-storing
 * the same document is a no-op and returns `alreadyPresent: true` — the matrix
 * R3 case ("link URL changed but the hash is identical: no re-download, no
 * re-extract") costs nothing here.
 */
export async function storeDocument(params: {
  ipoId: string;
  docType: string;
  pdf: Buffer;
  sha256?: string;
  storeDir?: string;
  maxStoreBytes?: number;
  minFreeDiskBytes?: number;
}): Promise<StoreResult> {
  const storeDir = params.storeDir ?? getStoreDir();
  const maxBytes = params.maxStoreBytes ?? getMaxStoreBytes();
  const sha256 = params.sha256 ?? createHash('sha256').update(params.pdf).digest('hex');
  const filePath = documentPath(params.ipoId, params.docType, sha256, storeDir);

  if (fs.existsSync(filePath)) {
    return { stored: true, filePath, bytes: params.pdf.length, sha256, alreadyPresent: true };
  }

  // Both checks BEFORE the write, not after: the point is to never exceed them.
  const currentBytes = await cachedStoreSize(storeDir);
  const freeBytes = await freeDiskBytes(storeDir);
  const minFree = params.minFreeDiskBytes ?? MIN_FREE_DISK_BYTES;
  let detail: string | null = null;
  if (currentBytes + params.pdf.length > maxBytes) {
    detail =
      `document store is full: ${currentBytes} bytes held + ${params.pdf.length} incoming ` +
      `exceeds the ${maxBytes}-byte cap (PROSPECTUS_STORE_MAX_GB) at ${storeDir}`;
  } else if (freeBytes !== null && freeBytes - params.pdf.length < minFree) {
    detail =
      `disk is nearly full: ${freeBytes} bytes free, ${params.pdf.length} incoming, ` +
      `${minFree} must remain at ${storeDir}`;
  }
  if (detail) {
    logger.error(
      { ipoId: params.ipoId, docType: params.docType, currentBytes, incoming: params.pdf.length, maxBytes, freeBytes, storeDir },
      'Document store full — REFUSING the write (P2)'
    );
    return { stored: false, reason: 'store_full', detail };
  }

  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  // temp-then-rename: a reader never observes a partial file.
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  try {
    await fsp.writeFile(tmpPath, params.pdf);
    await fsp.rename(tmpPath, filePath);
  } catch (error) {
    await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }

  adjustCachedStoreSize(storeDir, params.pdf.length);
  const held = currentBytes + params.pdf.length;
  const nearlyFull =
    held >= maxBytes * STORE_WARN_FRACTION
      ? `${held} of ${maxBytes} bytes held at ${storeDir}. New offer documents are refused when it is full.`
      : undefined;
  logger.info(
    { ipoId: params.ipoId, docType: params.docType, bytes: params.pdf.length, sha256: sha256.slice(0, 8), filePath },
    'Stored document PDF'
  );
  return { stored: true, filePath, bytes: params.pdf.length, sha256, alreadyPresent: false, nearlyFull };
}

/**
 * Days elapsed since `anchor` (a close date OR a last-successful-extraction
 * timestamp — both are "the clock started here" instants), compared as whole
 * days so the boundary does not move with the time of day. Null when there is
 * no usable anchor.
 */
function daysSince(anchor: Date | string | null, now: Date): number | null {
  if (!anchor) return null;
  const at = anchor instanceof Date ? anchor : new Date(anchor);
  if (Number.isNaN(at.getTime())) return null;
  const dayMs = 24 * 60 * 60 * 1000;
  return Math.floor(now.getTime() / dayMs) - Math.floor(at.getTime() / dayMs);
}

/**
 * Is this IPO's local PDF directory due for deletion?
 *
 * Due when `close_date + retentionDays` has passed, or immediately on
 * withdrawal (matrix F15). An IPO with no close date is never purged on a
 * schedule — guessing a date here would delete a live IPO's filings.
 *
 * NOTE: this is the DATE test only. `decidePurge` is what the cycle uses; it
 * adds the extraction-state rule (M7).
 */
export function isPurgeDue(params: {
  closeDate: Date | string | null;
  withdrawn?: boolean;
  retentionDays?: number;
  now?: Date;
}): boolean {
  if (params.withdrawn === true) return true;
  const elapsed = daysSince(params.closeDate, params.now ?? new Date());
  if (elapsed === null) return false;
  return elapsed > (params.retentionDays ?? DEFAULT_RETENTION_DAYS);
}

/**
 * Item 18 slice 2. The one refusal that outranks every other arm: a document was
 * marked COMPLETED and stored NO text, so its bytes are the only copy we have.
 */
/**
 * Item 18 slice 2b. Is EVERY document of this IPO past its OWN retention window?
 *
 * The contract defines item 18 as "PDF deleted seven days after its LAST
 * SUCCESSFUL EXTRACTION". Until this, the clock was the IPO's close date - so
 * two documents on one IPO shared a window that belonged to neither, and a
 * prospectus extracted yesterday was deletable because the issue had closed a
 * month ago.
 *
 * Used as an ADDITIONAL constraint on the existing per-IPO purge, never as a
 * replacement for it: the directory is deleted only when the old rules say so
 * AND this returns true. That makes the change a strict TIGHTENING - nothing
 * protected before becomes deletable now - which is the only safe direction for
 * a path that deletes files irreversibly. Per-file deletion would be the fuller
 * shape and is deliberately not attempted here.
 *
 * `null` is NOT "infinitely old". A document with no successful extraction has
 * no clock started, and reading null as old is exactly how an unread file gets
 * deleted before anything ever read it. An unparseable timestamp fails closed
 * for the same reason: a date we cannot read is not evidence that time passed.
 *
 * An EMPTY list is true - an IPO with no document rows has nothing to protect,
 * and must not block the cleanup the old arms exist for.
 */
export function everyDocumentPastItsOwnWindow(
  documents: Array<{ extractedAt: Date | string | null }>,
  retentionDays: number,
  now: Date = new Date()
): boolean {
  const windowMs = retentionDays * 24 * 60 * 60 * 1000;
  for (const doc of documents) {
    if (doc.extractedAt === null || doc.extractedAt === undefined) return false;
    const at = doc.extractedAt instanceof Date ? doc.extractedAt : new Date(doc.extractedAt);
    const ms = at.getTime();
    if (!Number.isFinite(ms)) return false;
    if (now.getTime() - ms <= windowMs) return false;
  }
  return true;
}

export const PURGE_TEXTLESS_REASON = 'extracted_but_no_stored_text' as const;

export type PurgeDecision =
  | { purge: true; reason: 'withdrawn' | 'read_and_expired' | 'hard_cap' | 'closed_over_one_month' }
  | {
      purge: false;
      reason:
        | 'not_due'
        | 'unread_within_hard_cap'
        | 'reread_pending'
        | 'no_close_date'
        | typeof PURGE_TEXTLESS_REASON;
    };

/**
 * Should the cycle delete this IPO's local PDFs? (T-403 M7.)
 *
 * The first cut deleted on the date alone, which would throw away files that had
 * been downloaded and never read — WP C would then have to re-fetch them from an
 * exchange that has often already taken them down. The rule now has three arms:
 *
 *  - withdrawn                                        -> purge (F15)
 *  - past the SOFT window AND every document is read   -> purge
 *  - past the SOFT window but something is still unread-> KEEP, until the hard cap
 *  - past the HARD cap                                 -> purge regardless
 *
 * `allDocumentsRead` means every state row is EXTRACTED or NOT_APPLICABLE. Note
 * that while WP C is unwired nothing ever reaches EXTRACTED, so in this build
 * the practical effect is that files live until the 30-day hard cap. That is the
 * intended behaviour for a pipeline whose reader is not switched on yet.
 */
export function decidePurge(params: {
  closeDate: Date | string | null;
  withdrawn?: boolean;
  allDocumentsRead: boolean;
  /**
   * Item 18 slice 2. How many of this IPO's documents are COMPLETED and yet have
   * NO rows in `document_pages`.
   *
   * OPTIONAL, and absent means "the caller did not measure it", never "there is
   * none". Treating absence as a veto would stop every purge the instant this
   * shipped, and a purge that never runs is a disk that fills up - a different
   * failure, not a safer one. The SQL that feeds the real call site supplies it.
   */
  textlessCount?: number;
  /**
   * OD-32 (#933): the most recent successful extraction across this IPO's
   * documents. This, not `closeDate`, is the soft window's anchor.
   *
   * Measured on staging 2026-09-23 (#933): a document extracted 2026-09-11
   * (due for deletion 2026-09-18 under OD-32) was still on disk on
   * 2026-09-23 because the ONLY clock this function read was `closeDate`
   * (close 2026-09-21, so due 2026-09-28) — ten days late, and an IPO whose
   * close_date is NULL would never purge on this clock at all, however old
   * its extraction was.
   *
   * OPTIONAL: absent/null means nothing has ever been successfully extracted
   * for this IPO, and the function falls back to the close-date clock so the
   * hard cap still protects the disk against a filing nobody has managed to
   * read (`document-purge-policy.test.ts`'s existing arms are unaffected).
   */
  lastExtractedAt?: Date | string | null;
  /** OD-279: a stored document is still waiting for an extractor-version re-read. */
  rereadPending?: boolean;
  retentionDays?: number;
  maxRetentionDays?: number;
  now?: Date;
}): PurgeDecision {
  // FIRST, and above `withdrawn` deliberately.
  //
  // Measured 2026-09-10: NSE's ratios archives are newspaper PHOTOGRAPHS.
  // Extraction runs over them, reports COMPLETED, and stores nothing - so every
  // arm below reads "extracted" as "safe to delete" and would delete the only
  // copy of a filing whose text we never captured. The exchange has usually
  // taken the file down by then.
  //
  // It outranks `withdrawn` too: a withdrawn issue's prospectus is still the
  // only record of what was offered, and the issue dying is not a reason to
  // lose it.
  if ((params.textlessCount ?? 0) > 0) {
    return { purge: false, reason: PURGE_TEXTLESS_REASON };
  }

  if (params.withdrawn === true) return { purge: true, reason: 'withdrawn' };

  const now = params.now ?? new Date();
  const soft = params.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const hard = params.maxRetentionDays ?? DEFAULT_MAX_RETENTION_DAYS;

  // OD-32 anchor: once something has been successfully extracted, ITS clock
  // decides the soft window, regardless of what close_date says. Falls
  // through to the close-date clock only when nothing has ever extracted.
  const extractionElapsed = daysSince(params.lastExtractedAt ?? null, now);
  const elapsed = extractionElapsed !== null ? extractionElapsed : daysSince(params.closeDate, now);
  if (elapsed === null) return { purge: false, reason: 'no_close_date' };

  if (elapsed > hard) return { purge: true, reason: 'hard_cap' };
  if (elapsed <= soft) return { purge: false, reason: 'not_due' };
  // OD-279 (amends OD-32): the files stay until the re-read has had them, at most to the hard cap.
  if (params.rereadPending) return { purge: false, reason: 'reread_pending' };
  return params.allDocumentsRead
    ? { purge: true, reason: 'read_and_expired' }
    : { purge: false, reason: 'unread_within_hard_cap' };
}

/**
 * PR #1472 round 1 (MAJOR-2): the inputs the purge reads for ONE IPO, as `runDocumentPurge`'s
 * aggregate query returns them. Shared by the purge itself and by the re-read ordering, so the
 * "when will these files go" answer the re-read passes rank by is the purge's own answer.
 */
export interface IpoPurgeInputs {
  closeDate: Date | string | null;
  withdrawn: boolean;
  /** `ipos.status` and `ipos.open_date`, read by the D292 rule. */
  status?: string | null;
  openDate?: Date | string | null;
  /** IST day of `ipos.postponed_at`, read by the D292 rule. */
  postponedDay?: Date | string | null;
  /** `ipos.listing_date` and `TRADED_DAY_SQL`, the D292 proof; either one absent keeps the files. */
  listingDate?: Date | string | null;
  tradedDay?: Date | string | null;
  /** `document_fetch_state` rows not EXTRACTED / NOT_APPLICABLE. */
  unreadCount: number;
  /** COMPLETED documents with no stored page text (item 18 slice 2 veto). */
  textlessCount: number;
  /** Most recent successful extraction on this IPO (#933 / OD-32 anchor). */
  latestExtractedAt: Date | string | null;
  documentCount: number;
  /** Documents never successfully extracted: their clock has not started (item 18 s2b). */
  unextractedCount: number;
  /** False when the purge never considers this IPO at all (not an IPO, hidden by an admin). */
  eligible?: boolean;
  /** A stored document is waiting for a re-read (OD-279). */
  rereadPending?: boolean;
  /** When the newest file on disk was written; a purged filing downloaded again is new (OD-317). */
  newestFileStoredAt?: Date | null;
}

export type IpoPurgeDecision =
  | PurgeDecision
  | {
      purge: false;
      reason: 'held_own_window' | 'not_a_purge_candidate' | Extract<ClosedRemovalVerdict, `keep_${string}`>;
    };

/**
 * The whole purge decision for one IPO: `decidePurge` AND the item 18 s2b "every document past
 * its own window" constraint, exactly as `runDocumentPurge` applies them. The single source both
 * the purge and the re-read ordering call.
 */
export function decideIpoPurge(
  inputs: IpoPurgeInputs,
  opts: { retentionDays?: number; maxRetentionDays?: number; now?: Date } = {}
): IpoPurgeDecision {
  if (inputs.eligible === false) return { purge: false, reason: 'not_a_purge_candidate' };
  const retentionDays = opts.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const now = opts.now ?? new Date();
  // D292: decided on the close date and the trading proof, above every hold (no text, unread, re-read, 7-day clock).
  const closed = closedRemovalVerdict({
    closeDate: inputs.closeDate,
    openDate: inputs.openDate,
    postponedDay: inputs.postponedDay,
    listingDate: inputs.listingDate,
    tradedDay: inputs.tradedDay,
    status: inputs.withdrawn ? 'WITHDRAWN' : inputs.status,
    todayIst: istDayIso(now),
  });
  if (closed === 'remove') return { purge: true, reason: 'closed_over_one_month' };
  if (closed !== 'withdrawn' && closed !== 'within_month') return { purge: false, reason: closed };
  const decision = decidePurge({
    closeDate: inputs.closeDate,
    withdrawn: inputs.withdrawn,
    allDocumentsRead: inputs.unreadCount === 0,
    textlessCount: inputs.textlessCount,
    lastExtractedAt: inputs.latestExtractedAt,
    rereadPending: inputs.rereadPending,
    retentionDays,
    maxRetentionDays: opts.maxRetentionDays,
    now,
  });
  if (!decision.purge) return decision;
  // OD-317: the hard cap counts from the last read, so a filing downloaded again for a re-read would
  // be purged before that read and fetched again, for ever. It is held until the cap from its download.
  const maxDays = opts.maxRetentionDays ?? DEFAULT_MAX_RETENTION_DAYS;
  if (
    decision.reason === 'hard_cap' && inputs.rereadPending && inputs.newestFileStoredAt &&
    now.getTime() - inputs.newestFileStoredAt.getTime() <= maxDays * 24 * 60 * 60 * 1000
  ) {
    return { purge: false, reason: 'reread_pending' };
  }
  // `latestExtractedAt` is the newest successful extraction, so if IT is past the window every
  // earlier one is too; an unextracted document has no clock and holds the directory.
  const perDocument = inputs.unextractedCount > 0
    ? [{ extractedAt: null as Date | null }]
    : inputs.documentCount === 0
      ? []
      : [{ extractedAt: inputs.latestExtractedAt }];
  if (!everyDocumentPastItsOwnWindow(perDocument, retentionDays, now)) {
    return { purge: false, reason: 'held_own_window' };
  }
  return decision;
}

/**
 * When `decideIpoPurge` first says purge for this IPO, holding its inputs fixed: `now` when it
 * already does, else the first UTC day it will, else `null` (never: a textless or never-extracted
 * document holds it, no clock exists, or the IPO is not a purge candidate). Evaluated with the
 * real decision a day at a time — the decision only changes at day boundaries (`daysSince`) and,
 * once true, stays true as time passes, so the first true day is the purge date.
 */
export function projectPurgeDueAt(
  inputs: IpoPurgeInputs,
  opts: { retentionDays?: number; maxRetentionDays?: number; now?: Date } = {}
): Date | null {
  const now = opts.now ?? new Date();
  if (decideIpoPurge(inputs, { ...opts, now }).purge) return now;
  const anchorRaw = inputs.latestExtractedAt ?? inputs.closeDate;
  if (anchorRaw === null || anchorRaw === undefined) return null;
  const anchor = anchorRaw instanceof Date ? anchorRaw : new Date(anchorRaw);
  if (!Number.isFinite(anchor.getTime())) return null;
  const dayMs = 24 * 60 * 60 * 1000;
  const hard = opts.maxRetentionDays ?? DEFAULT_MAX_RETENTION_DAYS;
  const ahead = Math.max(0, Math.ceil((anchor.getTime() - now.getTime()) / dayMs));
  const startOfToday = Math.floor(now.getTime() / dayMs) * dayMs;
  for (let d = 1; d <= ahead + hard + 2; d++) {
    const at = new Date(startOfToday + d * dayMs);
    if (decideIpoPurge(inputs, { ...opts, now: at }).purge) return at; // app-clock-ok: a projected ranking date, never written; the purge itself reads the same clock as runDocumentPurge
  }
  return null;
}

/**
 * Does a stored file exist for this (IPO, document type)?
 *
 * The file name carries the sha prefix, which the state row does not hold, so
 * existence is checked by type prefix. Used to demote a FOUND row whose file has
 * gone missing (M7): without this a lost file is silently absent forever — the
 * state says FOUND, so nothing ever re-fetches it.
 */
export function hasStoredFile(
  ipoId: string,
  docType: string,
  storeDir: string = getStoreDir(),
  sha256?: string | null
): boolean {
  try {
    const files = fs.readdirSync(path.join(storeDir, ipoId));
    // W-1: when the persisted hash is known, check for THAT file rather than
    // for any file of this type. The name-prefix check alone calls a row
    // healthy when the bytes on disk belong to a different document — which is
    // exactly the case the hash exists to detect.
    if (sha256) return files.includes(documentFileName(docType, sha256));
    return files.some((f) => f.startsWith(`${docType}-`) && f.endsWith('.pdf'));
  } catch {
    return false;
  }
}

/**
 * PR #1472 r1 (MINOR): `hasStoredFile` with the "could not look" case kept apart. `absent` = the
 * IPO's directory or the file is not there (purged or never stored); `unknown` = the directory could
 * not be READ (permissions, I/O, a lock), which is no evidence the file is gone — a caller judges
 * it again later instead of treating the document as purged.
 */
export type StoredFileState = { kind: 'present' } | { kind: 'absent' } | { kind: 'unknown'; cause: string };

export function storedFileState(
  ipoId: string,
  docType: string,
  storeDir: string = getStoreDir(),
  sha256?: string | null
): StoredFileState {
  let files: string[];
  try {
    files = fs.readdirSync(path.join(storeDir, ipoId));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'absent' };
    return { kind: 'unknown', cause: `${code ?? 'error'}: ${error instanceof Error ? error.message : String(error)}` };
  }
  const present = sha256
    ? files.includes(documentFileName(docType, sha256))
    : files.some((f) => f.startsWith(`${docType}-`) && f.endsWith('.pdf'));
  return present ? { kind: 'present' } : { kind: 'absent' };
}

export interface PurgeResult {
  ipoId: string;
  purged: boolean;
  filesDeleted: number;
  bytesFreed: number;
  error?: string;
}

/**
 * Delete an IPO's local PDF directory. FILES ONLY — no database row is touched
 * here, by design (lifecycle-plan S6 / D4).
 *
 * Never throws: a purge failure must not fail the cycle
 * (`non-fatal-side-effects.md`). The failure is logged and returned instead.
 */
/** Our IPO ids are UUIDs; anything else must never reach a recursive delete. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function purgeIpoDocuments(
  ipoId: string,
  storeDir: string = getStoreDir()
): Promise<PurgeResult> {
  // N5: this function ends in `rm -r`. A malformed id ('', '..', an injected
  // path) would resolve outside the IPO's directory, so the shape is checked
  // before anything is deleted rather than trusted from the caller.
  if (!UUID_RE.test(ipoId)) {
    logger.error({ ipoId }, 'Refusing to purge: ipoId is not a UUID');
    return { ipoId, purged: false, filesDeleted: 0, bytesFreed: 0, error: 'ipoId is not a UUID' };
  }

  const dir = path.join(storeDir, ipoId);
  if (path.dirname(path.resolve(dir)) !== path.resolve(storeDir)) {
    logger.error({ ipoId, dir }, 'Refusing to purge: not a folder of the document store');
    return { ipoId, purged: false, filesDeleted: 0, bytesFreed: 0, error: 'outside the store' };
  }
  let filesDeleted = 0;
  let bytesFreed = 0;
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => null);
    if (entries === null) return { ipoId, purged: false, filesDeleted: 0, bytesFreed: 0 };

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = path.join(dir, entry.name);
      try {
        bytesFreed += (await fsp.stat(full)).size;
      } catch {
        /* already gone */
      }
      filesDeleted++;
    }
    await fsp.rm(dir, { recursive: true, force: true });

    // One log line per purged IPO — the audit trail for "where did the PDFs go".
    adjustCachedStoreSize(storeDir, -bytesFreed);
    logger.info({ ipoId, filesDeleted, bytesFreed, dir }, 'Purged local IPO document PDFs (rows retained)');
    return { ipoId, purged: true, filesDeleted, bytesFreed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error({ ipoId, dir, error: message }, 'Document purge failed (non-fatal)');
    return { ipoId, purged: false, filesDeleted, bytesFreed, error: message };
  }
}
