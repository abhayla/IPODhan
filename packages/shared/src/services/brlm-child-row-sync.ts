/**
 * LMC-1959-W2: ipo_intermediaries rows of role BRLM are the child-row copy of ipos.lead_managers.
 * Only the filing persister used to rebuild them, so the NSE, BSE, walk and admin writers could change
 * the column and leave the rows naming other firms. Every writer of the column now calls this inside
 * its own transaction, with the list the column holds after its write.
 *
 * Only role BRLM is touched. A firm kept in the list keeps its row (and the SEBI number and contact
 * lines the filing persister filed on it); a firm dropped loses its row; a new firm gets a bare row.
 * An admin-owned intermediaries list (spec 9.2 item 8, OD-107) is never changed here.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { fieldSources, ipoIntermediaries } from '../db/schema';
import type * as schema from '../db/schema';
import { rowKeyForName } from '../utils/company-name-normalizer';
import { lockAndReadListOwnership } from './admin-list-hold';
import { retireChildRowSources } from '../repositories/field-sources-retirement';

/** Not a manifest field: the record says "this row follows ipos.lead_managers", it is no source's own answer. */
export const BRLM_ROW_FOLLOWS_COLUMN = 'followsLeadManagers';

/**
 * E-floor-row-keys-no-provenance: every BRLM row gets a source record under its own row key, naming the
 * source of `ipos.lead_managers`. Called by both writes, in whichever order they happen: the child-row sync
 * below, and the column's source record (FieldSourcesRepository.trackFieldUpdate).
 *
 * Nothing is filed while the column has no source record, or while another intermediary row of the IPO
 * has no key of its own: q_field_sources_row_key_coverage judges a pair only once one of its rows is keyed.
 */
export async function stampBrlmRowSources(db: NodePgDatabase<typeof schema>, ipoId: string): Promise<void> {
  const [column] = await db
    .select({ source: fieldSources.source, confidence: fieldSources.confidence })
    .from(fieldSources)
    .where(
      and(
        eq(fieldSources.ipoId, ipoId),
        eq(fieldSources.tableName, 'ipos'),
        eq(fieldSources.rowKey, ''),
        eq(fieldSources.fieldName, 'leadManagers')
      )
    )
    .limit(1);
  if (!column) return;
  const rows = await db
    .select({ role: ipoIntermediaries.role, name: ipoIntermediaries.name })
    .from(ipoIntermediaries)
    .where(eq(ipoIntermediaries.ipoId, ipoId));
  const brlmKeys = new Set<string>();
  const otherKeys: string[] = [];
  for (const r of rows) {
    const key = rowKeyForName(r.name);
    if (key === null) continue;
    if (r.role === 'BRLM') brlmKeys.add(`BRLM:${key}`);
    else otherKeys.push(`${r.role}:${key}`);
  }
  if (brlmKeys.size === 0) return;
  if (otherKeys.length > 0) {
    const keyed = await db
      .select({ rowKey: fieldSources.rowKey })
      .from(fieldSources)
      .where(and(eq(fieldSources.ipoId, ipoId), eq(fieldSources.tableName, 'ipo_intermediaries')));
    const have = new Set(keyed.map((r) => r.rowKey));
    if (!otherKeys.every((k) => have.has(k))) return;
  }
  await db
    .insert(fieldSources)
    .values(
      [...brlmKeys].map((rowKey) => ({
        ipoId,
        tableName: 'ipo_intermediaries',
        rowKey,
        fieldName: BRLM_ROW_FOLLOWS_COLUMN,
        source: column.source,
        confidence: column.confidence,
        updatedBy: 'BRLM_ROW_SYNC',
      }))
    )
    .onConflictDoUpdate({
      target: [fieldSources.ipoId, fieldSources.tableName, fieldSources.rowKey, fieldSources.fieldName],
      set: { source: column.source, confidence: column.confidence, updatedAt: sql`now()` },
      setWhere: sql`${fieldSources.source} IS DISTINCT FROM excluded.source`,
    });
}

