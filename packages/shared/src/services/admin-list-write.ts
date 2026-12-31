/**
 * The ONE admin LIST write (spec §9.2 items 8, 11, 28(b); OD-107, OD-121; F-174).
 *
 * `writeAdminFieldValue` (admin-field-write.ts) writes one field of one row. A list edit adds, edits
 * or removes whole rows, and after it the WHOLE list is admin-owned (OD-107). In ONE transaction:
 *   1. lock the IPO's `ipos` row FOR NO KEY UPDATE — the lock every list writer takes before it
 *      reads the hold (admin-list-hold.ts), so an admin save and a writer never interleave (item 19);
 *   2. read the current list, apply the change (a remove needs a short reason, item 28(b));
 *   3. write the list (the `ipos.lead_managers` array, the child table's rows, or the anchor row's
 *      `investor_list`);
 *   4. upsert the list's hold in `field_protection_metadata` (removing every row leaves the list
 *      admin-EMPTY, which holds like any admin value, OD-121);
 *   5. write the `audit_logs` row with the list before and after, the op, the row and the reason.
 * Lead managers also get the `field_sources` ADMIN provenance row, as any `ipos` field does (§2.7).
 * Cache keys are dropped AFTER commit by the web wrapper, as for a field save (F-171).
 */
import { markAdminTransaction } from './admin-txn-mark';
import { gateStoredNewFields } from '../write-path/new-field-context-db';
import { checkAnchor } from '../write-path/new-field-checks';
import { newFieldsEnforced } from '../write-path/new-field-rules';
import { isHiddenIpo, IPO_HIDDEN_ADMIN_REASON } from './scraper-write-block';
import { createHash } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTable } from 'drizzle-orm/pg-core';
import * as schema from '../db/schema';
import { readDatabaseNow } from '../db/database-clock';
import {
  anchorInvestors,
  auditLogs,
  fieldProtectionMetadata,
  fieldSources,
  financialStatements,
  ipoIntermediaries,
  ipoRiskFactors,
  ipos,
  peerCompanies,
  promoters,
} from '../db/schema';
import { rowKeyForName } from '../utils/company-name-normalizer';
import { headingHashForRiskFactor } from '../utils/risk-factor-heading-key';
import { ADMIN_LIST_SPECS, lockAndReadListOwnership, recomputeOpenListSuggestions, upsertListHold, type AdminListName } from './admin-list-hold';
import { applyAdminLeadManagerChange, renameBrlmChildRow } from './brlm-child-row-sync';
import type { AdminActor } from './admin-field-write';
import { IPORepository } from '../repositories/ipo-repository';

export { ADMIN_LIST_SUGGESTION_REASON, ADMIN_LISTS, listRowKey, type AdminListName } from './admin-list-hold';

type Db = NodePgDatabase<typeof schema>;
type Row = Record<string, unknown>;

export const ADMIN_LIST_AUDIT_ACTION = 'List Updated';

/** §9.2 item 20: a list save without the token the editor opened with is refused, never filled in. */
export const STALE_LIST_EDITOR_REASON = 'stale editor, reload: the list save carries no version token (expectedVersion); reopen the list and save again';
export const LIST_CONFLICT_REASON = 'someone else changed this list after you opened it; reload to see the current list, then make your change again';

/** A removal reason shorter than this is refused (item 28(b): "takes a short reason"). */
const MIN_REASON = 3;

export type AdminListOp =
  | { kind: 'add'; row: Row }
  | { kind: 'edit'; rowKey: string; row: Row }
  | { kind: 'remove'; rowKeys: string[]; reason: string };

