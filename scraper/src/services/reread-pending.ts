/**
 * Does a stored, already-read document need another read? One home, used by the re-read selection
 * and by the daily gap list (scripts/audit-document-value-gaps.mjs), which names what is still waiting.
 */
import { rereadSinceFor, versionAtLeast } from './extractor-version-floors.js';
import { readCoversSwitches } from './document-read-switches.js';

/** The offer documents that are final: a current IPO's figures come from these. */
export const FINAL_FILING_TYPES: ReadonlySet<string> = new Set(['RHP', 'PROSPECTUS']);

export function needsReread(type: string, recordedVersion: string | null | undefined, recordedSwitches: string | null | undefined): boolean {
  const t = type.toUpperCase();
  return !(versionAtLeast(recordedVersion, rereadSinceFor(t)) && readCoversSwitches(recordedSwitches, t));
}
