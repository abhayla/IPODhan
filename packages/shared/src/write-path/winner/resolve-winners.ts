import type { FieldCell } from '../field-cell';
import { validateFieldRules, type FieldRuleContext, type IpoFieldInput } from '../field-rules';
import type { RuleSet } from '../identity/venue';
import { fieldGroupOf, rankOf } from '../rank-rules/rank-rule-lookup';
import type { FieldGroup, RankRulesSnapshot, RuleSetKey } from '../rank-rules/rank-rule-types';
import { adminBeats } from '../rank-rules/rank-rule-lookup';
import type { SourceType } from '../source-row';

// W6a (designlog D13-D19, D30): the pure resolver. For ONE IPO it takes the latest source rows and
// returns, per field, which source row won and why. It reads nothing, writes nothing and never
// throws; the caller (W6b, shadow mode) compares the result with what the legacy path wrote.

export interface WinnerSourceRow {
  id: string;
  sourceType: SourceType;
  /** ISO date the document was filed or the page published (D19). null/absent = unknown. */
  publishedDate?: string | null;
  /** ISO timestamp the row was read. Used only to tell whether an exchange value is newer than an ADMIN one (D13). */
  readAt?: string | null;
  fields: Record<string, FieldCell>;
}

export interface ResolveInput {
  snapshot: RankRulesSnapshot;
  /** identity's `RuleSet` is accepted too: SME_STRICT is mapped to SME_ANY_VENUE explicitly. */
  ruleSet: RuleSetKey | RuleSet;
  /** D30: a book-built IPO's final prospectus wins the size group. */
  bookBuilt?: boolean;
  rows: readonly WinnerSourceRow[];
  /** W3 context: segment, regulatory limits, today's IST date. */
  rules: FieldRuleContext;
}

// ipo_field_winners.reason_code values (schema comment).
export type WinnerReason = 'RANK' | 'SIZE_EXCEPTION' | 'ADMIN' | 'SANITY_FALLBACK' | 'TIE_DATE';
export type ResolveFlag = 'ADMIN_REPLACED_BY_EXCHANGE';

export type FieldWinner =
  | {
      outcome: 'WON';
      field: string;
      tableName: string;
      value: unknown;
      sourceRowId: string;
      sourceType: SourceType;
      ruleSet: RuleSetKey;
      reasonCode: WinnerReason;
      reasonText: string;
      flags: ResolveFlag[];
    }
  // D15: nothing STATED anywhere. The caller keeps the shown value; this is never a blank.
  | { outcome: 'NO_CLAIM'; field: string; tableName: string }
  // D14, D19: values were stated but none is usable (all failed checks, or an unresolvable tie). Blank/Awaited, flagged.
  | { outcome: 'AWAITED'; field: string; tableName: string; cause: 'ALL_FAILED_CHECKS' | 'TIE_DATE_UNKNOWN' | 'TIE_SAME_DATE'; reasonText: string };

export type ResolveIssueCode = 'UNKNOWN_FIELD' | 'PRICE_BAND_HALF' | 'SOURCE_FAILED_CHECKS';
export interface ResolveIssue {
  code: ResolveIssueCode;
  field: string;
  sourceRowId: string;
  message: string;
}

export interface ResolveResult {
  ruleSet: RuleSetKey;
  winners: FieldWinner[];
  issues: ResolveIssue[];
}

// identity's SME_STRICT (board known, venue unknown) is rank-rules' SME_ANY_VENUE.
export function toRankRuleSetKey(ruleSet: RuleSetKey | RuleSet): RuleSetKey {
  return ruleSet === 'SME_STRICT' ? 'SME_ANY_VENUE' : ruleSet;
}

// Database column names and the field-rules draft names are the same field; results use the draft name.
const ALIASES: Record<string, string> = {
  price_range_min: 'price_min',
  price_range_max: 'price_max',
  initiation_of_refunds_date: 'refund_date',
  credit_of_shares_date: 'credit_date',
};
const canonical = (field: string) => ALIASES[field] ?? field;

// ipo_field_winners.table_name. listing_price lives in listing_performance; anchor_* in
// anchor_investors; the rest default to ipos (ipo_details members are assigned when W6b wires the
// real write targets).
export function tableOf(field: string): string {
  if (field === 'listing_price') return 'listing_performance';
  if (field.startsWith('anchor_')) return 'anchor_investors';
  return 'ipos';
}

