/**
 * Dedupe: surplus `ipo_intermediaries` rows that share one row key
 * `(ipo_id, role, normalized_name)` - PR #1523 / prod-ops-recipes.md 8c.
 *
 * WHY: the row-key UNIQUE constraint on (ipo_id, role, normalized_name) cannot be added while two
 * rows share a key. Measured 2026-12-08 on ipodhan_staging: one group, ipo 5031068c-..., role BRLM,
 * "Axis Capital Limited" and "Axis Capital" (both normalize to "axis capital", same created_at, every
 * other field null). 8c has a backfill tool but no dedupe tool for this table.
 *
 * Class: every group of 2+ rows with the same (ipo_id, role, normalized_name) on any slot, any IPO
 * status or segment. Rows still at normalized_name '' are NOT a group here: '' means "not backfilled",
 * the backfill-normalized-name tool owns them, and a lone '' never blocks the constraint.
 *
 * Survivor rule (deterministic): the longest `name` (the fullest legal form), then the earliest
 * `created_at`, then the smallest `id`. Rows that differ in a populated contact field are never
 * collapsed silently: the group is reported as CONFLICT and nothing in it is deleted.
 * A contact field that only a victim holds (the survivor's is empty) is COPIED onto the survivor
 * before the victim is deleted (OD-196): a sole phone, email or registration number is never lost.
 *
 * Usage (from scraper/, tunnel env exported per docs/ops/prod-ops-recipes.md section 1):
 *   npx tsx scripts/dedupe-ipo-intermediaries.ts                  # dry run (default)
 *   npx tsx scripts/dedupe-ipo-intermediaries.ts --apply          # delete surplus rows
 *   npx tsx scripts/dedupe-ipo-intermediaries.ts --apply --allow-prod
 */
import { db } from '@ipodhan/shared';
import { ipoIntermediaries } from '@ipodhan/shared/db/schema';
import { eq } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import { lockAndReadListOwnership } from '@ipodhan/shared/services/admin-list-hold';
import { openRepairDb, writeLedgerFile, type RepairLedgerFieldChange } from './lib/repair-tool.js';

const APPLY = process.argv.includes('--apply');
const ALLOW_PROD = process.argv.includes('--allow-prod');

export interface IntermediaryRow {
  id: string;
  ipoId: string;
  role: string;
  name: string;
  normalizedName: string;
  sebiRegNo: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  grievanceEmail: string | null;
  createdAt: Date | string;
}

export interface DedupeGroup {
  ipoId: string;
  role: string;
  normalizedName: string;
  keep: IntermediaryRow;
  victims: IntermediaryRow[];
  /** Contact fields the survivor lacks and a victim holds; written to the survivor on apply. */
  carry: Partial<Record<(typeof CONTACT_FIELDS)[number], string>>;
}

export interface DedupePlan {
  groups: DedupeGroup[];
  /** Groups whose rows carry different populated contact fields: nothing in them is deleted. */
  conflicts: Array<{ ipoId: string; role: string; normalizedName: string; ids: string[]; fields: string[] }>;
}

const CONTACT_FIELDS = ['sebiRegNo', 'contactPerson', 'phone', 'email', 'grievanceEmail'] as const;

const time = (v: Date | string): number => new Date(v).getTime();

/** Longest name, then earliest created_at, then smallest id. */
export function pickSurvivor(rows: readonly IntermediaryRow[]): IntermediaryRow {
  return [...rows].sort(
    (a, b) => b.name.length - a.name.length || time(a.createdAt) - time(b.createdAt) || a.id.localeCompare(b.id)
  )[0]!;
}

