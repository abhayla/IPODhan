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
  /** How the audit's read of each comparison site ended: 'read', 'no page' or 'unread'. */
  sites: { chittorgarh?: string; ipowatch?: string };
}

export interface BlankCauseRow extends PickedCause {
  fieldKey: string;
  anotherSiteShows: boolean;
}

/** Audit reasons that rest on a date not reached yet; its other `not_applicable` reasons rest on the board or the offer's make-up. */
const NOT_YET = new Set(['not listed yet', 'bidding not open yet', 'anchor day not reached', 'NOT_ANNOUNCED_YET']);
const REGISTERED_PAGE_FIELDS: ReadonlySet<string | undefined> = new Set([...BLANK_CAUSE_FIELDS.values()].map((f) => f.page61));
const DIFFERS = 'objects_figures_differ_between_pages';

const isBlank = (f: AuditedField) => f.class !== 'value' && f.class !== 'not_measurable';

/**
 * The reason that may be trusted: the audit's own date, board or offer rule, or the page's code, and only while
 * no other site shows a value. Where one does, the rule rests on our own data and may be hiding a real gap.
 */
const provenReason = (f: AuditedField | undefined): string =>
  f && !f.cg && !f.ipowatch && (f.class === 'not_applicable' || f.class === 'valid_reason') ? (f.reason ?? '') : '';

const isNotApplicable = (f: AuditedField | undefined) => {
  const reason = provenReason(f);
  return f?.class === 'not_applicable' ? reason !== '' && !NOT_YET.has(reason) : reason === 'NOT_APPLICABLE';
};

function saleType(fields: CollectInput['fields']): BlankCauseEvidence['saleType'] {
  if (isNotApplicable(fields.offerForSale)) return 'FRESH_ONLY';
  if (isNotApplicable(fields.freshIssue)) return 'OFS_ONLY';
  return undefined;
}

/** Columns the persister stores a reader field in that `targetsOf` does not name. */
const ALSO_STORED: Readonly<Record<string, readonly string[]>> = {
  about_company: ['ipos.companyDescription', 'ipo_details.companyDescription'],
};

/** Every column a refusal of this reader field may be filed on. */
function columnsOf(name: string): string[] {
  const all = targetsOf(name).map((t) => `${t.tableName}.${t.fieldName}`);
  // The issue size is refused for reasons of its sibling parts too, so it says nothing about one of them.
  const own = all.length > 1 ? all.filter((c) => c !== 'ipos.issueSize') : all;
  return [...own, ...(ALSO_STORED[name] ?? [])];
}

/** A value a document check refused (never a miss or an absence), from a document that could carry the field. */
function refusalFor(names: readonly string[], docs: readonly string[], failures: CollectInput['failures']): { rule: string } | undefined {
  const columns = new Set(names.flatMap(columnsOf));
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
  // Chittorgarh must have been read. ipowatch's address is guessed from our slug, so a missing page there is normal.
  const { chittorgarh, ipowatch } = input.sites;
  const otherSitesUnread = chittorgarh !== 'read' || (ipowatch !== 'read' && ipowatch !== 'no page');
  const partsShownElsewhere = new Set(
    [...BLANK_CAUSE_FIELDS.values()].flatMap((f) => {
      const shown = f.page61 ? input.fields[f.page61] : undefined;
      return f.needs && (shown?.cg || shown?.ipowatch) ? [f.needs] : [];
    }),
  );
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
      otherSitesUnread,
      partsShownElsewhere,
    });
    rows.push({ fieldKey: field.key, anotherSiteShows, ...picked });
  }
  // A blank the registry does not list yet is still a blank: listed as not known, never dropped.
  for (const key of blank) {
    if (REGISTERED_PAGE_FIELDS.has(key)) continue;
    const audited = input.fields[key]!;
    rows.push({ fieldKey: key, anotherSiteShows: Boolean(audited.cg || audited.ipowatch), cause: 'UNKNOWN', proof: {} });
  }
  return rows;
}