const LINKED: readonly FieldGroup[] = ['date', 'price', 'size']; // D16
const GROUP_ORDER: readonly FieldGroup[] = ['date', 'price', 'size', 'other', 'anchor'];
const ISSUE_TYPES = ['BOOK_BUILDING', 'FIXED_PRICE', 'HYBRID'];
const STATUSES = ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED', 'WITHDRAWN', 'POSTPONED', 'DELISTED'];

interface Claim {
  row: WinnerSourceRow;
  values: Map<string, unknown>; // canonical field -> stated value
}

function toFieldInput(values: Map<string, unknown>): IpoFieldInput {
  const str = (f: string) => (typeof values.get(f) === 'string' ? (values.get(f) as string) : null);
  const num = (f: string) => {
    const v = values.get(f);
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const type = str('issue_type');
  const status = str('status');
  return {
    openDate: str('open_date'), closeDate: str('close_date'), allotmentDate: str('allotment_date'),
    refundDate: str('refund_date'), listingDate: str('listing_date'),
    priceMin: num('price_min'), priceMax: num('price_max'), faceValue: num('face_value'), lotSize: num('lot_size'),
    issueType: type && ISSUE_TYPES.includes(type) ? (type as IpoFieldInput['issueType']) : null,
    issueSizeInr: num('issue_size'), freshIssueInr: num('fresh_issue'), ofsIssueInr: num('ofs_issue'),
    listingPrice: num('listing_price'),
    status: status && STATUSES.includes(status) ? (status as IpoFieldInput['status']) : null,
  };
}

function normaliseValue(v: unknown): unknown {
  if (typeof v === 'string') {
    const t = v.trim();
    return t !== '' && Number.isFinite(Number(t)) ? Number(t) : t.toLowerCase();
  }
  if (typeof v === 'number') return v;
  if (Array.isArray(v)) return v.map(normaliseValue).map((x) => JSON.stringify(x)).sort();
  return v;
}
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(normaliseValue(a)) === JSON.stringify(normaliseValue(b));
}

