/**
 * OD-358 PR 2: turns one IPO's page audit (which fields are blank) and its stored evidence into
 * ipo_blank_causes rows. Pure: the caller reads the audit report and the database.
 */
import { BLANK_CAUSE_FIELDS, pickBlankCause, type BlankCauseEvidence, type PickedCause } from './blank-cause';
import { isStatedAbsenceReason } from '../config/stated-absence-reasons.js';

/** One field of scripts/audit-page-completeness.mjs's per-IPO result. */
export interface AuditedField {
  class: string;
  reason?: string | null;
  cg?: boolean;
  ipowatch?: boolean;
}

export interface CollectInput {
  fields: Readonly<Record<string, AuditedField>>;
  documents: BlankCauseEvidence['documents'];
  /** Unresolved field_extraction_failures of this IPO; `cause` is `<docType> <reader field>: <reason>`. */
  failures: ReadonlyArray<{ ruleId: string; cause: string }>;
  answersKeptSince: string;
}

export interface BlankCauseRow extends PickedCause {
  fieldKey: string;
  anotherSiteShows: boolean;
}

/** Audit reasons that rest on a date not reached yet; its other reasons rest on the board or the offer's make-up. */
const NOT_YET = new Set(['not listed yet', 'bidding not open yet', 'anchor day not reached', 'NOT_ANNOUNCED_YET']);

const isBlank = (f: AuditedField) => f.class !== 'value' && f.class !== 'not_measurable';

/** Proven by the page's own stored reason only; anything else stays unknown to the picker. */
function saleType(fields: CollectInput['fields']): BlankCauseEvidence['saleType'] {
  if (fields.offerForSale?.reason === 'fresh issue only' || fields.offerForSale?.reason === 'NOT_APPLICABLE') return 'FRESH_ONLY';
  if (fields.freshIssue?.reason === 'offer for sale only' || fields.freshIssue?.reason === 'NOT_APPLICABLE') return 'OFS_ONLY';
  return undefined;
}

function refusalFor(names: readonly string[], failures: CollectInput['failures']): { rule: string } | undefined {
  for (const f of failures) {
    const m = /^\S+ ([A-Za-z0-9_]+): (.*)$/.exec(f.cause);
    if (m && names.includes(m[1]!) && !isStatedAbsenceReason(m[2])) return { rule: f.ruleId };
  }
  return undefined;
}

export function collectBlankCauses(input: CollectInput): BlankCauseRow[] {
  const blank = new Set(Object.entries(input.fields).filter(([, f]) => isBlank(f)).map(([k]) => k));
  const sale = saleType(input.fields);
  const rows: BlankCauseRow[] = [];
  for (const field of BLANK_CAUSE_FIELDS.values()) {
    const page = field.page61;
    if (!page || !blank.has(page)) continue;
    const audited = input.fields[page]!;
    const anotherSiteShows = Boolean(audited.cg || audited.ipowatch);
    const reason = audited.reason ?? '';
    const blankInputs = (field.inputs ?? []).filter((k) => {
      const inputPage = BLANK_CAUSE_FIELDS.get(k)?.page61;
      return inputPage !== undefined && blank.has(inputPage);
    });
    const picked = pickBlankCause(field, {
      notApplicable: audited.class === 'not_applicable' ? !NOT_YET.has(reason) : reason === 'NOT_APPLICABLE',
      notAnnounced: NOT_YET.has(reason),
      saleType: sale,
      filingDisagrees: reason === 'FILING_DISAGREES' ? { documentId: 'page' } : undefined,
      documents: input.documents,
      refusal: refusalFor(field.reader ?? [], input.failures),
      blankInputs,
      answersKeptSince: input.answersKeptSince,
      anotherSiteShows,
    });
    rows.push({ fieldKey: field.key, anotherSiteShows, ...picked });
  }
  return rows;
}
