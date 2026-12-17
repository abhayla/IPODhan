// D31: checks and preview for an admin override of one field on one IPO or a group of IPOs.
// Pure: no database. The admin service loads the rows; this module decides what is allowed and what
// the preview says, so the same rules apply to the screen, the API and later the resolver (W6).

export const OVERRIDE_REASON_MIN_CHARS = 10;
export const OVERRIDE_GROUP_MAX = 200;
export const OVERRIDE_TABLES = ['ipos', 'ipo_details'] as const;

export type OverrideIssueCode =
  | 'OVERRIDE_REASON_SHORT'
  | 'OVERRIDE_FIELD_INVALID'
  | 'OVERRIDE_TABLE_UNSUPPORTED'
  | 'OVERRIDE_VALUE_MISSING'
  | 'OVERRIDE_DATE_INVALID'
  | 'OVERRIDE_NO_IPO'
  | 'OVERRIDE_GROUP_TOO_LARGE';

export interface OverrideRequest {
  fieldKey: string; // "table.column"
  value: unknown;
  reason: string;
  ipoIds: string[];
}

export interface OverrideIssue {
  code: OverrideIssueCode;
  message: string;
}

export function splitFieldKey(fieldKey: string): { table: string; column: string } | null {
  const m = /^([a-z_]+)\.([a-z][a-z0-9_]*)$/.exec(fieldKey);
  return m ? { table: m[1], column: m[2] } : null;
}

function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function checkOverrideRequest(req: OverrideRequest): OverrideIssue[] {
  const issues: OverrideIssue[] = [];
  const key = splitFieldKey(req.fieldKey);
  if (!key) issues.push({ code: 'OVERRIDE_FIELD_INVALID', message: `"${req.fieldKey}" is not table.column` });
  else if (!(OVERRIDE_TABLES as readonly string[]).includes(key.table)) {
    issues.push({ code: 'OVERRIDE_TABLE_UNSUPPORTED', message: `${key.table} fields cannot be overridden here` });
  }
  if (typeof req.reason !== 'string' || req.reason.trim().length < OVERRIDE_REASON_MIN_CHARS) {
    issues.push({
      code: 'OVERRIDE_REASON_SHORT',
      message: `a reason of at least ${OVERRIDE_REASON_MIN_CHARS} characters is required`,
    });
  }
  const v = req.value;
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
    issues.push({ code: 'OVERRIDE_VALUE_MISSING', message: 'a value is required (to blank a field use the field editor)' });
  }
  if (key && key.column.endsWith('_date') && typeof v === 'string' && v.trim() !== '' && !isIsoDate(v)) {
    issues.push({ code: 'OVERRIDE_DATE_INVALID', message: `${key.column} must be a real date as YYYY-MM-DD` });
  }
  if (req.ipoIds.length === 0) issues.push({ code: 'OVERRIDE_NO_IPO', message: 'pick at least one IPO' });
  if (req.ipoIds.length > OVERRIDE_GROUP_MAX) {
    issues.push({ code: 'OVERRIDE_GROUP_TOO_LARGE', message: `at most ${OVERRIDE_GROUP_MAX} IPOs per action` });
  }
  return issues;
}

export interface PreviewInput {
  ipoId: string;
  companyName: string;
  shownValue: unknown;
  winnerSource: string | null;
  existingOverride: unknown | undefined;
}

export type PreviewChange = 'NEW_OVERRIDE' | 'REPLACES_OVERRIDE' | 'NO_CHANGE';

export interface PreviewRow extends PreviewInput {
  change: PreviewChange;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function previewOverride(rows: PreviewInput[], newValue: unknown): PreviewRow[] {
  return rows.map((r) => {
    const hasOverride = r.existingOverride !== undefined;
    let change: PreviewChange;
    if (hasOverride) change = same(r.existingOverride, newValue) ? 'NO_CHANGE' : 'REPLACES_OVERRIDE';
    else change = same(r.shownValue, newValue) ? 'NO_CHANGE' : 'NEW_OVERRIDE';
    return { ...r, change };
  });
}

export interface RuleChangeInput {
  ruleSet: string;
  reason: string;
  changedBy: string;
  oldOrder: unknown;
  newOrder: unknown;
}

export function checkRuleChange(c: RuleChangeInput): OverrideIssue[] {
  const issues: OverrideIssue[] = [];
  if (c.reason.trim().length < OVERRIDE_REASON_MIN_CHARS) {
    issues.push({ code: 'OVERRIDE_REASON_SHORT', message: `a reason of at least ${OVERRIDE_REASON_MIN_CHARS} characters is required` });
  }
  if (same(c.oldOrder, c.newOrder)) issues.push({ code: 'OVERRIDE_VALUE_MISSING', message: 'the new order equals the old order' });
  return issues;
}