export function planDedupe(rows: readonly IntermediaryRow[]): DedupePlan {
  const byKey = new Map<string, IntermediaryRow[]>();
  for (const row of rows) {
    if (row.normalizedName === '') continue;
    const key = JSON.stringify([row.ipoId, row.role, row.normalizedName]);
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  const plan: DedupePlan = { groups: [], conflicts: [] };
  for (const members of byKey.values()) {
    if (members.length < 2) continue;
    const first = members[0]!;
    const differing = CONTACT_FIELDS.filter((f) => {
      const populated = new Set(members.map((m) => m[f]).filter((v) => v !== null && v !== ''));
      return populated.size > 1;
    });
    if (differing.length > 0) {
      plan.conflicts.push({
        ipoId: first.ipoId,
        role: first.role,
        normalizedName: first.normalizedName,
        ids: members.map((m) => m.id).sort(),
        fields: [...differing],
      });
      continue;
    }
    const keep = pickSurvivor(members);
    const carry: DedupeGroup['carry'] = {};
    for (const f of CONTACT_FIELDS) {
      if (keep[f] !== null && keep[f] !== '') continue;
      const held = members.find((m) => m.id !== keep.id && m[f] !== null && m[f] !== '');
      if (held) carry[f] = held[f] as string;
    }
    plan.groups.push({
      ipoId: first.ipoId,
      role: first.role,
      normalizedName: first.normalizedName,
      keep,
      victims: members.filter((m) => m.id !== keep.id).sort((a, b) => a.id.localeCompare(b.id)),
      carry,
    });
  }
  return plan;
}

export function ledgerChanges(plan: DedupePlan, deletedIds: ReadonlySet<string> | null): RepairLedgerFieldChange[] {
  return plan.groups.flatMap((g) => {
    const gone = g.victims.filter((v) => deletedIds === null || deletedIds.has(v.id));
    const carried = gone.length === 0 ? [] : Object.entries(g.carry).map(([field, value]) => ({
      table: 'ipo_intermediaries',
      rowKey: g.keep.id,
      field,
      before: g.keep[field as (typeof CONTACT_FIELDS)[number]],
      after: value,
    }));
    return [
      ...carried,
      ...gone.map((v) => ({ table: 'ipo_intermediaries', rowKey: v.id, field: '(row)', before: v, after: null })),
    ];
  });
}

async function main(): Promise<void> {
  const opened = await openRepairDb(db as never, { apply: APPLY, allowProd: ALLOW_PROD, toolName: 'dedupe-ipo-intermediaries' });
  console.log(`slot: ${opened.dbName}${opened.isProd ? ' (PRODUCTION)' : ''}, apply=${APPLY}`);

  const result = await db.transaction(async (tx) => {
    const rows = (await tx.select().from(ipoIntermediaries)) as unknown as IntermediaryRow[];
    const plan = planDedupe(rows);
    const deleted = new Set<string>();
    let held = 0;
    if (APPLY) {
      for (const g of plan.groups) {
        if ((await lockAndReadListOwnership(tx as never, g.ipoId, 'ipo_intermediaries')).owned) {
          held += g.victims.length;
          continue;
        }
        for (const v of g.victims) {
          const gone = await tx.delete(ipoIntermediaries).where(eq(ipoIntermediaries.id, v.id)).returning({ id: ipoIntermediaries.id });
          if (gone.length === 1) deleted.add(v.id);
        }
        if (Object.keys(g.carry).length > 0 && g.victims.some((v) => deleted.has(v.id))) {
          await tx.update(ipoIntermediaries).set({ ...g.carry, updatedAt: new Date() }).where(eq(ipoIntermediaries.id, g.keep.id));
        }
      }
    }
    return { plan, deleted, held, totalRows: rows.length };
  });

  const { plan, deleted, held, totalRows } = result;
  console.log(`\ndedupe-ipo-intermediaries - ${APPLY ? 'APPLY' : 'DRY RUN'}: ${totalRows} rows read, ${plan.groups.length} collision group(s)`);
  for (const g of plan.groups) {
    console.log(`  group ipo=${g.ipoId} role=${g.role} key="${g.normalizedName}"`);
    console.log(`    keep   ${g.keep.id} "${g.keep.name}"`);
    for (const [f, v] of Object.entries(g.carry)) console.log(`    carry  ${f}="${v}" from a victim onto the survivor`);
    for (const v of g.victims) console.log(`    ${APPLY && deleted.has(v.id) ? 'DELETED' : 'delete '} ${v.id} "${v.name}"`);
  }
  for (const c of plan.conflicts) {
    console.log(`  CONFLICT (nothing deleted) ipo=${c.ipoId} role=${c.role} key="${c.normalizedName}" ids=${c.ids.join(',')} differing=${c.fields.join(',')}`);
  }
  if (held > 0) console.log(`  left alone (admin-owned list, OD-107): ${held} row(s)`);
  const unresolved = plan.conflicts.length + held;
  console.log(`RESULT would_delete=${plan.groups.reduce((n, g) => n + g.victims.length, 0)} deleted=${deleted.size} unresolved=${unresolved}`);

  const ledgerPath = writeLedgerFile(`logs/dedupe-ipo-intermediaries-${Date.now()}.json`, {
    tool: 'dedupe-ipo-intermediaries',
    mode: APPLY ? 'apply' : 'dry-run',
    generatedAt: new Date().toISOString(),
    changes: ledgerChanges(plan, APPLY ? deleted : null),
    apply: APPLY,
    at: new Date().toISOString(),
  });
  console.log(`ledger: ${ledgerPath}`);
  if (unresolved > 0) process.exitCode = 1;
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((err) => {
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : undefined;
      console.error(`[dedupe-ipo-intermediaries] failed: ${err instanceof Error ? err.message : String(err)}`, cause ? `cause: ${cause}` : '');
      process.exit(1);
    });
}
