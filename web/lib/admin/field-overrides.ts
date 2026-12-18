/**
 * Admin field overrides (designlog D31, M-WRITE W10): server side of the screen and API.
 * An override is a deliberate exception for ONE field of ONE IPO (a group action writes one row per
 * IPO). Nothing here changes `ipos` / `ipo_details`; the resolver (W6) reads the rows. Rank-rule
 * changes never reach past IPOs (D22): only this explicit, previewed, reasoned action does.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, ilike, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import {
  ipoFieldOverrides,
  auditLogs,
  ipoFieldWinners,
  ipoSourceRows,
  ipos,
  writePathRuleChanges,
} from '@ipodhan/shared/db/schema';
import {
  ADMIN_SOURCE_TYPE,
  adminClaimLink,
  adminOverrideToolName,
  buildAdminClaimRow,
  fileAdminClaim,
  type ExistingOverride,
  checkOverrideRequest,
  checkRuleChange,
  previewOverride,
  splitFieldKey,
  type OverrideIssue,
  OVERRIDE_REASON_MIN_CHARS,
  type OverrideRequest,
  type PreviewRow,
  type RuleChangeInput,
} from '@ipodhan/shared/write-path';
import { editorFieldCatalog, ipoTypeKey } from '@/lib/admin/ipo-editor-fields';

export type FieldKeyOk = { table: string; column: string };

function splitOk(fieldKey: string): FieldKeyOk {
  const k = splitFieldKey(fieldKey);
  if (!k) throw new Error(`bad field key ${fieldKey}`);
  return k;
}

/** The field must be one the IPO editor knows for this table, so a typo cannot create a dead override. */
export function isEditorField(fieldKey: string): boolean {
  return ['MAINBOARD', 'SME'].some((t) => editorFieldCatalog(t).some((f) => f.key === fieldKey && f.mode === 'panel'));
}

const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
// The ADMIN row's read time comes from the database clock (same clock as created_at), never the app's.
const databaseNow = async (tx: { execute: (q: ReturnType<typeof sql>) => Promise<{ rows: unknown[] }> }): Promise<Date> =>
  new Date(String(((await tx.execute(sql`SELECT now() AS n`)).rows[0] as { n: Date | string }).n));

export function editableFieldKeys(): string[] {
  const all = [...editorFieldCatalog('MAINBOARD'), ...editorFieldCatalog('SME')];
  return [...new Set(all
    .filter((f) => f.mode === 'panel' && (f.tableName === 'ipos' || f.tableName === 'ipo_details'))
    .map((f) => f.key))];
}

async function currentValues(ipoIds: string[], fieldKey: string): Promise<Map<string, unknown>> {
  const { table, column } = splitOk(fieldKey);
  const db = getDb();
  const idCol = table === 'ipos' ? 'id' : 'ipo_id';
  const res = await db.execute(
    sql`SELECT ${sql.identifier(idCol)} AS ipo_id, to_jsonb(t) -> ${column} AS v FROM ${sql.identifier(table)} t WHERE ${sql.identifier(idCol)} IN (${sql.join(
      ipoIds.map((i) => sql`${i}::uuid`),
      sql`, `
    )})`
  );
  return new Map((res.rows as Array<{ ipo_id: string; v: unknown }>).map((r) => [r.ipo_id, r.v]));
}

