/**
 * OD-358 PR 2: turns one IPO's page audit (which fields are blank) and its stored evidence into
 * ipo_blank_causes rows. Pure: the caller reads the audit report and the database.
 */
import { BLANK_CAUSE_FIELDS, pickBlankCause, type BlankCauseEvidence, type PickedCause } from './blank-cause';
import { targetsOf } from './document-refusals.js';
import { REFUSAL_RULE } from './final-document-refusals.js';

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
  /** Unresolved field_extraction_failures of this IPO. */
  failures: ReadonlyArray<{ tableName: string; fieldName: string; ruleId: string; cause: string }>;
  answersKeptSince: string;
}

export interface BlankCauseRow extends PickedCause {
  fieldKey: string;
  anotherSiteShows: boolean;
}

/** Audit reasons that rest on a date not reached yet; its other `not_applicable` reasons rest on the board or the offer's make-up. */
const NOT_YET = new Set(['not listed yet', 'bidding not open yet', 'anchor day not reached', 'NOT_ANNOUNCED_YET']);
const DIFFERS = 'objects_figures_differ_between_pages';

const isBlank = (f: AuditedField) => f.class !== 'value' && f.class !== 'not_measurable';

/**
 * The reason that may be trusted: the audit's own date or board rule, or the page's code where no other site
 * shows a value. A cell the audit failed because another site has the value is not explained by the page's code.
 */
const provenReason = (f: AuditedField | undefined): string =>
  f && (f.class === 'not_applicable' || f.class === 'valid_reason') ? (f.reason ?? '') : '';

const isNotApplicable = (f: AuditedField | undefined) =>
  f?.class === 'not_applicable' ? !NOT_YET.has(f.reason ?? '') : provenReason(f) === 'NOT_APPLICABLE';

function saleType(fields: CollectInput['fields']): BlankCauseEvidence['saleType'] {
  if (isNotApplicable(fields.offerForSale)) return 'FRESH_ONLY';
  if (isNotApplicable(fields.freshIssue)) return 'OFS_ONLY';
  return undefined;
}

/** A value a document check refused (never a miss or an absence), from a document that could carry the field. */
function refusalFor(names: readonly string[], docs: readonly string[], failures: CollectInput['failures']): { rule: string } | undefined {
  // The field's own column only: a combined column (issue size) is refused for reasons of its sibling parts.
  const columns = new Set(names.map((n) => targetsOf(n)[0]!).map((t) => `${t.tableName}.${t.fieldName}`));
  const hit = failures.find(
    (f) => REFUSAL_RULE.test(f.ruleId) && columns.has(`${f.tableName}.${f.fieldName}`) && docs.includes(f.cause.split(':')[0]!),
  );
  return hit && { rule: hit.ruleId };
}

export interface StoredDocument {
  id: string;
  type: string;
  extractionStatus: string | null;
  extractedAt: Date | null;
  answers: BlankCauseEvidence['documents'][number]['answers'] | null;
  readAt: Date | null;
  readByCurrentReader: boolean;
}

/**
 * A completed read since answers are kept, with none stored, is a failed save: we do not know what it found,
 * so it is neither unread nor answered (the picker then says UNKNOWN).
 */
export function documentEvidence(d: StoredDocument, answersKeptSince: string): BlankCauseEvidence['documents'][number] {
  const unsaved =
    !d.answers && d.extractionStatus === 'COMPLETED' && d.extractedAt !== null && d.extractedAt.getTime() >= Date.parse(answersKeptSince);
  return {
    id: d.id,
    type: d.type,
    readByCurrentReader: unsaved || d.readByCurrentReader,
    readAt: (unsaved ? d.extractedAt : d.readAt)?.toISOString(),
    answers: d.answers ?? undefined,
  };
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
    const blankInputs = (field.inputs ?? []).filter((k) => {
      const inputPage = BLANK_CAUSE_FIELDS.get(k)?.page61;
      return inputPage !== undefined && blank.has(inputPage) && !isNotApplicable(input.fields[inputPage]);
    });
    const names = field.reader ?? [];
    const refusal = refusalFor(names, field.docs ?? [], input.failures);
    // A refusal beside a read value: we cannot tell which one the blank comes from.
    const conflict = refusal && input.documents.some((d) => names.some((n) => d.answers?.[n]?.s === 'VALUE'));
    const differs = field.key.startsWith('obj') && input.failures.some((f) => f.cause.includes(DIFFERS));
    const picked = conflict ? { cause: 'UNKNOWN' as const, proof: {} } : pickBlankCause(field, {
      notApplicable: isNotApplicable(audited),
      notAnnounced: NOT_YET.has(provenReason(audited)),
      saleType: sale,
      filingDisagrees: differs || audited.reason === 'FILING_DISAGREES' ? { documentId: 'page' } : undefined,
      documents: input.documents,
      refusal,
      blankInputs,
      answersKeptSince: input.answersKeptSince,
      anotherSiteShows,
    });
    rows.push({ fieldKey: field.key, anotherSiteShows, ...picked });
  }
  return rows;
}