export function resolveWinners(input: ResolveInput): ResolveResult {
  const key = toRankRuleSetKey(input.ruleSet);
  const issues: ResolveIssue[] = [];
  const winners: FieldWinner[] = [];
  const decided = new Map<string, unknown>(); // canonical field -> winning value, for cross-field checks
  const opts = { bookBuilt: input.bookBuilt };

  // 1. Claims: only STATED cells count (D15). Unknown fields are refused (UNKNOWN_FIELD), never ranked.
  const claims: Claim[] = [];
  const adminClaims: Claim[] = [];
  for (const row of input.rows) {
    const values = new Map<string, unknown>();
    for (const [name, cell] of Object.entries(row.fields)) {
      if (cell.status !== 'STATED' || cell.value === null || cell.value === undefined) continue;
      if (fieldGroupOf(name) === null) {
        issues.push({ code: 'UNKNOWN_FIELD', field: name, sourceRowId: row.id, message: `${name} is not a rankable field` });
        continue;
      }
      values.set(canonical(name), cell.value);
    }
    // D17: a one-end band is never a claim; it can neither win nor overwrite a full band.
    if (values.has('price_min') !== values.has('price_max')) {
      const lone = values.has('price_min') ? 'price_min' : 'price_max';
      issues.push({ code: 'PRICE_BAND_HALF', field: lone, sourceRowId: row.id, message: 'only one end of the price band is stated' });
      values.delete(lone);
    }
    (row.sourceType === 'ADMIN' ? adminClaims : claims).push({ row, values });
  }

  const dateOf = (c: Claim) => c.row.publishedDate ?? null;
  const tierOf = (c: Claim, field: string) => rankOf(input.snapshot, key, field, c.row.sourceType, opts);

  // Rejects from the W3 rules against `candidate` values on top of what is already decided.
  const rejected = (candidate: Map<string, unknown>): Set<string> => {
    const merged = new Map([...decided, ...candidate]);
    const bad = new Set<string>();
    for (const issue of validateFieldRules(toFieldInput(merged), input.rules)) {
      if (issue.severity === 'REJECT' && candidate.has(canonical(issue.field))) bad.add(canonical(issue.field));
    }
    return bad;
  };

  const fieldsOfGroup = (group: FieldGroup): string[] => {
    const names = new Set<string>();
    for (const c of claims) for (const f of c.values.keys()) if (fieldGroupOf(f) === group) names.add(f);
    return [...names];
  };

  // Candidates of one group for a set of fields, best first: tier, then later published date (D19), unknown dates last.
  const ordered = (fields: string[]): Claim[] =>
    claims
      .filter((c) => fields.some((f) => c.values.has(f)) && tierOf(c, fields[0]) !== null)
      .sort((a, b) => {
        const t = (tierOf(a, fields[0]) as number) - (tierOf(b, fields[0]) as number);
        if (t !== 0) return t;
        const da = dateOf(a), db = dateOf(b);
        if (da && db) return da < db ? 1 : da > db ? -1 : 0;
        return da ? -1 : db ? 1 : 0;
      });

  const won = (field: string, c: Claim, reasonCode: WinnerReason, reasonText: string): FieldWinner => ({
    outcome: 'WON', field, tableName: tableOf(field), value: c.values.get(field), sourceRowId: c.row.id,
    sourceType: c.row.sourceType, ruleSet: key, reasonCode, reasonText, flags: [],
  });

  // Decide one linked group (D16) or one field (D14/D19). `fields` are decided together from one source.
  const decide = (fields: string[], linked: boolean) => {
    const list = ordered(fields);
    if (list.length === 0) {
      for (const f of fields) winners.push({ outcome: 'NO_CLAIM', field: f, tableName: tableOf(f) });
      return;
    }
    // Which candidates pass the checks on the values they state for these fields (D14).
    const verdicts = list.map((c) => {
      const own = new Map([...c.values].filter(([f]) => fields.includes(f)));
      const bad = rejected(own);
      if (bad.size > 0) {
        for (const f of bad) issues.push({ code: 'SOURCE_FAILED_CHECKS', field: f, sourceRowId: c.row.id, message: `${f} failed the field rules` });
      }
      return { c, pass: bad.size === 0 };
    });
    const passing = verdicts.filter((v) => v.pass).map((v) => v.c);
    if (passing.length === 0) {
      for (const f of fields.filter((x) => list.some((c) => c.values.has(x)))) {
        winners.push({ outcome: 'AWAITED', field: f, tableName: tableOf(f), cause: 'ALL_FAILED_CHECKS', reasonText: 'every stated value failed the field rules (D14)' });
      }
      for (const f of fields.filter((x) => !list.some((c) => c.values.has(x)))) winners.push({ outcome: 'NO_CLAIM', field: f, tableName: tableOf(f) });
      return;
    }
    const first = passing[0];
    const anchorFields = fields.filter((f) => first.values.has(f));
    // D19: same-tier passing sources that disagree with the leader on the leader's fields.
    const firstTier = tierOf(first, fields[0]);
    const rivals = passing.slice(1).filter(
      (c) => tierOf(c, fields[0]) === firstTier && anchorFields.some((f) => c.values.has(f) && !sameValue(c.values.get(f), first.values.get(f))),
    );
    let tie: 'NONE' | 'WON_ON_DATE' | 'DATE_UNKNOWN' | 'SAME_DATE' = 'NONE';
    if (rivals.length > 0) {
      const d = dateOf(first);
      if (!d || rivals.some((r) => !dateOf(r))) tie = 'DATE_UNKNOWN';
      else if (rivals.some((r) => dateOf(r) === d)) tie = 'SAME_DATE';
      else tie = 'WON_ON_DATE';
    }
    if (tie === 'DATE_UNKNOWN' || tie === 'SAME_DATE') {
      for (const f of anchorFields) {
        winners.push({
          outcome: 'AWAITED', field: f, tableName: tableOf(f),
          cause: tie === 'DATE_UNKNOWN' ? 'TIE_DATE_UNKNOWN' : 'TIE_SAME_DATE',
          reasonText: `equal-rank sources disagree and ${tie === 'DATE_UNKNOWN' ? 'a filing date is unknown' : 'filing dates are equal'} (D19)`,
        });
      }
    } else {
      const sizeException = fields.some((f) => fieldGroupOf(f) === 'size') && input.bookBuilt && first.row.sourceType === 'PROSPECTUS';
      const skipped = list.length > passing.length && verdicts.findIndex((v) => v.pass) > 0;
      for (const f of anchorFields) {
        const code: WinnerReason = tie === 'WON_ON_DATE' ? 'TIE_DATE' : sizeException ? 'SIZE_EXCEPTION' : skipped ? 'SANITY_FALLBACK' : 'RANK';
        const text = {
          TIE_DATE: 'equal rank; the later filing date wins (D19)',
          SIZE_EXCEPTION: 'book-built final prospectus wins the size group (D30)',
          SANITY_FALLBACK: 'a higher-ranked source failed the field rules; next passing source used (D14)',
          RANK: 'top-ranked source in the rule set',
          ADMIN: '',
        }[code];
        winners.push(won(f, first, code, text));
        decided.set(f, first.values.get(f));
      }
    }
    // Members the leader did not state: next passing source, only if the combined checks still pass (D16).
    for (const f of fields.filter((x) => !anchorFields.includes(x))) {
      const donors = passing.slice(1).filter((c) => c.values.has(f));
      if (donors.length === 0) {
        const failedOnly = list.some((c) => c.values.has(f));
        winners.push(failedOnly
          ? { outcome: 'AWAITED', field: f, tableName: tableOf(f), cause: 'ALL_FAILED_CHECKS', reasonText: 'every stated value failed the field rules (D14)' }
          : { outcome: 'NO_CLAIM', field: f, tableName: tableOf(f) });
        continue;
      }
      let picked: Claim | null = null;
      for (const d of donors) {
        if (!linked && tierOf(d, f) === null) continue;
        if (rejected(new Map([...first.values].filter(([x]) => fields.includes(x)).concat([[f, d.values.get(f)]]))).size === 0) { picked = d; break; }
      }
      if (picked && tie !== 'DATE_UNKNOWN' && tie !== 'SAME_DATE') {
        winners.push(won(f, picked, 'RANK', 'stated by the next source because the group leader did not state it (D16)'));
        decided.set(f, picked.values.get(f));
      } else {
        winners.push({ outcome: 'AWAITED', field: f, tableName: tableOf(f), cause: 'ALL_FAILED_CHECKS', reasonText: 'no source value passes the group checks (D16)' });
      }
    }
  };

  for (const group of GROUP_ORDER) {
    const fields = fieldsOfGroup(group);
    if (fields.length === 0) continue;
    if (LINKED.includes(group)) decide(fields, true);
    else for (const f of fields) decide([f], false); // lists (D18) and other fields: one source, whole value
  }

  // D13: an ADMIN claim wins over every source, unless a newer exchange value replaces it (dates, listing price, status).
  // Several ADMIN rows: the newest read time decides per field; a row with no read time is oldest.
  const at = (iso: string | null | undefined) => (iso && /(Z|[+-]\d{2}:?\d{2})$/.test(iso) ? Date.parse(iso) : NaN); // a time with no zone is unknown, never host-local
  const adminOrder = [...adminClaims].sort((a, b) => (at(b.row.readAt) || -Infinity) - (at(a.row.readAt) || -Infinity) || (a.row.id < b.row.id ? 1 : -1));
  const adminDone = new Set<string>();
  for (const admin of adminOrder) {
    for (const [field, value] of admin.values) {
      if (adminDone.has(field)) continue;
      adminDone.add(field);
      const challenger = claims
        .filter((c) => c.values.has(field) && (c.row.sourceType === 'NSE' || c.row.sourceType === 'BSE') && tierOf(c, field) !== null)
        .sort((a, b) => (tierOf(a, field) as number) - (tierOf(b, field) as number))
        .find((c) => !rejected(new Map([[field, c.values.get(field)]])).has(field));
      const newer = !!challenger && at(challenger.row.readAt) > at(admin.row.readAt); // NaN compares false: unknown time never counts as newer
      const index = winners.findIndex((w) => w.field === field);
      if (challenger && !adminBeats(input.snapshot, key, field, challenger.row.sourceType as SourceType, newer)) {
        if (index >= 0) {
          const w = won(field, challenger, 'RANK', 'a newer exchange value replaces the admin value (D13)');
          (w as Extract<FieldWinner, { outcome: 'WON' }>).flags.push('ADMIN_REPLACED_BY_EXCHANGE');
          winners[index] = w;
        }
        continue;
      }
      const adminWin: FieldWinner = {
        outcome: 'WON', field, tableName: tableOf(field), value, sourceRowId: admin.row.id, sourceType: 'ADMIN', ruleSet: key,
        reasonCode: 'ADMIN', reasonText: 'admin claim wins over every source (D13)', flags: [],
      };
      if (index >= 0) winners[index] = adminWin;
      else winners.push(adminWin);
      decided.set(field, value);
    }
  }

  return { ruleSet: key, winners, issues };
}
