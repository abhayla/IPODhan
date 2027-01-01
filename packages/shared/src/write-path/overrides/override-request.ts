// D31 (+ coordinator clarification 18 Dec 2026 02:12 IST): checks and preview for an admin decision on
// one field of one IPO or a group. Pure: no database. An admin VALUE is an ADMIN source row (D13,
// admin-claim.ts); the override row only records which source wins. Value rules come from the same
// field rules the write path uses (D4), never a second copy.
import { MIN_REASON_LENGTH } from '../admin-claim';
import { validateFieldRules, type IpoFieldInput } from '../field-rules';
import { exchangesNotASource } from '../rank-rules/rank-rule-lookup';
import { orderRuleSet, type OrderContext } from '../rank-rules/source-order';
import { SOURCE_TYPES } from '../source-row';

export const OVERRIDE_REASON_MIN_CHARS = MIN_REASON_LENGTH;
export const OVERRIDE_GROUP_MAX = 200;
export const OVERRIDE_TABLES = ['ipos', 'ipo_details'] as const;
export const OVERRIDE_DECISIONS = ['ADMIN_WINS', 'SOURCE_ORDER'] as const;
export type OverrideDecision = (typeof OVERRIDE_DECISIONS)[number];
// ADMIN is the decision itself and LEGACY is a kept old value (D23): neither can be ordered by hand.
export const ORDERABLE_SOURCES = SOURCE_TYPES.filter((t) => t !== 'ADMIN' && t !== 'LEGACY');

export type OverrideIssueCode =
  | 'OVERRIDE_REASON_SHORT'
  | 'OVERRIDE_FIELD_INVALID'
  | 'OVERRIDE_TABLE_UNSUPPORTED'
  | 'OVERRIDE_DECISION_INVALID'
  | 'OVERRIDE_VALUE_MISSING'
  | 'OVERRIDE_VALUE_REJECTED'
  | 'OVERRIDE_ORDER_INVALID'
  | 'OVERRIDE_NO_IPO'
  | 'OVERRIDE_GROUP_TOO_LARGE';

export interface OverrideRequest {
  fieldKey: string; // "table.column"
  decision: OverrideDecision;
  value?: unknown; // ADMIN_WINS only
  sourceOrder?: string[]; // SOURCE_ORDER only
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

const DATE_INPUT: Record<string, keyof IpoFieldInput> = {
  open_date: 'openDate',
  close_date: 'closeDate',
  allotment_date: 'allotmentDate',
  initiation_of_refunds_date: 'refundDate',
  listing_date: 'listingDate',
};
const NUMBER_INPUT: Record<string, keyof IpoFieldInput> = {
  price_range_min: 'priceMin',
  price_range_max: 'priceMax',
  lot_size: 'lotSize',
  face_value: 'faceValue',
};

// D4 for the typed value: run the write path's own single-field rules. Fields the rules do not know
// yet pass through (their rules arrive with W3); a date or number that cannot be read is refused.
export function checkAdminValue(column: string, value: unknown, today: string): OverrideIssue | null {
  const dateKey = DATE_INPUT[column];
  const numKey = NUMBER_INPUT[column];
  if (!dateKey && !numKey) return null;
  const input: IpoFieldInput = {};
  if (dateKey) {
    if (typeof value !== 'string') return { code: 'OVERRIDE_VALUE_REJECTED', message: `${column} must be a date` };
    (input as Record<string, unknown>)[dateKey] = value;
  } else {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    if (!Number.isFinite(n)) return { code: 'OVERRIDE_VALUE_REJECTED', message: `${column} must be a number` };
    (input as Record<string, unknown>)[numKey] = n;
  }
  const bad = validateFieldRules(input, { segment: null, limits: [], today }).find((i) => i.severity === 'REJECT');
  return bad ? { code: 'OVERRIDE_VALUE_REJECTED', message: bad.message } : null;
}

export function checkOverrideRequest(req: OverrideRequest, today: string): OverrideIssue[] {
  const issues: OverrideIssue[] = [];
  const add = (code: OverrideIssueCode, message: string) => issues.push({ code, message });
  const key = splitFieldKey(req.fieldKey);
  if (!key) add('OVERRIDE_FIELD_INVALID', `"${req.fieldKey}" is not table.column`);
  else if (!(OVERRIDE_TABLES as readonly string[]).includes(key.table)) {
    add('OVERRIDE_TABLE_UNSUPPORTED', `${key.table} fields cannot be overridden here`);
  }
  if (typeof req.reason !== 'string' || req.reason.trim().length < OVERRIDE_REASON_MIN_CHARS) {
    add('OVERRIDE_REASON_SHORT', `a reason of at least ${OVERRIDE_REASON_MIN_CHARS} characters is required`);
  }
  if (req.decision === 'ADMIN_WINS') {
    const v = req.value;
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
      add('OVERRIDE_VALUE_MISSING', 'a value is required (to blank a field use the field editor)');
    } else if (key) {
      const bad = checkAdminValue(key.column, v, today);
      if (bad) issues.push(bad);
    }
  } else if (req.decision === 'SOURCE_ORDER') {
    const o = req.sourceOrder ?? [];
    const known = o.every((s) => (ORDERABLE_SOURCES as readonly string[]).includes(s));
    if (o.length === 0 || !known || new Set(o).size !== o.length) {
      add('OVERRIDE_ORDER_INVALID', `give each source once, from: ${ORDERABLE_SOURCES.join(', ')}`);
    }
  } else add('OVERRIDE_DECISION_INVALID', 'decision must be ADMIN_WINS or SOURCE_ORDER');
  if (req.ipoIds.length === 0) add('OVERRIDE_NO_IPO', 'pick at least one IPO');
  if (req.ipoIds.length > OVERRIDE_GROUP_MAX) add('OVERRIDE_GROUP_TOO_LARGE', `at most ${OVERRIDE_GROUP_MAX} IPOs per action`);
  return issues;
}

