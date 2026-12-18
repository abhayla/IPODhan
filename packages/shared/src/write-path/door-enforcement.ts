/**
 * W12 (D50): per-door enforcement switches. Pure plumbing: this file only answers "is this door
 * enforced?"; it does not run the gate rules and nothing calls it to refuse a write yet.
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
  'backfill-lot-size-from-chittorgarh': 'fill-jobs',
  'lone-leg-repair.clear': 'fill-jobs',
};

/**
 * Doors that exist in code but are not in a group yet. They stay shadow whatever the flags say.
 * ipo-repository.update serves status, admin and merge callers alike, so it needs a per-caller
 * door name before it can join a group; the ratchet test fails if a new door appears in neither list.
 */
export const UNGROUPED_DOORS: readonly string[] = ['ipo-repository.update'];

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