export interface AdminListChangeInput {
  ipoId: string;
  list: AdminListName;
  op: AdminListOp;
  actor: AdminActor;
  entryPoint: string;
  /**
   * §9.2 item 20: the list's version token the editor opened with (`readAdminList().version`). A save
   * whose token no longer matches (another admin, or a writer, changed the list meanwhile) is refused
   * with CONFLICT, never merged.
   */
  expectedVersion: string;
  /** OD-108: a row that fails its value check may still be kept with a written reason, as the field editor allows. */
  overrideReason?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export type AdminListChangeResult =
  | { kind: 'OK'; ipoId: string; slug: string; list: AdminListName; before: string[]; after: string[]; version: string }
  | { kind: 'CONFLICT'; reason: string; current: string[]; currentVersion: string }
  | { kind: 'INVALID'; reason: string }
  | { kind: 'NOT_FOUND'; reason: string }
  /** OD-150: the IPO is hidden; a hidden row is view-only until unhidden. */
  | { kind: 'HIDDEN'; reason: string };

const anchorPercent = (rows: readonly Row[]) => rows.reduce((total, r) => total + (Number(r.percentOfIssue) || 0), 0);

/** Child tables whose rows ARE the list (one row per list entry). */
const NEW_FIELD_LIST_KEYS: Partial<Record<AdminListName, string>> = {
  anchor_investors: 'anchorInvestors',
  peer_companies: 'peerCompanies',
  financial_statements: 'financialStatements',
};

const ROW_TABLES: Partial<Record<AdminListName, PgTable & { ipoId: unknown }>> = {
  promoters: promoters as never,
  peer_companies: peerCompanies as never,
  ipo_intermediaries: ipoIntermediaries as never,
  financial_statements: financialStatements as never,
  ipo_risk_factors: ipoRiskFactors as never,
};

/** Columns an admin row never sets (identity, owner, bookkeeping) — the server derives them. */
const NEVER_SET = new Set(['id', 'ipoId', 'createdAt', 'updatedAt', 'lastUpdated']);

/** Fill the derived row-key column the writers fill, so an admin row keys the same way (R-158). */
function withDerivedKey(list: AdminListName, row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) if (!NEVER_SET.has(k)) out[k] = v;
  if (list === 'promoters' || list === 'ipo_intermediaries') out.normalizedName = rowKeyForName(String(out.name ?? '')) ?? '';
  if (list === 'peer_companies') out.normalizedName = rowKeyForName(String(out.companyName ?? '')) ?? '';
  if (list === 'ipo_risk_factors') out.headingHash = headingHashForRiskFactor(String(out.heading ?? '')) ?? '';
  return out;
}

class Refusal extends Error {
  constructor(readonly result: AdminListChangeResult) {
    super('refused');
  }
}

/** Pure: the list after the op, or a refusal reason. Rows are matched by the list's row key. */
export function applyListOp(list: AdminListName, current: readonly Row[], op: AdminListOp): { rows: Row[] } | { invalid: string } {
  const spec = ADMIN_LIST_SPECS[list];
  const keyOf = (r: Row) => spec.key(r);
  if (op.kind === 'add') {
    const row = list === 'lead_managers' || list === 'anchor_investors' ? { ...op.row } : withDerivedKey(list, op.row);
    if (spec.label(row).trim() === '' || spec.label(row).trim() === 'FY ') return { invalid: `${list}: a new row needs its name` };
    if (current.some((r) => keyOf(r) === keyOf(row))) return { invalid: `${list}: "${spec.label(row)}" is already in the list` };
    return { rows: [...current, row] };
  }
  if (op.kind === 'edit') {
    const i = current.findIndex((r) => keyOf(r) === op.rowKey);
    if (i < 0) return { invalid: `${list}: no row with key "${op.rowKey}"` };
    const merged = list === 'lead_managers' || list === 'anchor_investors' ? { ...current[i], ...op.row } : withDerivedKey(list, { ...current[i], ...op.row });
    if (current.some((r, j) => j !== i && keyOf(r) === keyOf(merged))) return { invalid: `${list}: "${spec.label(merged)}" is already in the list` };
    const rows = [...current];
    rows[i] = merged;
    return { rows };
  }
  if (op.reason.trim().length < MIN_REASON) return { invalid: `${list}: removing rows needs a short reason (spec §9.2 item 28(b))` };
  const drop = new Set(op.rowKeys);
  const missing = op.rowKeys.filter((k) => !current.some((r) => keyOf(r) === k));
  if (missing.length > 0) return { invalid: `${list}: no row with key ${missing.map((m) => `"${m}"`).join(', ')}` };
  return { rows: current.filter((r) => !drop.has(keyOf(r))) };
}