export async function buildPreview(req: OverrideRequest): Promise<{ issues: OverrideIssue[]; rows: PreviewRow[] }> {
  const issues = checkOverrideRequest(req, istToday());
  if (!isEditorField(req.fieldKey)) issues.push({ code: 'OVERRIDE_FIELD_INVALID', message: `${req.fieldKey} is not an editable field` });
  if (issues.length) return { issues, rows: [] };
  const { table, column } = splitOk(req.fieldKey);
  const db = getDb();
  const [ipoRows, shown, overrides, winners] = await Promise.all([
    db.select({ id: ipos.id, name: ipos.companyName }).from(ipos).where(inArray(ipos.id, req.ipoIds)),
    currentValues(req.ipoIds, req.fieldKey),
    db
      .select({
        ipoId: ipoFieldOverrides.ipoId,
        decision: ipoFieldOverrides.decision,
        sourceOrder: ipoFieldOverrides.sourceOrder,
        adminFields: ipoSourceRows.fields,
      })
      .from(ipoFieldOverrides)
      .leftJoin(ipoSourceRows, eq(ipoSourceRows.id, ipoFieldOverrides.adminSourceRowId))
      .where(and(inArray(ipoFieldOverrides.ipoId, req.ipoIds), eq(ipoFieldOverrides.tableName, table), eq(ipoFieldOverrides.fieldName, column))),
    db
      .select({ ipoId: ipoFieldWinners.ipoId, source: ipoSourceRows.sourceType })
      .from(ipoFieldWinners)
      .leftJoin(ipoSourceRows, eq(ipoSourceRows.id, ipoFieldWinners.winnerSourceRowId))
      .where(and(inArray(ipoFieldWinners.ipoId, req.ipoIds), eq(ipoFieldWinners.tableName, table), eq(ipoFieldWinners.fieldName, column))),
  ]);
  const exBy = new Map<string, ExistingOverride>(
    overrides.map((o) => [
      o.ipoId,
      o.decision === 'ADMIN_WINS'
        ? { decision: 'ADMIN_WINS' as const, value: (o.adminFields as Record<string, { value?: unknown }> | null)?.[column]?.value }
        : { decision: 'SOURCE_ORDER' as const, sourceOrder: o.sourceOrder as string[] },
    ])
  );
  const winBy = new Map(winners.map((w) => [w.ipoId, w.source]));
  const found = new Set(ipoRows.map((r) => r.id));
  const missing = req.ipoIds.filter((i) => !found.has(i));
  if (missing.length) return { issues: [{ code: 'OVERRIDE_NO_IPO', message: `unknown IPO id: ${missing[0]}` }], rows: [] };
  const rows = previewOverride(
    ipoRows.map((r) => ({
      ipoId: r.id,
      companyName: r.name,
      shownValue: shown.get(r.id) ?? null,
      winnerSource: winBy.get(r.id) ?? null,
      existing: exBy.get(r.id),
    })),
    req
  );
  return { issues: [], rows };
}

/**
 * Saves after re-running the preview (so the saved set is exactly what was checked). A typed value is
 * filed as an ADMIN source row (D13, one row per IPO and field) and the override row points at it.
 */
export async function saveOverrides(req: OverrideRequest, adminName: string): Promise<{ issues: OverrideIssue[]; saved: number }> {
  const { issues, rows } = await buildPreview(req);
  if (issues.length) return { issues, saved: 0 };
  const { table, column } = splitOk(req.fieldKey);
  const todo = rows.filter((r) => r.change !== 'NO_CHANGE');
  if (todo.length === 0) return { issues: [], saved: 0 };
  const batchId = todo.length > 1 ? randomUUID() : null;
  const toolName = adminOverrideToolName(table, column);
  const db = getDb();
  await db.transaction(async (tx) => {
    for (const r of todo) {
      let adminSourceRowId: string | null = null;
      if (req.decision === 'ADMIN_WINS') {
        const claim = { ipoId: r.ipoId, toolName, fields: { [column]: { value: req.value, reason: req.reason.trim() } }, now: await databaseNow(tx) };
        const built = buildAdminClaimRow(claim);
        if (built.ok === false) throw new Error(`ADMIN claim refused: ${built.issues.map((i) => i.message).join('; ')}`);
        const filed = await fileAdminClaim(tx, claim, { dryRun: false });
        if (!filed.filed) throw new Error(`ADMIN claim not saved: ${filed.error ?? 'unknown'}`);
        const [row] = await tx
          .select({ id: ipoSourceRows.id })
          .from(ipoSourceRows)
          .where(and(eq(ipoSourceRows.ipoId, r.ipoId), eq(ipoSourceRows.sourceType, ADMIN_SOURCE_TYPE), eq(ipoSourceRows.link, built.row.link)));
        adminSourceRowId = row.id;
      }
      const data = {
        decision: req.decision,
        sourceOrder: req.decision === 'SOURCE_ORDER' ? req.sourceOrder : null,
        adminSourceRowId,
        reason: req.reason.trim(),
        createdBy: adminName,
        batchId,
        createdAt: sql`now()`,
      };
      await tx
        .insert(ipoFieldOverrides)
        .values({ ipoId: r.ipoId, tableName: table, rowKey: '', fieldName: column, ...data })
        .onConflictDoUpdate({
          target: [ipoFieldOverrides.ipoId, ipoFieldOverrides.tableName, ipoFieldOverrides.rowKey, ipoFieldOverrides.fieldName],
          set: data,
        });
      if (req.decision === 'SOURCE_ORDER') {
        // Switching away from ADMIN_WINS: retire this field's ADMIN row, else it stays a live claim the ranking could still pick.
        await tx
          .delete(ipoSourceRows)
          .where(and(eq(ipoSourceRows.ipoId, r.ipoId), eq(ipoSourceRows.sourceType, ADMIN_SOURCE_TYPE), eq(ipoSourceRows.link, adminClaimLink(toolName))));
      }
    }
  });
  return { issues: [], saved: todo.length };
}

