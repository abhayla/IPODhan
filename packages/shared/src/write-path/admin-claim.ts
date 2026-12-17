import { sql } from 'drizzle-orm';
import type { WritePathIssue } from './error-codes';

// D13 / D24: a repair tool never writes a final IPO value. It files an ADMIN source row whose
// fields carry the value and the tool's reason; the rank engine (W6) decides what is shown.
export const ADMIN_SOURCE_TYPE = 'ADMIN' as const;
export const MIN_REASON_LENGTH = 15;

// One home for the ADMIN row link format (W3 of PR 1909). The nightly check
// scripts/lib/orphan-admin-override-rows.mjs carries the same two prefixes; a parity test keeps them equal.
export const ADMIN_LINK_PREFIX = 'admin://';
export const ADMIN_OVERRIDE_TOOL_PREFIX = 'admin-override-';

export const adminClaimLink = (toolName: string): string => `${ADMIN_LINK_PREFIX}${toolName}`;
/** Tool name of the ADMIN row that carries an admin override value for one field (table and column hold no '-'). */
export const adminOverrideToolName = (table: string, column: string): string => `${ADMIN_OVERRIDE_TOOL_PREFIX}${table}-${column}`;

export interface AdminClaimField {
  value: unknown;
  /** Why this tool claims this value for this field, in plain words (D13: a reason is required). */
  reason: string;
}

export interface AdminClaimInput {
  ipoId: string;
  /** Script or workflow name; it is the claim's identity, so a re-run replaces its own answer (latest only). */
  toolName: string;
  fields: Record<string, AdminClaimField>;
  /** Run time; passed in so the row is testable and the clock read is explicit. */
  now: Date;
}

export interface AdminClaimRow {
  ipoId: string;
  sourceType: typeof ADMIN_SOURCE_TYPE;
  link: string;
  publishedDate: string;
  dateUnknown: false;
  fingerprint: null;
  coverCin: null;
  readAt: Date;
  readStatus: 'OK';
  fields: Record<string, { status: 'STATED'; value: unknown; reason: string; tool: string }>;
}