async function readList(tx: Db, ipoId: string, list: AdminListName): Promise<Row[]> {
  if (list === 'lead_managers') {
    const [r] = await tx.select({ lm: ipos.leadManagers }).from(ipos).where(eq(ipos.id, ipoId));
    return (Array.isArray(r?.lm) ? r.lm : []).map((name) => ({ name }));
  }
  if (list === 'anchor_investors') {
    const [r] = await tx.select({ l: anchorInvestors.investorList }).from(anchorInvestors).where(eq(anchorInvestors.ipoId, ipoId)).limit(1);
    return ((r?.l ?? []) as unknown as Row[]).map((x) => ({ ...x }));
  }
  const t = ROW_TABLES[list]!;
  return (await tx.select().from(t).where(eq(t.ipoId as never, ipoId))) as Row[];
}

/**
 * The list's version token: a digest of every row as stored (bookkeeping columns included, so any
 * writer's change moves it) plus the hold's `updated_at` (so an admin save that leaves the same rows
 * — e.g. removing then re-adding — still moves it).
 */
async function listVersion(tx: Db, ipoId: string, list: AdminListName, rows: readonly Row[]): Promise<string> {
  const spec = ADMIN_LIST_SPECS[list];
  const [hold] = await tx
    .select({ at: fieldProtectionMetadata.updatedAt })
    .from(fieldProtectionMetadata)
    .where(and(eq(fieldProtectionMetadata.ipoId, ipoId), eq(fieldProtectionMetadata.tableName, spec.holdTable), eq(fieldProtectionMetadata.fieldName, spec.holdField)));
  const keyed = rows.map((r) => [spec.key(r), r] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const body = JSON.stringify({ rows: keyed, hold: hold?.at instanceof Date ? hold.at.toISOString() : (hold?.at ?? null) });
  return createHash('sha256').update(body).digest('hex').slice(0, 32);
}

async function writeList(tx: Db, ipoId: string, list: AdminListName, before: readonly Row[], after: readonly Row[], now: Date): Promise<void> {
  if (list === 'lead_managers') {
    // `ipos` is written ONLY through the shared write path (write-ratchet-baseline.json,
    // docs/architecture/write-path-hardening.md) — the same helper admin-field-write.ts uses for
    // every other `ipos` field, so this list write is not a second, ungated call site.
    await IPORepository.applyAdminCorrigendumValue(tx, ipoId, 'leadManagers', after.map((r) => String(r.name)));
    return;
  }
  if (list === 'anchor_investors') {
    const updated = await tx
      .update(anchorInvestors)
      .set({ investorList: after as never, anchorInvestorsCount: after.length, updatedAt: now })
      .where(eq(anchorInvestors.ipoId, ipoId))
      .returning({ id: anchorInvestors.id });
    if (updated.length === 0) throw new Refusal({ kind: 'INVALID', reason: 'anchor_investors: this IPO has no anchor allocation row yet; its totals and bid date come from the exchange' });
    return;
  }
  // Child table: delete the rows no longer in the list, update the kept ones, insert the new ones.
  const t = ROW_TABLES[list]! as PgTable & { ipoId: unknown; id: unknown };
  const afterIds = new Set(after.map((r) => r.id).filter((id): id is string => typeof id === 'string'));
  const gone = before.map((r) => r.id as string).filter((id) => !afterIds.has(id));
  if (gone.length > 0) await tx.delete(t).where(and(eq(t.ipoId as never, ipoId), inArray(t.id as never, gone)));
  for (const r of after) {
    const values: Row = {};
    for (const [k, v] of Object.entries(r)) if (!NEVER_SET.has(k)) values[k] = v;
    if (typeof r.id === 'string') {
      await tx.update(t).set({ ...values, updatedAt: now } as never).where(eq(t.id as never, r.id));
    } else {
      await tx.insert(t).values({ ...values, ipoId } as never);
    }
  }
}

const brlmNames = (rows: readonly Row[]) => rows.filter((r) => r.role === 'BRLM').map((r) => String(r.name));

/** The `field_sources` ADMIN row of `ipos.leadManagers`, as any `ipos` field gets (§2.7). */
async function stampAdminLeadManagers(tx: Db, input: AdminListChangeInput, previous: readonly Row[], now: Date): Promise<void> {
  const { ipoId, actor } = input;
  const lineage = { method: 'ADMIN_LIST', entryPoint: input.entryPoint, by: actor.name, adminId: actor.adminId };
  const previousValue = JSON.stringify(previous.map((r) => String(r.name)));
  await tx
    .insert(fieldSources)
    .values({ ipoId, tableName: 'ipos', rowKey: '', fieldName: 'leadManagers', source: 'ADMIN', dataLineage: lineage, previousValue, updatedBy: actor.name, updatedAt: now } as never)
    .onConflictDoUpdate({
      target: [fieldSources.ipoId, fieldSources.tableName, fieldSources.rowKey, fieldSources.fieldName],
      set: { source: 'ADMIN', dataLineage: lineage, previousValue, updatedBy: actor.name, updatedAt: now } as never,
    });
}

/**
 * Requirement 8.5: the other direction. The page reads lead managers from the BRLM rows AND from
 * `ipos.lead_managers`, so a save of the intermediaries list writes and holds the column too; a later
 * different list is then a suggestion, and an emptied list stays empty. An IPO with no BRLM row before
 * or after the save keeps its column (the page reads only the column there).
 */
async function followBrlmRowsInLeadManagers(tx: Db, input: AdminListChangeInput, before: readonly Row[], after: readonly Row[], now: Date): Promise<void> {
  const names = brlmNames(after);
  if (names.length === 0 && brlmNames(before).length === 0) return;
  const { ipoId, actor } = input;
  const column = await readList(tx, ipoId, 'lead_managers');
  const key = (name: string) => ADMIN_LIST_SPECS.lead_managers.key({ name });
  // With no BRLM row stored the page shows the column's names, so a first BRLM row joins them: they get rows too.
  if (brlmNames(before).length === 0) {
    const have = new Set(names.map(key));
    const shown = column.map((r) => String(r.name)).filter((name) => !have.has(key(name)));
    if (shown.length > 0) {
      await tx.insert(ipoIntermediaries).values(shown.map((name) => ({ ipoId, role: 'BRLM' as const, name, normalizedName: key(name) })));
      names.push(...shown);
    }
  }
  // Names keep the column's order (the page's summary names the first); new ones go last.
  const position = new Map(column.map((r, i) => [key(String(r.name)), i]));
  const next = [...names].sort((a, b) => (position.get(key(a)) ?? column.length) - (position.get(key(b)) ?? column.length));
  await IPORepository.applyAdminCorrigendumValue(tx, ipoId, 'leadManagers', next);
  await upsertListHold(tx as never, { ipoId, list: 'lead_managers', by: actor.name, editNote: 'Follows the intermediaries list save', at: now });
  await recomputeOpenListSuggestions(tx as never, { ipoId, list: 'lead_managers', adminRows: next.map((name) => ({ name })), by: actor.name });
  const oldValue = JSON.stringify(column.map((r) => String(r.name)));
  const newValue = JSON.stringify(next);
  if (oldValue === newValue) return;
  await stampAdminLeadManagers(tx, input, column, now);
  await tx.insert(auditLogs).values({
    timestamp: now,
    adminUser: actor.name,
    actionType: ADMIN_LIST_AUDIT_ACTION,
    ipoId,
    tableName: ADMIN_LIST_SPECS.lead_managers.holdTable,
    fieldName: ADMIN_LIST_SPECS.lead_managers.holdField,
    oldValue,
    newValue,
    details: { list: 'lead_managers', op: input.op.kind, via: 'ipo_intermediaries', reason: input.op.kind === 'remove' ? input.op.reason.trim() : null, entryPoint: input.entryPoint, adminId: actor.adminId },
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    success: true,
    createdAt: now,
  });
}

export async function writeAdminListChange(db: Db, input: AdminListChangeInput): Promise<AdminListChangeResult> {
  const { ipoId, list, op, actor } = input;
  if (!(list in ADMIN_LIST_SPECS)) return { kind: 'INVALID', reason: `unknown list "${list}"` };
  if (!actor?.adminId || !actor?.name) return { kind: 'INVALID', reason: 'an admin list write needs the admin (OD-104)' };
  if (typeof input.expectedVersion !== 'string' || input.expectedVersion === '') return { kind: 'INVALID', reason: STALE_LIST_EDITOR_REASON };
  const spec = ADMIN_LIST_SPECS[list];
  try {
    return await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Db;
      await markAdminTransaction(tx as never);
      const { exists } = await lockAndReadListOwnership(tx as never, ipoId, list);
      if (!exists) throw new Refusal({ kind: 'NOT_FOUND', reason: `IPO ${ipoId} does not exist` });
      const [{ slug, hiddenAt }] = await tx.select({ slug: ipos.slug, hiddenAt: ipos.hiddenAt }).from(ipos).where(eq(ipos.id, ipoId));
      if (isHiddenIpo({ hiddenAt })) throw new Refusal({ kind: 'HIDDEN', reason: IPO_HIDDEN_ADMIN_REASON });
      const before = await readList(tx, ipoId, list);
      const currentVersion = await listVersion(tx, ipoId, list, before);
      if (currentVersion !== input.expectedVersion) {
        throw new Refusal({ kind: 'CONFLICT', reason: LIST_CONFLICT_REASON, current: before.map((r) => spec.label(r)), currentVersion });
      }
      const next = applyListOp(list, before, op);
      if ('invalid' in next) throw new Refusal({ kind: 'INVALID', reason: next.invalid });
      // D56: the added or edited rows of a new page list pass their value check. Rows already stored are not
      // judged again, so a list with several bad rows can be repaired one row at a time.
      const newListKey = NEW_FIELD_LIST_KEYS[list];
      const overrideReason = input.overrideReason?.trim() || null;
      if (newListKey && op.kind !== 'remove') {
        const changed = next.rows.filter((r) => !before.includes(r));
        const verdict = await gateStoredNewFields(db, { door: 'admin-list-write', source: 'ADMIN', ipoId, values: { [newListKey]: changed } });
        const problems = verdict.refused.length > 0 ? verdict.findings.map((f) => f.message) : [];
        // The anchor percentages are a rule of the whole list: judged when the change raises their total.
        if (list === 'anchor_investors' && newFieldsEnforced() && anchorPercent(next.rows) > anchorPercent(before)) {
          problems.push(...checkAnchor(next.rows.map((r) => ({ percentOfIssue: Number(r.percentOfIssue) || 0 })), {}).map((i) => i.message));
        }
        if (problems.length > 0 && !overrideReason) {
          throw new Refusal({ kind: 'INVALID', reason: `${list}: ${problems.join('; ')}. Save again with a written reason to keep it.` });
        }
      }
      const now = await readDatabaseNow(tx);
      let renamed: { before: string[]; after: string[] } | null = null;
      if (list === 'lead_managers' && op.kind === 'edit') {
        const i = before.findIndex((r) => spec.key(r) === op.rowKey);
        renamed = await renameBrlmChildRow(tx as never, ipoId, String(before[i].name), String(next.rows[i].name));
      }
      await writeList(tx, ipoId, list, before, next.rows, now);

      const labels = (rows: readonly Row[]) => rows.map((r) => spec.label(r));
      const editNote =
        op.kind === 'remove'
          ? `List rows removed: ${op.reason.trim()}`
          : op.kind === 'add'
            ? `List row added: ${spec.label(next.rows[next.rows.length - 1])}`
            : `List row edited: ${op.rowKey}`;
      await upsertListHold(tx as never, { ipoId, list, by: actor.name, editNote, at: now });
      // #1294 item 2: open document-list suggestions follow the admin's list as it is now.
      await recomputeOpenListSuggestions(tx as never, { ipoId, list, adminRows: await readList(tx, ipoId, list), by: actor.name });

      if (list === 'lead_managers') await stampAdminLeadManagers(tx, input, before, now);
      if (list === 'ipo_intermediaries') await followBrlmRowsInLeadManagers(tx, input, before, next.rows, now);

      // 8.5: an admin-owned intermediaries list is not rebuilt from the column, so this save's own change
      // reaches its BRLM rows here (an unowned one was synced by the column write above).
      if (list === 'lead_managers' && (await lockAndReadListOwnership(tx as never, ipoId, 'ipo_intermediaries')).owned) {
        const brlm = await applyAdminLeadManagerChange(tx as never, ipoId, before.map((r) => String(r.name)), next.rows.map((r) => String(r.name)));
        if (brlm.changed || renamed) {
          await recomputeOpenListSuggestions(tx as never, { ipoId, list: 'ipo_intermediaries', adminRows: await readList(tx, ipoId, 'ipo_intermediaries'), by: actor.name });
          await tx.insert(auditLogs).values({
            timestamp: now,
            adminUser: actor.name,
            actionType: ADMIN_LIST_AUDIT_ACTION,
            ipoId,
            tableName: 'ipo_intermediaries',
            fieldName: ADMIN_LIST_SPECS.ipo_intermediaries.holdField,
            oldValue: JSON.stringify((renamed?.before ?? brlm.before).map((n) => `${n} (BRLM)`)),
            newValue: JSON.stringify(brlm.after.map((n) => `${n} (BRLM)`)),
            details: { list: 'ipo_intermediaries', op: op.kind, via: 'lead_managers', reason: op.kind === 'remove' ? op.reason.trim() : null, entryPoint: input.entryPoint, adminId: actor.adminId },
            ipAddress: input.ipAddress ?? null,
            userAgent: input.userAgent ?? null,
            success: true,
            createdAt: now,
          });
        }
      }

      await tx.insert(auditLogs).values({
        timestamp: now,
        adminUser: actor.name,
        actionType: ADMIN_LIST_AUDIT_ACTION,
        ipoId,
        tableName: spec.holdTable,
        fieldName: spec.holdField,
        oldValue: JSON.stringify(labels(before)),
        newValue: JSON.stringify(labels(next.rows)),
        details: {
          list,
          op: op.kind,
          rowKeys: op.kind === 'remove' ? op.rowKeys : op.kind === 'edit' ? [op.rowKey] : [spec.key(next.rows[next.rows.length - 1])],
          reason: op.kind === 'remove' ? op.reason.trim() : null,
          overrideReason,
          entryPoint: input.entryPoint,
          adminId: actor.adminId,
        },
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        success: true,
        createdAt: now,
      });
      const version = await listVersion(tx, ipoId, list, await readList(tx, ipoId, list));
      return { kind: 'OK' as const, ipoId, slug, list, before: labels(before), after: labels(next.rows), version };
    });
  } catch (error) {
    if (error instanceof Refusal) return error.result;
    throw error;
  }
}

