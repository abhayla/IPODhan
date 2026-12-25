/**
 * OD-351: SEBI's final-prospectus list is the event that reopens a listed IPO's missing prospectus.
 *
 * A LISTED row is asked once (OD-56), so a prospectus SEBI lists after that visit, or one that visit
 * could not read the title of, was never asked for again. The list is read once per data slot.
 */

import { nextDataJobSlotBoundary } from '@ipodhan/shared/scheduler/data-job-slots';
import { compactCompanyNameKey } from '@ipodhan/shared/utils/company-name-normalizer';
import { levenshteinSimilarity } from '@ipodhan/shared/utils/company-name-similarity';
import {
  SEBI_LISTINGS,
  SEBI_NAME_MATCH_THRESHOLD,
  isSebiListingPage,
  parseSebiListing,
  type SebiListingRow,
} from './sebi-source.js';

/** OD-351: current IPOs only; older ones stay postponed (D113). */
export const SEBI_FINAL_LISTED_DAYS = 30;

const SLOT_MEMO_TTL_SECONDS = 24 * 60 * 60;

export interface MissingFinal {
  id: string;
  companyName: string;
}

export interface SebiFinalMatch {
  named: string[];
  unclear: { id: string; companyName: string; sebiNames: string[] }[];
}

/**
 * Strict: one SEBI prospectus row with exactly the same company key names one IPO. A close name, two rows
 * or two IPOs under one key is reported as unclear and never acted on.
 */
export function matchSebiFinals(rows: SebiListingRow[], ipos: MissingFinal[]): SebiFinalMatch {
  const finals = rows.filter((r) => r.docType === 'PROSPECTUS');
  const keyed = ipos.map((ipo) => ({ ...ipo, key: compactCompanyNameKey(ipo.companyName) }));
  const result: SebiFinalMatch = { named: [], unclear: [] };
  for (const ipo of keyed) {
    if (ipo.key === '') continue;
    const exact = finals.filter((r) => compactCompanyNameKey(r.companyName) === ipo.key);
    if (exact.length === 1 && keyed.filter((o) => o.key === ipo.key).length === 1) {
      result.named.push(ipo.id);
      continue;
    }
    const near = exact.length
      ? exact
      : finals.filter((r) => levenshteinSimilarity(ipo.key, compactCompanyNameKey(r.companyName)) >= SEBI_NAME_MATCH_THRESHOLD);
    if (near.length) {
      result.unclear.push({ id: ipo.id, companyName: ipo.companyName, sebiNames: near.map((r) => r.companyName) });
    }
  }
  return result;
}

export interface SebiFinalListingDeps {
  redis: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  };
  /** GET the listing page. */
  fetchPage: (url: string) => Promise<{ status: number; body: string }>;
  logger: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
  now?: Date;
}

/**
 * The IPOs SEBI's list names this data slot. A failed or unreadable read names none and is not repeated
 * until the next slot. Without Redis the list is read once per wake.
 */
export async function iposNamedBySebiFinalList(ipos: MissingFinal[], deps: SebiFinalListingDeps): Promise<Set<string>> {
  if (ipos.length === 0) return new Set();
  const key = `scraper:sebi-final-list:${nextDataJobSlotBoundary(deps.now ?? new Date()).toISOString()}`;
  try {
    const held = await deps.redis.get(key);
    // An IPO that got its prospectus earlier in the slot is no longer in `ipos`, so it is not named again.
    if (held !== null) {
      const still = new Set(ipos.map((i) => i.id));
      return new Set((JSON.parse(held) as string[]).filter((id) => still.has(id)));
    }
  } catch (err) {
    deps.logger.warn({ err }, 'OD-351: SEBI final list memo not read');
  }

  let named: string[] = [];
  try {
    const page = await deps.fetchPage(SEBI_LISTINGS.PROSPECTUS);
    const rows = page.status === 200 && isSebiListingPage(page.body) ? parseSebiListing(page.body) : [];
    if (rows.length === 0) {
      deps.logger.warn({ status: page.status }, 'OD-351: SEBI final list not read; nothing changes this slot');
    } else {
      const match = matchSebiFinals(rows, ipos);
      named = match.named;
      for (const unclear of match.unclear) deps.logger.warn(unclear, 'OD-351: unclear SEBI name match, skipped');
      deps.logger.info({ rows: rows.length, missing: ipos.length, named: named.length }, 'OD-351: SEBI final list read');
    }
  } catch (err) {
    deps.logger.warn({ err }, 'OD-351: SEBI final list not read; nothing changes this slot');
  }

  try {
    await deps.redis.set(key, JSON.stringify(named), 'EX', SLOT_MEMO_TTL_SECONDS);
  } catch (err) {
    deps.logger.warn({ err }, 'OD-351: SEBI final list memo not set');
  }
  return new Set(named);
}