/**
 * Removes the decision and, for ADMIN_WINS, the ADMIN source row it pointed at (else the claim would keep winning).
 * A reason of the same minimum length as a save is required, and it is recorded (who, why, what was removed) in the
 * same transaction as the delete, so a removal can never happen unexplained.
 */
export async function removeOverride(ipoId: string, fieldKey: string, reason: string, adminName: string): Promise<{ issues: OverrideIssue[]; removed: number }> {
  if (typeof reason !== 'string' || reason.trim().length < OVERRIDE_REASON_MIN_CHARS) {
    return { issues: [{ code: 'OVERRIDE_REASON_SHORT', message: `a reason of at least ${OVERRIDE_REASON_MIN_CHARS} characters is required` }], removed: 0 };
  }
  const { table, column } = splitOk(fieldKey);
  const removed = await getDb().transaction(async (tx) => {
    const gone = await tx
      .delete(ipoFieldOverrides)
      .where(and(eq(ipoFieldOverrides.ipoId, ipoId), eq(ipoFieldOverrides.tableName, table), eq(ipoFieldOverrides.fieldName, column)))
      .returning({ id: ipoFieldOverrides.id, adminRow: ipoFieldOverrides.adminSourceRowId, decision: ipoFieldOverrides.decision, sourceOrder: ipoFieldOverrides.sourceOrder, oldReason: ipoFieldOverrides.reason });
    const rowIds = gone.map((g) => g.adminRow).filter((i): i is string => !!i);
    if (rowIds.length) await tx.delete(ipoSourceRows).where(inArray(ipoSourceRows.id, rowIds));
    for (const g of gone) {
      await tx.insert(auditLogs).values({
        adminUser: adminName,
        actionType: 'FIELD_OVERRIDE_REMOVED',
        ipoId,
        tableName: table,
        fieldName: column,
        oldValue: g.decision,
        details: { reason: reason.trim(), decision: g.decision, sourceOrder: g.sourceOrder, savedReason: g.oldReason, entryPoint: '/api/admin/overrides' },
        success: true,
      });
    }
    return gone.length;
  });
  return { issues: [], removed };
}