/** Read one list for the editor (labels + row keys + the version token a save must carry), outside any write. */
export async function readAdminList(
  db: Db,
  ipoId: string,
  list: AdminListName
): Promise<{ owned: boolean; version: string; rows: Array<{ key: string; label: string; row: Row }> }> {
  const spec = ADMIN_LIST_SPECS[list];
  const rows = await readList(db, ipoId, list);
  const prot = await db
    .select({ p: fieldProtectionMetadata.isProtected })
    .from(fieldProtectionMetadata)
    .where(and(eq(fieldProtectionMetadata.ipoId, ipoId), eq(fieldProtectionMetadata.tableName, spec.holdTable), eq(fieldProtectionMetadata.fieldName, spec.holdField)));
  const version = await listVersion(db, ipoId, list, rows);
  return { owned: prot.some((p) => p.p === true), version, rows: rows.map((row) => ({ key: spec.key(row), label: spec.label(row), row })) };
}

/**
 * #1294 item 2: a field edit on a list row (a peer row, admin-field-write) changes the list too, so the
 * list's open suggestions are recomputed against the list as stored after that edit, in the same tx.
 */
export async function recomputeListSuggestionsAfterRowEdit(tx: Db, ipoId: string, list: AdminListName, by: string) {
  return recomputeOpenListSuggestions(tx as never, { ipoId, list, adminRows: await readList(tx, ipoId, list), by });
}