export type AdminClaimCheck = { ok: true; row: AdminClaimRow } | { ok: false; issues: WritePathIssue[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOOL_NAME = /^[a-z0-9][a-z0-9._-]{2,79}$/i;

function present(value: unknown): boolean {
  return value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '') && !(Array.isArray(value) && value.length === 0);
}

// Rejects, never corrects: no IPO, no tool name, no field, no value, or a missing reason saves nothing.
export function buildAdminClaimRow(input: AdminClaimInput): AdminClaimCheck {
  const issues: WritePathIssue[] = [];
  const add = (code: WritePathIssue['code'], message: string, field?: string) => issues.push({ code, message, ...(field ? { field } : {}) });
  if (!UUID.test(input.ipoId)) add('SOURCE_IPO_UNMATCHED', 'ADMIN claim needs the IPO id (D12)');
  if (!TOOL_NAME.test(input.toolName)) add('SOURCE_SHAPE_INVALID', `tool name "${input.toolName}" is not a script or workflow name`);
  const entries = Object.entries(input.fields);
  if (entries.length === 0) add('SOURCE_SHAPE_INVALID', 'ADMIN claim has no fields');
  const fields: AdminClaimRow['fields'] = {};
  for (const [name, f] of entries) {
    if (!present(f.value)) add('STATED_VALUE_MISSING', `${name}: an ADMIN claim states a value; blanking is not a claim`, name);
    else if ((f.reason ?? '').trim().length < MIN_REASON_LENGTH) add('STATED_QUOTE_MISSING', `${name}: ADMIN claim needs a reason of ${MIN_REASON_LENGTH}+ characters (D13)`, name);
    else fields[name] = { status: 'STATED', value: f.value, reason: f.reason.trim(), tool: input.toolName };
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    row: {
      ipoId: input.ipoId,
      sourceType: ADMIN_SOURCE_TYPE,
      link: adminClaimLink(input.toolName),
      // Indian market date (ist-timezone rule), not the UTC date.
      publishedDate: new Date(input.now.getTime() + 330 * 60_000).toISOString().slice(0, 10),
      dateUnknown: false,
      fingerprint: null,
      coverCin: null,
      readAt: input.now,
      readStatus: 'OK',
      fields,
    },
  };
}

// Minimal shape of a drizzle node-postgres/postgres-js database: raw execute only, so
// this stays free of the table object and works from any caller that holds a db handle.
export interface AdminClaimDb {
  execute(query: ReturnType<typeof sql>): Promise<unknown>;
}

export interface FileAdminClaimResult {
  filed: boolean;
  dryRun: boolean;
  row?: AdminClaimRow;
  issues?: WritePathIssue[];
  /** Set when the save itself failed (e.g. table not migrated yet). The caller's own repair carries on. */
  error?: string;
}

// Files (or, in a dry run, only builds) one ADMIN source row. One row per (IPO, tool): a re-run
// replaces the tool's earlier answer (latest answer only, D8). A failed save never throws: the claim is a
// building block until W6, so it must not stop the tool's own repair.
export async function fileAdminClaim(
  db: AdminClaimDb,
  input: AdminClaimInput,
  options: { dryRun: boolean }
): Promise<FileAdminClaimResult> {
  const check = buildAdminClaimRow(input);
  if (check.ok === false) return { filed: false, dryRun: options.dryRun, issues: check.issues };
  if (options.dryRun) return { filed: false, dryRun: true, row: check.row };
  const r = check.row;
  try {
    await db.execute(sql`
    INSERT INTO ipo_source_rows (ipo_id, source_type, link, published_date, date_unknown, read_at, read_status, fields)
    VALUES (${r.ipoId}, ${r.sourceType}, ${r.link}, ${r.publishedDate}, false, ${r.readAt.toISOString()}, ${r.readStatus}, ${JSON.stringify(r.fields)}::jsonb)
    ON CONFLICT ON CONSTRAINT unique_ipo_source_row DO UPDATE SET
      fields = EXCLUDED.fields,
      read_at = EXCLUDED.read_at,
      published_date = EXCLUDED.published_date,
      read_status = EXCLUDED.read_status,
      updated_at = now()
  `);
  } catch (err) {
    return { filed: false, dryRun: false, row: r, error: err instanceof Error ? err.message : String(err) };
  }
  return { filed: true, dryRun: false, row: r };
}

// Until W12 switches the doors, a tool's own direct write stays so repairs keep working; the claim is
// filed beside it. ADMIN_CLAIM_ONLY=1 turns the direct write off for a tool run (D24 frozen list shrinks).
export function directWriteAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.ADMIN_CLAIM_ONLY !== '1';
}

/** Why a claim did not land, or null when it was filed (or built in a dry run). One reading for every tool. */
export function claimProblem(result: FileAdminClaimResult): string | null {
  if (result.issues && result.issues.length > 0) return `refused: ${result.issues.map((i) => i.message).join('; ')}`;
  if (result.error) return `save failed: ${result.error}`;
  return null;
}

// A tool's failure counter must say identities, not a bare count (signal-ownership R1): every problem
// keeps the label the tool gave it (slug or company name).
export class AdminClaimTally {
  filed = 0;
  wouldFile = 0;
  readonly problems: Array<{ label: string; problem: string }> = [];

  record(label: string, result: FileAdminClaimResult): string | null {
    const problem = claimProblem(result);
    if (problem) this.problems.push({ label, problem });
    else if (result.filed) this.filed += 1;
    else this.wouldFile += 1;
    return problem;
  }

  get failed(): number {
    return this.problems.length;
  }

  summaryLine(): string {
    const head = `ADMIN claims: filed ${this.filed}, would file (dry run) ${this.wouldFile}, not filed ${this.failed}`;
    return this.failed === 0 ? head : `${head} [${this.problems.map((p) => `${p.label}: ${p.problem}`).join(' | ')}]`;
  }
}
