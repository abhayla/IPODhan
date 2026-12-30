/**
 * Identity-twin plan (E-A36g, spec 2.3.3.1 item 3): two or more stored rows that carry the same CIN
 * company (requirement 3.1; two spellings of it are only ever HELD)
 * or ISIN are the same IPO unless they are different filing attempts. This is the ONE pure decision
 * shared by the daily duplicate sweep (live path) and the repair CLI/workflow.
 *
 * Truth table, per pair inside a group that shares a CIN or an ISIN:
 *  A. a row that is WITHDRAWN, POSTPONED, DELISTED, hidden or scraper-locked is another attempt or
 *     is protected: NOT_TWINS (OD-71, OD-84, OD-116).
 *  B. same segment and offering type; both open dates set and equal, otherwise HOLD (the same
 *     refusal as checkMergeEligibility, duplicate-ipo-merge.ts).
 *  C00. a survivor tie (equal completeness AND equal child data) is a HOLD: no clear survivor.
 *  C0. the child count must have been read. A dropped row that holds child data (subscriptions) merges only when
 *     both close dates are set and equal too: its rows then move to the survivor (OD-266). Otherwise HOLD.
 *     Rows that contradict each other are refused by mergeDuplicateInto.
 *     A survivor newer than the dropped row takes the older row's link (OD-253).
 *  C. issue sizes within 1% or one blank: MERGE. More than 1% apart: HOLD, always. The sweep never
 *     overrides a size, so it never writes an ADMIN value (the merge is refused by
 *     checkMergeEligibility and that refusal is reported, not forced).
 * Symbol and BSE scrip code are NOT merge keys here (symbols are reused across companies; OD-209).
 * Close and listing dates, offering-type and identifier disagreements are checked again by
 * mergeDuplicateInto itself, which is the final gate for every MERGE verdict.
 */
import { createHash } from 'node:crypto';
import { cinRegistration, normalizeCin, sameCinCompany } from '@ipodhan/shared/utils/cin';
import { isoDay } from '@ipodhan/shared/utils/company-identity-fold';

export interface TwinRow {
  id: string;
  slug: string;
  cin: string | null;
  isin: string | null;
  status: string;
  segment: string | null;
  offeringType: string | null;
  openDate: string | Date | null;
  closeDate?: string | Date | null;
  issueSize: string | null;
  /** scraperWriteBlocked(row): hidden (OD-116) or scraper-locked. Computed by the caller. */
  writeBlocked: boolean;
  createdAt: Date | null;
  companyName?: string | null;
  lotSize?: number | null;
  priceRangeMax?: number | null;
  registrar?: string | null;
}

export type TwinVerdict = 'MERGE' | 'HOLD' | 'NOT_TWINS';

export interface TwinPair {
  keepId: string;
  keepSlug: string;
  dropId: string;
  dropSlug: string;
  key: string;
  verdict: TwinVerdict;
  reason: string;
  /** OD-254(b): the identifier proof of a typo-twin merge, recorded in the merge log. */
  proof?: string;
  /** OD-254: the official list's name, when the surviving row's stored name is wrong. */
  correctedName?: string;
  /** OD-253: the dropped row is older, so the survivor takes its link. */
  takeOlderSlug?: boolean;
  /** OD-266: same bid dates on a shared CIN or ISIN, so child rows move to the survivor. */
  moveChildRows?: boolean;
}

export interface TwinPlan {
  pairs: TwinPair[];
  digest: string;
}

const ENDED_STATUSES = new Set(['WITHDRAWN', 'POSTPONED', 'DELISTED']);
const SIZE_TOLERANCE = 0.01;
/** A placeholder ('NA', blank, '-') must never group unrelated rows (OD-209). */
const CIN_SHAPE = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
const ISIN_SHAPE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

function completenessOf(r: TwinRow): number {
  let n = 0;
  if (r.issueSize && Number(r.issueSize) > 0) n++;
  if (r.lotSize && r.lotSize > 0) n++;
  if (r.priceRangeMax && r.priceRangeMax > 0) n++;
  if (r.registrar) n++;
  return n;
}

/** Same order as scraper/scripts/merge-duplicate-ipos.ts pickKeeper: completeness, child value, oldest. */
export function pickTwinSurvivor<T extends TwinRow>(rows: T[], childValue: Map<string, number> = new Map()): T {
  return [...rows].sort(
    (a, b) =>
      completenessOf(b) - completenessOf(a) ||
      (childValue.get(b.id) ?? 0) - (childValue.get(a.id) ?? 0) ||
      (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) ||
      a.id.localeCompare(b.id)
  )[0];
}

/** OD-253: the survivor of a merge keeps the older row's link. */
export function survivorIsNewer(keep: TwinRow, drop: TwinRow): boolean {
  return !!keep.createdAt && !!drop.createdAt && keep.createdAt.getTime() > drop.createdAt.getTime();
}

function rowProblem(r: TwinRow): string | null {
  if (ENDED_STATUSES.has(r.status)) return `${r.slug} is ${r.status} (another filing attempt, OD-71/OD-84)`;
  if (r.writeBlocked) return `${r.slug} is hidden or scraper-locked (OD-116)`;
  return null;
}

/** OD-266: open dates are already equal when this is asked; the close dates must be too. */
function sameBidDates(a: TwinRow, b: TwinRow): boolean {
  const x = isoDay(a.closeDate);
  return !!x && x === isoDay(b.closeDate);
}