export interface BrlmSyncResult {
  skipped: 'ADMIN_OWNED' | 'NO_IPO' | null;
  inserted: number;
  deleted: number;
  /** Kept rows whose name was re-spelled to the column's. */
  renamed: number;
}

export async function syncBrlmChildRows(
  tx: NodePgDatabase<typeof schema>,
  ipoId: string,
  names: readonly unknown[] | null | undefined
): Promise<BrlmSyncResult> {
  const wanted = new Map<string, string>();
  for (const n of names ?? []) {
    if (typeof n !== 'string') continue;
    const key = rowKeyForName(n);
    if (key !== null && !wanted.has(key)) wanted.set(key, n.trim());
  }
  const { exists, owned } = await lockAndReadListOwnership(tx as never, ipoId, 'ipo_intermediaries');
  if (!exists) return { skipped: 'NO_IPO', inserted: 0, deleted: 0, renamed: 0 };
  if (owned) return { skipped: 'ADMIN_OWNED', inserted: 0, deleted: 0, renamed: 0 };

  const stored = await tx
    .select({ id: ipoIntermediaries.id, key: ipoIntermediaries.normalizedName, name: ipoIntermediaries.name })
    .from(ipoIntermediaries)
    .where(and(eq(ipoIntermediaries.ipoId, ipoId), eq(ipoIntermediaries.role, 'BRLM')));

  const keep = new Set<string>();
  const drop: string[] = [];
  const droppedKeys: string[] = [];
  const rename: Array<{ id: string; name: string }> = [];
  for (const r of stored) {
    const key = r.key !== '' ? r.key : rowKeyForName(r.name);
    if (key !== null && wanted.has(key) && !keep.has(key)) {
      keep.add(key);
      const spelled = wanted.get(key) as string;
      if (r.name !== spelled) rename.push({ id: r.id, name: spelled });
    } else {
      drop.push(r.id);
      // The filing persister files a source record per BRLM row under `BRLM:<key>` (OD-157): a deleted row
      // takes its records to field_sources_retired, so no live record points at a deleted child row.
      if (r.key !== '') droppedKeys.push(`BRLM:${r.key}`);
      if (key !== null && key !== r.key) droppedKeys.push(`BRLM:${key}`);
    }
  }
  for (const id of drop) await tx.delete(ipoIntermediaries).where(eq(ipoIntermediaries.id, id));
  for (const r of rename) await tx.update(ipoIntermediaries).set({ name: r.name }).where(eq(ipoIntermediaries.id, r.id));
  await retireChildRowSources(tx, {
    ipoId,
    tableName: 'ipo_intermediaries',
    rowKeys: droppedKeys.filter((k) => !keep.has(k.slice('BRLM:'.length))),
    reason: 'LMC-1959-W2: ipos.lead_managers no longer names this firm',
  });
  const add = [...wanted].filter(([key]) => !keep.has(key));
  if (add.length > 0) {
    await tx.insert(ipoIntermediaries).values(
      add.map(([key, name]) => ({
        ipoId,
        role: 'BRLM' as const,
        name,
        normalizedName: key,
        sebiRegNo: null,
        contactPerson: null,
        phone: null,
        email: null,
        grievanceEmail: null,
      }))
    );
  }
  await stampBrlmRowSources(tx, ipoId);
  return { skipped: null, inserted: add.length, deleted: drop.length, renamed: rename.length };
}

/**
 * Requirement 8.5: the admin's lead manager save on an admin-owned intermediaries list. The page shows the
 * BRLM rows, so ONLY what this save changed is applied to them: names it removed, added or re-spelled.
 * Every other row is the admin's and stays; a name the column merely still holds is never brought back.
 */