/** D22: a one-IPO or group order passes the same board check as the whole table, for every picked IPO. */
export function checkOrderBoards(
  sourceOrder: readonly string[],
  ipos: ReadonlyArray<Omit<OrderContext, 'bookBuilt'> & { companyName: string }>
): OverrideIssue[] {
  return ipos.flatMap((ipo) => {
    // bookBuilt only changes the size tiers, never which rule set applies.
    const set = orderRuleSet({ ...ipo, bookBuilt: false });
    if (!set) return [];
    return exchangesNotASource(set.key)
      .filter((e) => sourceOrder.includes(e))
      .map((e) => ({
        code: 'OVERRIDE_ORDER_INVALID' as const,
        message: `${ipo.companyName} (${set.key.replace(/_/g, ' ')}): ${e} is not a source (D22)`,
      }));
  });
}

export interface ExistingOverride {
  decision: OverrideDecision;
  value?: unknown;
  sourceOrder?: string[];
}

export interface PreviewInput {
  ipoId: string;
  companyName: string;
  shownValue: unknown;
  winnerSource: string | null;
  existing: ExistingOverride | undefined;
}

export type PreviewChange = 'NEW_OVERRIDE' | 'REPLACES_OVERRIDE' | 'NO_CHANGE';

export interface PreviewRow extends PreviewInput {
  change: PreviewChange;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function sameDecision(e: ExistingOverride, req: Pick<OverrideRequest, 'decision' | 'value' | 'sourceOrder'>): boolean {
  if (e.decision !== req.decision) return false;
  return req.decision === 'ADMIN_WINS' ? same(e.value, req.value) : same(e.sourceOrder, req.sourceOrder);
}

export function previewOverride(rows: PreviewInput[], req: Pick<OverrideRequest, 'decision' | 'value' | 'sourceOrder'>): PreviewRow[] {
  return rows.map((r) => {
    let change: PreviewChange;
    if (r.existing) change = sameDecision(r.existing, req) ? 'NO_CHANGE' : 'REPLACES_OVERRIDE';
    else change = req.decision === 'ADMIN_WINS' && same(r.shownValue, req.value) ? 'NO_CHANGE' : 'NEW_OVERRIDE';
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
  if (same(c.oldOrder, c.newOrder)) issues.push({ code: 'OVERRIDE_ORDER_INVALID', message: 'the new order equals the old order' });
  return issues;
}