export async function listOverrides(filter: { fieldKey?: string; ipoId?: string }) {
  const conds = [];
  if (filter.ipoId) conds.push(eq(ipoFieldOverrides.ipoId, filter.ipoId));
  if (filter.fieldKey) {
    const { table, column } = splitOk(filter.fieldKey);
    conds.push(eq(ipoFieldOverrides.tableName, table), eq(ipoFieldOverrides.fieldName, column));
  }
  return getDb()
    .select({
      ipoId: ipoFieldOverrides.ipoId,
      companyName: ipos.companyName,
      slug: ipos.slug,
      field: sql<string>`${ipoFieldOverrides.tableName} || '.' || ${ipoFieldOverrides.fieldName}`,
      decision: ipoFieldOverrides.decision,
      sourceOrder: ipoFieldOverrides.sourceOrder,
      adminFields: ipoSourceRows.fields,
      reason: ipoFieldOverrides.reason,
      createdBy: ipoFieldOverrides.createdBy,
      createdAt: ipoFieldOverrides.createdAt,
    })
    .from(ipoFieldOverrides)
    .innerJoin(ipos, eq(ipos.id, ipoFieldOverrides.ipoId))
    .leftJoin(ipoSourceRows, eq(ipoSourceRows.id, ipoFieldOverrides.adminSourceRowId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(sql`${ipoFieldOverrides.createdAt} DESC`)
    .limit(200);
}

export async function searchIpos(q: string, status?: string, segment?: string) {
  const conds = [];
  if (q.trim()) conds.push(ilike(ipos.companyName, `%${q.trim().replace(/[%_]/g, '')}%`));
  if (status) conds.push(sql`${ipos.status}::text = ${status}`);
  if (segment) conds.push(sql`${ipos.segment}::text = ${segment}`);
  return getDb()
    .select({ id: ipos.id, name: ipos.companyName, slug: ipos.slug, status: ipos.status, segment: ipos.segment })
    .from(ipos)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(sql`${ipos.createdAt} DESC`)
    .limit(200);
}

/** D31 per-field view: shown value, winning source, rule, and any override with who/when/why. */
export async function ipoFieldView(ipoId: string) {
  const db = getDb();
  const [ipo] = await db
    .select({ id: ipos.id, companyName: ipos.companyName, slug: ipos.slug, status: ipos.status, segment: ipos.segment, listingExchanges: ipos.listingExchanges })
    .from(ipos)
    .where(eq(ipos.id, ipoId))
    .limit(1);
  if (!ipo) return null;
  const fields = editorFieldCatalog(ipoTypeKey(ipo)).filter((f) => f.mode === 'panel' && (f.tableName === 'ipos' || f.tableName === 'ipo_details'));
  const [det, winners, overrides, adminRows] = await Promise.all([
    db.execute(sql`SELECT to_jsonb(t) AS j FROM ipo_details t WHERE ipo_id = ${ipoId}::uuid LIMIT 1`),
    db
      .select({
        table: ipoFieldWinners.tableName,
        field: ipoFieldWinners.fieldName,
        ruleSet: ipoFieldWinners.ruleSet,
        reasonCode: ipoFieldWinners.reasonCode,
        reasonText: ipoFieldWinners.reasonText,
        decidedAt: ipoFieldWinners.decidedAt,
        source: ipoSourceRows.sourceType,
        link: ipoSourceRows.link,
      })
      .from(ipoFieldWinners)
      .leftJoin(ipoSourceRows, eq(ipoSourceRows.id, ipoFieldWinners.winnerSourceRowId))
      .where(eq(ipoFieldWinners.ipoId, ipoId)),
    db.select().from(ipoFieldOverrides).where(eq(ipoFieldOverrides.ipoId, ipoId)),
    db
      .select({ id: ipoSourceRows.id, fields: ipoSourceRows.fields })
      .from(ipoSourceRows)
      .where(and(eq(ipoSourceRows.ipoId, ipoId), eq(ipoSourceRows.sourceType, ADMIN_SOURCE_TYPE))),
  ]);
  const adminBy = new Map(adminRows.map((r) => [r.id, r.fields as Record<string, { value?: unknown }>]));
  const adminValue = (rowId: string | null, column: string): unknown => (rowId ? adminBy.get(rowId)?.[column]?.value ?? null : null);
  const detJson = ((det.rows[0] as { j?: Record<string, unknown> } | undefined)?.j ?? {}) as Record<string, unknown>;
  const ipoJson = ((await db.execute(sql`SELECT to_jsonb(t) AS j FROM ipos t WHERE id = ${ipoId}::uuid`)).rows[0] as { j: Record<string, unknown> }).j;
  const wBy = new Map(winners.map((w) => [`${w.table}.${w.field}`, w]));
  const oBy = new Map(overrides.map((o) => [`${o.tableName}.${o.fieldName}`, o]));
  return {
    ipo: { id: ipo.id, name: ipo.companyName, slug: ipo.slug, status: ipo.status, segment: ipo.segment },
    fields: fields.map((f) => {
      const w = wBy.get(f.key);
      const o = oBy.get(f.key);
      return {
        key: f.key,
        shownValue: (f.tableName === 'ipos' ? ipoJson : detJson)[f.column] ?? null,
        winner: w ? { source: w.source ?? 'no source row yet', link: w.link, ruleSet: w.ruleSet, reasonCode: w.reasonCode, reasonText: w.reasonText, decidedAt: w.decidedAt } : null,
        override: o ? { decision: o.decision, sourceOrder: o.sourceOrder, value: adminValue(o.adminSourceRowId, f.column), reason: o.reason, by: o.createdBy, at: o.createdAt } : null,
      };
    }),
  };
}

/** D31: the record of a rank-rule-set change. `db` is the caller's transaction, so the edit and its record commit together. */
export async function recordRuleChange(c: RuleChangeInput & { fieldGroup?: string }, db: Pick<ReturnType<typeof getDb>, 'insert'> = getDb()): Promise<{ issues: OverrideIssue[] }> {
  const issues = checkRuleChange(c);
  if (issues.length) return { issues };
  await db.insert(writePathRuleChanges).values({
    ruleSet: c.ruleSet,
    fieldGroup: c.fieldGroup ?? null,
    reason: c.reason.trim(),
    changedBy: c.changedBy,
    oldOrder: c.oldOrder,
    newOrder: c.newOrder,
  });
  return { issues: [] };
}
