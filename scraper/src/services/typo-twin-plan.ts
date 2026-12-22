/**
 * Typo-twin plan (E-typo-twin, OD-233): two visible rows that are one IPO under a misspelt name and share no
 * CIN or ISIN, so the identity-twin plan (OD-209) never groups them. Pure decision; the daily duplicate sweep
 * (live path) and any repair call it, and `applyTwinPairs` applies its MERGE verdicts through the same gate.
 *
 * Truth table, per candidate pair (same segment and offering type, close dates within one day, equal listing
 * dates or both blank, folded names at least 0.9 similar: the same predicate as the nightly check d_typo_twin_pair):
 *  A. a row that is WITHDRAWN, POSTPONED, DELISTED, hidden or scraper-locked: NOT_TWINS (OD-71, OD-116).
 *  B. exactly one row carries an exchange identity (ISIN, NSE symbol or BSE scrip code): it survives.
 *     Both or neither: HOLD, named, never guessed (OD-233).
 *  C. the dropped row's child data was not read, or it holds some: HOLD (OD-209 e).
 *  D. identifier proof (OD-254(b)): the survivor's ISIN was written by an official source AND BSE's scrip master
 *     lists that ISIN under the OTHER row's name. A name match alone only nominates the pair: otherwise HOLD.
 *  E. the survivor is newer than the dropped row: HOLD, the older page link would be lost (OD-253).
 *  F. otherwise MERGE. The survivor's dates (exchange-stated) win, so a one-day open or close gap is not a refusal here.
 */
import { createHash } from 'node:crypto';
import { isoDay } from '@ipodhan/shared/utils/company-identity-fold';
import { nameSimilarity as officialNameSimilarity } from '@ipodhan/shared/write-path';
import { survivorIsNewer, type TwinPair, type TwinPlan, type TwinRow } from './identity-twin-plan.js';

export const TYPO_TWIN_MIN_SIMILARITY = 0.9;
/** Same insertion guard as packages/shared company-name-similarity.ts (MAX_TYPO_EDIT_DISTANCE): a typo is a short absolute distance. */
const MAX_TYPO_EDIT_DISTANCE = 3;
const CIN_SHAPE = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
const ISIN_SHAPE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const PLACEHOLDER = /^(na|n\/a|nil|null|none|-+|0+)$/i;
const ENDED = new Set(['WITHDRAWN', 'POSTPONED', 'DELISTED']);

/** Sources whose ISIN counts as the second official reading beside BSE's scrip master (OD-254(b)). */
const OFFICIAL_ISIN_SOURCES = new Set(['NSE', 'BSE', 'DRHP', 'REG', 'ADMIN']);
/** The official list's name must be the other row's name, not merely close to it (as in key-proof.ts). */
const PROOF_NAME = 0.97;

export interface TwinProof {
  /** ISIN -> the company name BSE's scrip master lists it under. */
  officialNameByIsin: Map<string, string>;
  /** Row id -> the source field_sources records for that row's ISIN. */
  isinSource: Map<string, string>;
}

function proveByOfficialList(keep: TypoTwinRow, drop: TypoTwinRow, proof: TwinProof | null): { proof: string; official: string } | { held: string } {
  if (!proof) return { held: 'the official list was not read' };
  const isin = keep.isin?.trim().toUpperCase() ?? '';
  if (!ISIN_SHAPE.test(isin)) return { held: `${keep.slug} has no ISIN to prove` };
  const source = proof.isinSource.get(keep.id);
  if (!source || !OFFICIAL_ISIN_SOURCES.has(source)) return { held: `the ISIN of ${keep.slug} is recorded from ${source ?? 'no source'}, not an official one` };
  const official = proof.officialNameByIsin.get(isin);
  if (!official) return { held: `BSE's scrip master does not list ${isin}` };
  if (officialNameSimilarity(drop.companyName ?? '', official) < PROOF_NAME) return { held: `BSE's scrip master lists ${isin} as "${official}", not as ${drop.slug}'s name` };
  return { proof: `ISIN ${isin} (recorded from ${source}) is listed by BSE's scrip master as "${official}"`, official };
}

export interface TypoTwinRow extends TwinRow {
  symbol?: string | null;
  bseScripCode?: string | null;
  closeDate?: string | Date | null;
  listingDate?: string | Date | null;
}

export function foldTypoName(name: string | null | undefined): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(limited|ltd|private|pvt|the)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '');
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

export function nameSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const fa = foldTypoName(a);
  const fb = foldTypoName(b);
  if (!fa || !fb) return 0;
  const d = editDistance(fa, fb);
  if (d > MAX_TYPO_EDIT_DISTANCE) return 0;
  return 1 - d / Math.max(fa.length, fb.length);
}

