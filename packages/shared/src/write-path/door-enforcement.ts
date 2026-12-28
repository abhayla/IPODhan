/**
 * W12 (D50): per-door enforcement switches. Pure plumbing: this file only answers "is this door
 * enforced?"; it does not run the gate rules; `gateWrite` (write-gate.ts) asks it before a door refuses a write.
 *
 * Doors switch one group at a time, in this order. A group is enforced only when its own flag is
 * exactly `enforce` AND every earlier group is enforced too, so a later door can never be switched
 * on ahead of an earlier one. Anything else (unset, typo, empty) is shadow: fail closed to log-only.
 */
export const DOOR_GROUPS = ['main-merge', 'documents', 'fill-jobs', 'status', 'admin'] as const;
export type DoorGroup = (typeof DOOR_GROUPS)[number];
export type DoorMode = 'shadow' | 'enforce';

export const ENFORCE_FLAG_BY_GROUP: Record<DoorGroup, string> = {
  'main-merge': 'WRITE_GATE_ENFORCE_MAIN_MERGE',
  documents: 'WRITE_GATE_ENFORCE_DOCUMENTS',
  'fill-jobs': 'WRITE_GATE_ENFORCE_FILL_JOBS',
  status: 'WRITE_GATE_ENFORCE_STATUS',
  admin: 'WRITE_GATE_ENFORCE_ADMIN',
};

/** Every door name passed to shadowGate or the persister contexts, and the group it belongs to. */
export const DOOR_GROUP_BY_DOOR: Readonly<Record<string, DoorGroup>> = {
  'data-persister.upsertIPO': 'main-merge',
  consolidation: 'main-merge',
  fallback: 'main-merge',
  'persister-create': 'main-merge',
  'orchestrator-create': 'main-merge',
  'orchestrator-update': 'main-merge',
  'filing-persister.persistFilingExtraction': 'documents',
  'filing-share-facts': 'documents',
  'filing-lm-combined': 'documents',
  // A document claim that travels a merge code path is judged with the documents group, not the main merge.
  'data-persister.upsertIPO:document': 'documents',
  'ipo-repository.update:merge-document': 'documents',
  'backfill-lot-size-from-chittorgarh': 'fill-jobs',
  'lone-leg-repair.clear': 'fill-jobs',
  'market-maker-fill': 'fill-jobs',
  'ipo-repository.update:fill': 'fill-jobs',
  'ipo-repository.update:merge': 'main-merge',
  'ipo-repository.update:status': 'status',
  'ipo-repository.update:admin': 'admin',
};

/**
 * Doors that exist in code but are not in a group yet. They stay shadow whatever the flags say.
 * `ipo-repository.update` is the default door of a caller that names none of the `RepositoryDoorOption`
 * doors (repair `apply*` tools, rating, a document-read hint or objective with no quote yet); `ipo-repository.create` is a count-only door for new rows.
 * The ratchet test fails if a new door appears in neither list.
 */
export const UNGROUPED_DOORS: readonly string[] = [
  'ipo-repository.update', 'ipo-repository.create',
  // New-page-field value checks only (D56): refused under WRITE_GATE_ENFORCE_NEW_FIELDS, never by a group flag.
  'admin-field-write', 'admin-list-write', 'anchor-persister', 'consolidation.child-row', 'createPeerCompanies', 'createSubscriptionSnapshot',
  'cg-issue-structure-fill', 'cg-offer-fill', 'cg-sme-category-fill', 'issuer-contact-fill', 'listing-performance.writeDayPrices',
  // Document text (About, strengths, objects quotes, sellers): the caller drops a refused value itself.
  'filing-text-facts',
];

/**
 * The door a caller of `ipo-repository.update` / `updateReportingHolds` names so its write maps to a
 * group: `:merge` = a web/API consolidation write, `:merge-document` = the same write carrying a
 * document claim, `:fill` = a job that fills values from a web page or API, `:status` = status and date
 * passes, `:admin` = a write made on an admin's behalf. Omitted = the ungrouped `ipo-repository.update`.
 */
export interface RepositoryDoorOption {
  door?: 'ipo-repository.update:merge' | 'ipo-repository.update:merge-document' | 'ipo-repository.update:fill' | 'ipo-repository.update:status' | 'ipo-repository.update:admin';
}

/**
 * True for a claim read from an offer document. Every filing type is written with source `DRHP`
 * (`scraperSourceForDocType`), so such a write needs a quote and page and belongs to the documents group.
 */
export function isDocumentClaim(source: string | null | undefined): boolean {
  return source === 'DRHP';
}

const BOOKKEEPING: ReadonlySet<string> = new Set(['id', 'createdAt', 'updatedAt']);

/**
 * A main-merge refusal costs the bad field, not the record: the fields to leave out of the write, so
 * the stored value stays and another source can supply it. Null = refuse the whole write (an issue that
 * names no field, a bad `required` field, or nothing left to write).
 */
export function fieldsToDrop(
  fields: Record<string, unknown>,
  issues: readonly { field?: string }[],
  required: readonly string[] = []
): string[] | null {
  if (issues.some((i) => !i.field || required.includes(i.field))) return null;
  const bad = new Set(issues.map((i) => i.field as string));
  const left = Object.keys(fields).filter((k) => fields[k] !== undefined && !BOOKKEEPING.has(k) && !bad.has(k));
  return left.length > 0 ? [...bad] : null;
}

export function doorGroupFor(door: string): DoorGroup | null {
  return DOOR_GROUP_BY_DOOR[door] ?? null;
}

type Env = Record<string, string | undefined>;

export function enforcedGroups(env: Env = process.env): DoorGroup[] {
  const enforced: DoorGroup[] = [];
  for (const group of DOOR_GROUPS) {
    if (env[ENFORCE_FLAG_BY_GROUP[group]] !== 'enforce') break;
    enforced.push(group);
  }
  return enforced;
}

export function doorMode(door: string, env: Env = process.env): DoorMode {
  const group = doorGroupFor(door);
  if (!group) return 'shadow';
  return enforcedGroups(env).includes(group) ? 'enforce' : 'shadow';
}

/** Flags set to `enforce` that are ignored because an earlier group is not enforced: surface these in logs. */
export function skippedEnforceFlags(env: Env = process.env): string[] {
  const active = new Set(enforcedGroups(env));
  return DOOR_GROUPS.filter((g) => env[ENFORCE_FLAG_BY_GROUP[g]] === 'enforce' && !active.has(g)).map((g) => ENFORCE_FLAG_BY_GROUP[g]);
}