export async function applyAdminLeadManagerChange(
  tx: NodePgDatabase<typeof schema>,
  ipoId: string,
  before: readonly string[],
  after: readonly string[]
): Promise<{ changed: boolean; before: string[]; after: string[] }> {
  const keyed = (names: readonly string[]) =>
    new Map(names.flatMap((n) => (rowKeyForName(n) === null ? [] : [[rowKeyForName(n) as string, n.trim()] as const])));
  const was = keyed(before);
  const now = keyed(after);
  const stored = await tx
    .select({ id: ipoIntermediaries.id, key: ipoIntermediaries.normalizedName, name: ipoIntermediaries.name })
    .from(ipoIntermediaries)
    .where(and(eq(ipoIntermediaries.ipoId, ipoId), eq(ipoIntermediaries.role, 'BRLM')));
  const names = new Map(stored.map((r) => [r.key !== '' ? r.key : (rowKeyForName(r.name) ?? r.name), r]));
  const result = new Map([...names].map(([key, r]) => [key, r.name]));
  let changed = false;
  const droppedKeys: string[] = [];
  for (const [key, row] of names) {
    if (was.has(key) && !now.has(key)) {
      await tx.delete(ipoIntermediaries).where(eq(ipoIntermediaries.id, row.id));
      if (row.key !== '') droppedKeys.push(`BRLM:${row.key}`);
      result.delete(key);
      changed = true;
    } else if (was.has(key) && now.has(key) && was.get(key) !== now.get(key)) {
      await tx.update(ipoIntermediaries).set({ name: now.get(key) as string }).where(eq(ipoIntermediaries.id, row.id));
      result.set(key, now.get(key) as string);
      changed = true;
    }
  }
  for (const [key, name] of now) {
    if (was.has(key) || names.has(key)) continue;
    await tx.insert(ipoIntermediaries).values({ ipoId, role: 'BRLM' as const, name, normalizedName: key });
    result.set(key, name);
    changed = true;
  }
  await retireChildRowSources(tx, {
    ipoId,
    tableName: 'ipo_intermediaries',
    rowKeys: droppedKeys,
    reason: 'W8-03: the admin removed this firm from the lead managers',
  });
  return { changed, before: stored.map((r) => r.name), after: [...result.values()] };
}

/**
 * Requirement 8.5: a rename on the lead managers list edits the firm's row in place, so its SEBI number and
 * contact lines stay (the same as an edit on the intermediaries list). Removing and adding replaces the row.
 */
export async function renameBrlmChildRow(
  tx: NodePgDatabase<typeof schema>,
  ipoId: string,
  from: string,
  to: string
): Promise<{ before: string[]; after: string[] } | null> {
  const fromKey = rowKeyForName(from);
  const toKey = rowKeyForName(to);
  if (fromKey === null || toKey === null || fromKey === toKey) return null;
  const rows = await tx
    .select({ id: ipoIntermediaries.id, key: ipoIntermediaries.normalizedName, name: ipoIntermediaries.name })
    .from(ipoIntermediaries)
    .where(and(eq(ipoIntermediaries.ipoId, ipoId), eq(ipoIntermediaries.role, 'BRLM')));
  const keyOf = (r: { key: string; name: string }) => (r.key !== '' ? r.key : rowKeyForName(r.name));
  const row = rows.find((r) => keyOf(r) === fromKey);
  if (!row || rows.some((r) => keyOf(r) === toKey)) return null;
  await tx.update(ipoIntermediaries).set({ name: to.trim(), normalizedName: toKey }).where(eq(ipoIntermediaries.id, row.id));
  if (row.key !== '') {
    await retireChildRowSources(tx, {
      ipoId,
      tableName: 'ipo_intermediaries',
      rowKeys: [`BRLM:${row.key}`],
      reason: 'W8-03: the admin renamed this lead manager',
    });
  }
  return { before: rows.map((r) => r.name), after: rows.map((r) => (r.id === row.id ? to.trim() : r.name)) };
}
