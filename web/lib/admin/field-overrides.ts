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
  ipoFieldWinners,
  ipoSourceRows,
  ipos,
  writePathRuleChanges,
} from '@ipodhan/shared/db/schema';
import {
  checkOverrideRequest,
  checkRuleChange,
  previewOverride,
  splitFieldKey,
  type OverrideIssue,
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
  return editorFieldCatalog('MAINBOARD').some((f) => f.key === fieldKey && f.mode === 'panel');
}

export function editableFieldKeys(): string[] {
  return editorFieldCatalog('MAINBOARD')
    .filter((f) => f.mode === 'panel' && (f.tableName === 'ipos' || f.tableName === 'ipo_details'))
    .map((f) => f.key);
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
  const issues = checkOverrideRequest(req);
  if (!isEditorField(req.fieldKey)) issues.push({ code: 'OVERRIDE_FIELD_INVALID', message: `${req.fieldKey} is not an editable field` });
  if (issues.length) return { issues, rows: [] };
  const { table, column } = splitOk(req.fieldKey);
  const db = getDb();
  const [ipoRows, shown, overrides, winners] = await Promise.all([
    db.select({ id: ipos.id, name: ipos.companyName }).from(ipos).where(inArray(ipos.id, req.ipoIds)),
    currentValues(req.ipoIds, req.fieldKey),
    db
      .select()
      .from(ipoFieldOverrides)
      .where(and(inArray(ipoFieldOverrides.ipoId, req.ipoIds), eq(ipoFieldOverrides.tableName, table), eq(ipoFieldOverrides.fieldName, column))),
    db
      .select({ ipoId: ipoFieldWinners.ipoId, source: ipoSourceRows.sourceType })
      .from(ipoFieldWinners)
      .leftJoin(ipoSourceRows, eq(ipoSourceRows.id, ipoFieldWinners.winnerSourceRowId))
      .where(and(inArray(ipoFieldWinners.ipoId, req.ipoIds), eq(ipoFieldWinners.tableName, table), eq(ipoFieldWinners.fieldName, column))),
  ]);
  const ovBy = new Map(overrides.map((o) => [o.ipoId, o.value]));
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
      existingOverride: ovBy.has(r.id) ? ovBy.get(r.id) : undefined,
    })),
    req.value
  );
  return { issues: [], rows };
}

/** Saves after re-running the preview (so the saved set is exactly what was checked). */
export async function saveOverrides(req: OverrideRequest, adminName: string): Promise<{ issues: OverrideIssue[]; saved: number }> {
  const { issues, rows } = await buildPreview(req);
  if (issues.length) return { issues, saved: 0 };
  const { table, column } = splitOk(req.fieldKey);
  const todo = rows.filter((r) => r.change !== 'NO_CHANGE');
  if (todo.length === 0) return { issues: [], saved: 0 };
  const batchId = todo.length > 1 ? randomUUID() : null;
  const db = getDb();
  await db.transaction(async (tx) => {
    for (const r of todo) {
      const data = { value: req.value, reason: req.reason.trim(), createdBy: adminName, batchId, createdAt: sql`now()` };
      await tx
        .insert(ipoFieldOverrides)
        .values({ ipoId: r.ipoId, tableName: table, rowKey: '', fieldName: column, ...data })
        .onConflictDoUpdate({
          target: [ipoFieldOverrides.ipoId, ipoFieldOverrides.tableName, ipoFieldOverrides.rowKey, ipoFieldOverrides.fieldName],
          set: data,
        });
    }
  });
  return { issues: [], saved: todo.length };
}

export async function removeOverride(ipoId: string, fieldKey: string): Promise<number> {
  const { table, column } = splitOk(fieldKey);
  const gone = await getDb()
    .delete(ipoFieldOverrides)
    .where(and(eq(ipoFieldOverrides.ipoId, ipoId), eq(ipoFieldOverrides.tableName, table), eq(ipoFieldOverrides.fieldName, column)))
    .returning({ id: ipoFieldOverrides.id });
  return gone.length;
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
      value: ipoFieldOverrides.value,
      reason: ipoFieldOverrides.reason,
      createdBy: ipoFieldOverrides.createdBy,
      createdAt: ipoFieldOverrides.createdAt,
    })
    .from(ipoFieldOverrides)
    .innerJoin(ipos, eq(ipos.id, ipoFieldOverrides.ipoId))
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
  const [det, winners, overrides] = await Promise.all([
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
  ]);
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
        override: o ? { value: o.value, reason: o.reason, by: o.createdBy, at: o.createdAt } : null,
      };
    }),
  };
}

/** D31: the record of a rank-rule-set change. The rule table itself arrives with W5b. */
export async function recordRuleChange(c: RuleChangeInput & { fieldGroup?: string }): Promise<{ issues: OverrideIssue[] }> {
  const issues = checkRuleChange(c);
  if (issues.length) return { issues };
  await getDb().insert(writePathRuleChanges).values({
    ruleSet: c.ruleSet,
    fieldGroup: c.fieldGroup ?? null,
    reason: c.reason.trim(),
    changedBy: c.changedBy,
    oldOrder: c.oldOrder,
    newOrder: c.newOrder,
  });
  return { issues: [] };
}
