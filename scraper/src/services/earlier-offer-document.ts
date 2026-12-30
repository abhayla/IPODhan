import { createHash } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';

/**
 * DRHP, RHP and Prospectus are successive versions of one offer document. A source can serve an
 * earlier version under a later one's link (BSE's Prospectus field holding the RHP, Krishna
 * Buildspace, Dec 2026): the file is kept under its own type and the later type is still missing.
 */
const OFFER_DOCUMENT_ORDER = ['DRHP', 'RHP', 'PROSPECTUS'];

export function isEarlierOfferDocument(storedType: string, askedType: string): boolean {
  const stored = OFFER_DOCUMENT_ORDER.indexOf(storedType);
  return stored >= 0 && stored < OFFER_DOCUMENT_ORDER.indexOf(askedType);
}

// One per address, not the PDF's own mtime: several addresses can share one stored file.
const serverDatePath = (storeDir: string, ipoId: string, url: string) =>
  join(storeDir, ipoId, `server-date-${createHash('sha256').update(url).digest('hex').slice(0, 16)}.stamp`);

/** The server's own date of the file we last downloaded from this address. */
export async function noteServerDate(storeDir: string, ipoId: string, url: string, lastModified: string): Promise<void> {
  if (Number.isNaN(Date.parse(lastModified))) return;
  await fsp.mkdir(join(storeDir, ipoId), { recursive: true });
  await fsp.writeFile(serverDatePath(storeDir, ipoId, url), new Date(lastModified).toISOString());
}

export async function notedServerDate(storeDir: string, ipoId: string, url: string): Promise<Date | null> {
  const text = await fsp.readFile(serverDatePath(storeDir, ipoId, url), 'utf8').catch(() => null);
  const at = text ? new Date(text) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/**
 * Unchanged only when the server dates the file no later than the file we last downloaded from this address
 * (or, before any such date is noted, than the first store).
 * No date, or any doubt, means download: a replaced file must never be missed.
 */
export function isUnchangedSinceStored(
  head: { status: number; lastModified?: string | null },
  knownAt: Date | null | undefined
): boolean {
  if (head.status !== 200 || !head.lastModified || !knownAt) return false;
  // An HTTP date names its zone (GMT); Date.parse of it does not depend on the server's zone.
  return Date.parse(head.lastModified) <= knownAt.getTime();
}
