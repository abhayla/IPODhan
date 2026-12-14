/**
 * Replay of the cover-name check on a stored document (OD-196): the rule it replaced next to the
 * rule now live, so a run over stored documents names every one the exact check would refuse that
 * the 60% token check let through. Read-only, used only by scripts/replay-cover-name-check.ts.
 */
import { coverNamesCompany } from '../../src/services/document-download-verifier.js';

/** The rule before OD-196 (matrix section 3 step 4, token overlap at 0.6), kept here only to replay it. */
const LEGACY_STOP = new Set(['limited', 'ltd', 'private', 'pvt', 'the', 'and', 'of', 'company', 'co', 'india']);
const LEGACY_MIN_TOKEN_RATIO = 0.6;

function legacyTokens(name: string): string[] {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2 && !LEGACY_STOP.has(t));
}

export function legacyCoverNamesCompany(coverText: string, companyName: string): boolean {
  const wanted = legacyTokens(companyName);
  if (wanted.length === 0) return true;
  const haystack = String(coverText || '').toLowerCase();
  return wanted.filter((t) => haystack.includes(t)).length / wanted.length >= LEGACY_MIN_TOKEN_RATIO;
}

export type CoverReplayVerdict = 'both_pass' | 'newly_refused' | 'both_refuse' | 'newly_passes';

export function replayCoverCheck(coverText: string, companyName: string): CoverReplayVerdict {
  const before = legacyCoverNamesCompany(coverText, companyName);
  const after = coverNamesCompany(coverText, companyName);
  if (before && after) return 'both_pass';
  if (before && !after) return 'newly_refused';
  if (!before && !after) return 'both_refuse';
  return 'newly_passes';
}