function dayGap(x: unknown, y: unknown): number | null {
  const a = isoDay(x);
  const b = isoDay(y);
  if (!a || !b) return null;
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

export function hasExchangeIdentity(r: TypoTwinRow): boolean {
  const isin = r.isin?.trim().toUpperCase() ?? '';
  const symbol = r.symbol?.trim() ?? '';
  const scrip = r.bseScripCode?.trim() ?? '';
  return ISIN_SHAPE.test(isin) || (symbol !== '' && !PLACEHOLDER.test(symbol)) || (/^\d{5,6}$/.test(scrip) && !PLACEHOLDER.test(scrip));
}

function sharesCinOrIsin(a: TypoTwinRow, b: TypoTwinRow): boolean {
  const same = (x: string | null | undefined, y: string | null | undefined) => !!x?.trim() && x.trim().toUpperCase() === y?.trim().toUpperCase();
  return same(a.cin, b.cin) || same(a.isin, b.isin);
}

function isCandidate(a: TypoTwinRow, b: TypoTwinRow): boolean {
  // A pair that shares a CIN or ISIN is the identity-twin plan's (OD-209); this plan is for pairs that share none.
  if (sharesCinOrIsin(a, b)) return false;
  // Two different well-formed CINs are two companies (OD-233): never a typo twin.
  const ca = a.cin?.trim().toUpperCase() ?? '';
  const cb = b.cin?.trim().toUpperCase() ?? '';
  if (CIN_SHAPE.test(ca) && CIN_SHAPE.test(cb) && ca !== cb) return false;
  if ((a.segment ?? null) !== (b.segment ?? null) || (a.offeringType ?? null) !== (b.offeringType ?? null)) return false;
  const closeGap = dayGap(a.closeDate, b.closeDate);
  if (closeGap === null || closeGap > 1) return false;
  const listGap = dayGap(a.listingDate, b.listingDate);
  if (listGap !== null && listGap > 0) return false;
  if ((isoDay(a.listingDate) === null) !== (isoDay(b.listingDate) === null)) return false;
  return nameSimilarity(a.companyName, b.companyName) >= TYPO_TWIN_MIN_SIMILARITY;
}

function problem(r: TypoTwinRow): string | null {
  if (ENDED.has(r.status)) return `${r.slug} is ${r.status} (OD-71)`;
  if (r.writeBlocked) return `${r.slug} is hidden or scraper-locked (OD-116)`;
  return null;
}

export function planTypoTwins(rows: TypoTwinRow[], childValue: Map<string, number> | null = null, proof: TwinProof | null = null): TwinPlan {
  const pairs: TwinPair[] = [];
  const used = new Set<string>();
  const sorted = [...rows].sort((x, y) => x.id.localeCompare(y.id));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i];
      const b = sorted[j];
      if (used.has(a.id) || used.has(b.id) || !isCandidate(a, b)) continue;
      const key = `typo:${foldTypoName(a.companyName)}~${foldTypoName(b.companyName)}`;
      const bad = problem(a) ?? problem(b);
      const ea = hasExchangeIdentity(a);
      const eb = hasExchangeIdentity(b);
      let keep = a;
      let drop = b;
      let verdict: TwinPair['verdict'] = 'MERGE';
      let reason = 'typo twin: identifier proof, close within a day, same listing date; exchange dates win (OD-233, OD-254)';
      let proven: { proof: string; official: string } | null = null;
      if (bad) {
        verdict = 'NOT_TWINS';
        reason = bad;
      } else if (ea === eb) {
        verdict = 'HOLD';
        reason = ea
          ? `both ${a.slug} and ${b.slug} carry an exchange identity, so no row can be named the survivor (OD-233)`
          : `neither ${a.slug} nor ${b.slug} carries an exchange identity, so no row can be named the survivor (OD-233)`;
      } else {
        if (eb) [keep, drop] = [b, a];
        if (childValue === null || !childValue.has(drop.id)) {
          verdict = 'HOLD';
          reason = `child data of ${drop.slug} was not read, so nothing is merged (OD-209)`;
        } else if ((childValue.get(drop.id) ?? 0) > 0) {
          verdict = 'HOLD';
          reason = `${drop.slug} holds ${childValue.get(drop.id)} child row(s) (subscriptions); a merge would take them off the page (OD-209)`;
        } else {
          const got = proveByOfficialList(keep, drop, proof);
          if ('held' in got) {
            verdict = 'HOLD';
            reason = `name match only, no identifier proof: ${got.held} (OD-254)`;
          } else if (survivorIsNewer(keep, drop)) {
            verdict = 'HOLD';
            reason = `${keep.slug} is newer than ${drop.slug}, so the merge would drop the older page link (OD-253)`;
          } else {
            proven = got;
          }
        }
      }
      used.add(a.id);
      used.add(b.id);
      pairs.push({
        keepId: keep.id, keepSlug: keep.slug, dropId: drop.id, dropSlug: drop.slug, key, verdict, reason,
        ...(proven ? { proof: proven.proof } : {}),
        ...(proven && foldTypoName(keep.companyName) !== foldTypoName(proven.official) ? { correctedName: proven.official } : {}),
      });
    }
  }
  pairs.sort((x, y) => x.dropId.localeCompare(y.dropId));
  const digest = createHash('sha256').update(pairs.map((p) => `${p.keepId}>${p.dropId}:${p.verdict}`).join('|')).digest('hex').slice(0, 12);
  return { pairs, digest };
}