function decidePair(keep: TwinRow, drop: TwinRow, childValue: Map<string, number> | null): { verdict: TwinVerdict; reason: string } {
  const bad = rowProblem(keep) ?? rowProblem(drop);
  if (bad) return { verdict: 'NOT_TWINS', reason: bad };
  if ((keep.segment ?? null) !== (drop.segment ?? null)) {
    return { verdict: 'NOT_TWINS', reason: `segments differ (${keep.segment} / ${drop.segment})` };
  }
  if ((keep.offeringType ?? null) !== (drop.offeringType ?? null)) {
    return { verdict: 'NOT_TWINS', reason: `offering types differ (${keep.offeringType} / ${drop.offeringType})` };
  }
  const ko = isoDay(keep.openDate);
  const dd = isoDay(drop.openDate);
  if (!ko || !dd) return { verdict: 'HOLD', reason: 'an open date is blank, so the same filing attempt cannot be shown' };
  if (ko !== dd) return { verdict: 'NOT_TWINS', reason: `open dates differ (${ko} / ${dd})` };
  const ks = Number(keep.issueSize);
  const ds = Number(drop.issueSize);
  if (ks > 0 && ds > 0 && Math.abs(ks - ds) / Math.max(ks, ds) > SIZE_TOLERANCE) {
    return {
      verdict: 'HOLD',
      reason: `issue sizes ${ks} and ${ds} are more than 1% apart; the sweep never overrides a size (fix it from BSE, NSE or the document, then the next sweep merges)`,
    };
  }
  if (childValue !== null && completenessOf(keep) === completenessOf(drop) && (childValue.get(keep.id) ?? 0) === (childValue.get(drop.id) ?? 0)) {
    return { verdict: 'HOLD', reason: `no clear survivor: ${keep.slug} and ${drop.slug} are equally complete and hold equal child data (OD-209, owner decision 14 Dec 2026)` };
  }
  if (childValue === null || !childValue.has(drop.id)) {
    return { verdict: 'HOLD', reason: `child data of ${drop.slug} was not read, so nothing is merged (OD-209)` };
  }
  const dropChildren = childValue.get(drop.id) ?? 0;
  if (dropChildren > 0 && !sameBidDates(keep, drop)) {
    return { verdict: 'HOLD', reason: `${drop.slug} holds ${dropChildren} child row(s) (subscriptions) and the two close dates are not both set and equal, so they are not moved (OD-266)` };
  }
  // The merge tool compares whole CINs, and a merge cannot be undone: a person decides these.
  if (sameCinCompany(keep.cin, drop.cin) && normalizeCin(keep.cin) !== normalizeCin(drop.cin)) {
    return { verdict: 'HOLD', reason: `one company under two CIN spellings (${keep.cin} / ${drop.cin})` };
  }
  return { verdict: 'MERGE', reason: 'same CIN/ISIN, same open date, issue sizes agree, child data, if any, moves to the survivor' };
}

/**
 * Groups rows that share a CIN or an ISIN (union-find, so a row in a CIN group and an ISIN group
 * lands in one group), picks the survivor per group, and pairs every other row against it.
 * A row is never named twice. Deterministic: same rows give the same digest.
 */
export function planIdentityTwins(rows: TwinRow[], childValue: Map<string, number> | null = null): TwinPlan {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  for (const r of rows) parent.set(r.id, r.id);
  const byKey = new Map<string, TwinRow[]>();
  for (const r of rows) {
    const cin = r.cin?.trim().toUpperCase() ?? '';
    const isin = r.isin?.trim().toUpperCase() ?? '';
    for (const k of [CIN_SHAPE.test(cin) ? `cin:${cinRegistration(cin)}` : null, ISIN_SHAPE.test(isin) ? `isin:${isin}` : null]) {
      if (!k) continue;
      (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(r);
    }
  }
  const keyOfRow = new Map<string, string[]>();
  for (const [k, rs] of byKey) {
    if (rs.length < 2) continue;
    for (const r of rs) (keyOfRow.get(r.id) ?? keyOfRow.set(r.id, []).get(r.id)!).push(k);
    for (let i = 1; i < rs.length; i++) union(rs[0].id, rs[i].id);
  }
  const groups = new Map<string, TwinRow[]>();
  for (const r of rows) {
    if (!keyOfRow.has(r.id)) continue;
    const root = find(r.id);
    (groups.get(root) ?? groups.set(root, []).get(root)!).push(r);
  }
  const pairs: TwinPair[] = [];
  for (const members of groups.values()) {
    const eligible = members.filter((m) => !rowProblem(m));
    const survivor = pickTwinSurvivor(eligible.length > 0 ? eligible : members, childValue ?? new Map());
    for (const other of members) {
      if (other.id === survivor.id) continue;
      const d = decidePair(survivor, other, childValue);
      pairs.push({
        keepId: survivor.id,
        keepSlug: survivor.slug,
        dropId: other.id,
        dropSlug: other.slug,
        key: (keyOfRow.get(other.id) ?? [])[0] ?? '',
        verdict: d.verdict,
        reason: d.reason,
        ...(d.verdict === 'MERGE' && survivorIsNewer(survivor, other) ? { takeOlderSlug: true } : {}),
        ...(d.verdict === 'MERGE' && sameBidDates(survivor, other) ? { moveChildRows: true } : {}),
      });
    }
  }
  pairs.sort((a, b) => a.dropId.localeCompare(b.dropId));
  const digest = createHash('sha256')
    .update(pairs.map((p) => `${p.keepId}>${p.dropId}:${p.verdict}`).join('|'))
    .digest('hex')
    .slice(0, 12);
  return { pairs, digest };
}
