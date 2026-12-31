/**
 * OD-358: the internal cause of one blank page field, picked from stored evidence. These codes are for the
 * daily check, never for a reader; the page wording stays in web/lib/ipo-detail/blank-reason.ts.
 */
import { readFileSync } from 'node:fs';
import { isStatedAbsenceReason, NOTHING_TO_STATE_REASONS } from '../config/stated-absence-reasons.js';

export type BlankCause =
  | 'NOT_SHOWN_BY_US'
  | 'NOT_APPLICABLE'
  | 'NOT_ANNOUNCED_YET'
  | 'NOT_PRINTED'
  | 'FILING_DISAGREES'
  | 'NO_DOCUMENT'
  | 'NOT_READ_YET'
  | 'READER_MISSED'
  | 'REFUSED'
  | 'READ_NOT_PUBLISHED'
  | 'SOURCE_NO_ANSWER'
  | 'INPUT_MISSING'
  | 'UNKNOWN';

export interface BlankCauseField {
  key: string;
  /** The matching page field in scripts/lib/page-completeness.mjs, when there is one. */
  page61?: string;
  /** The page has no place for this field yet. */
  notShown?: boolean;
  /** The reader's field names that carry this page field. */
  reader?: string[];
  /** Document types that could carry it. */
  docs?: string[];
  /** Every reader name is needed (default: any one is enough). */
  parts?: boolean;
  /** Only these document types are answered by the reader; `docs` lists every type that prints the field. */
  answeredBy?: string[];
  /** Document types that always print the field: only there is a reader's "not found" a reader fault. */
  mustPrintIn?: string[];
  /** Reader names for rows many documents do not have: their miss proves nothing. */
  optionalReaderNames?: string[];
  /** The reader answers for a whole table or list, so a value there does not prove this cell was read. */
  composite?: boolean;
  /** The field exists only when the offer has this part. */
  needs?: 'fresh' | 'ofs';
  /** Many documents do not print it, so a reader miss proves nothing. */
  mayBeAbsent?: boolean;
  exchange?: boolean;
  /** Page fields this one is calculated from. */
  inputs?: string[];
}

const registry = JSON.parse(readFileSync(new URL('../config/blank-cause-fields.json', import.meta.url), 'utf8')) as {
  fields: BlankCauseField[];
};

export const BLANK_CAUSE_FIELDS: ReadonlyMap<string, BlankCauseField> = new Map(
  registry.fields.map((f) => [f.key, f])
);

/** Every reader name of the fields that exist only when the offer has this part. */
const partReaderNames = (part: 'fresh' | 'ofs') =>
  [...BLANK_CAUSE_FIELDS.values()].flatMap((f) => (f.needs === part ? (f.reader ?? []) : []));

/** A later document supersedes an earlier one: the prospectus fills the RHP's placeholders. */
const RANK: Readonly<Record<string, number>> = { PROSPECTUS: 3, RHP: 2, PRICE_BAND_AD: 1 };

export interface BlankCauseEvidence {
  notApplicable?: boolean;
  notAnnounced?: boolean;
  /** What the offer is made of, when known. */
  saleType?: 'FRESH_ONLY' | 'OFS_ONLY' | 'BOTH';
  filingDisagrees?: { documentId: string; page?: number };
  documents: ReadonlyArray<{
    id: string;
    type: string;
    readByCurrentReader: boolean;
    readAt?: string;
    answers?: Readonly<Record<string, { s: string; r?: string; p?: number }>>;
  }>;
  /** An open refusal row for the field. */
  refusal?: { rule: string };
  sourceAsked?: boolean;
  blankInputs?: string[];
  /** ISO instant from which this slot keeps reader answers (its first stored answers), supplied by the caller. */
  answersKeptSince: string;
  /** Another site prints a value: we may not claim the document does not. No number is kept. */
  anotherSiteShows?: boolean;
  /** A site we compare with was not read, so we do not know whether it shows a value. */
  otherSitesUnread?: boolean;
  /** Parts of the offer another site shows a value for, on any cell of that part. */
  partsShownElsewhere?: ReadonlySet<'fresh' | 'ofs'>;
}

export interface PickedCause {
  cause: BlankCause;
  proof: Record<string, unknown>;
}

const picked = (cause: BlankCause, proof: Record<string, unknown> = {}): PickedCause => ({ cause, proof });

export function pickBlankCause(field: BlankCauseField, e: BlankCauseEvidence): PickedCause {
  if (field.notShown) return picked('NOT_SHOWN_BY_US');
  const noSuchLeg = (field.needs === 'fresh' && e.saleType === 'OFS_ONLY') || (field.needs === 'ofs' && e.saleType === 'FRESH_ONLY');
  if (e.notApplicable || noSuchLeg) {
    if (absenceContradicted(field, e)) return picked('UNKNOWN');
    return picked('NOT_APPLICABLE', e.notApplicable ? {} : { saleType: e.saleType });
  }
  if (e.notAnnounced) return picked('NOT_ANNOUNCED_YET');

  // FILING_DISAGREES and SOURCE_NO_ANSWER are stored as UNKNOWN until a real case of each is checked by hand.
  if (e.filingDisagrees) return picked('UNKNOWN');
  if (field.reader) {
    const fromDocuments = pickFromDocuments(field, e);
    if (fromDocuments) return fromDocuments;
  } else if (e.refusal) {
    return picked('REFUSED', { ...e.refusal });
  }
  if (field.inputs && e.blankInputs?.length) return picked('INPUT_MISSING', { inputs: e.blankInputs });
  return picked('UNKNOWN');
}

/**
 * "Not applicable" and "not printed" are never claimed while another site shows a value, a site was not read, or
 * any stored read of any document (old reads included) found one. A field of an offer part is also contradicted
 * by a value for any other field of that part: it shows the part exists.
 */
function absenceContradicted(field: BlankCauseField, e: BlankCauseEvidence): boolean {
  if (e.anotherSiteShows || e.otherSitesUnread) return true;
  if (field.needs && e.partsShownElsewhere?.has(field.needs)) return true;
  const names = [...(field.reader ?? []), ...(field.needs ? partReaderNames(field.needs) : [])];
  return e.documents.some((d) => names.some((n) => d.answers?.[n]?.s === 'VALUE'));
}

/** The cause the stored documents prove, or null when they prove none. */
function pickFromDocuments(field: BlankCauseField, e: BlankCauseEvidence): PickedCause | null {
  const names = field.reader ?? [];
  const carrying = e.documents
    .filter((d) => field.docs?.includes(d.type))
    .sort((a, b) => (RANK[b.type] ?? 0) - (RANK[a.type] ?? 0));
  if (carrying.length === 0) return picked('NO_DOCUMENT', { docs: field.docs });
  // Some fields are printed in the offer document but only the advert's reader answers them.
  const answering = carrying.filter((d) => !field.answeredBy || field.answeredBy.includes(d.type));

  const unread = (d: BlankCauseEvidence['documents'][number]) =>
    !d.readByCurrentReader || (!d.answers && (!d.readAt || Date.parse(d.readAt) < Date.parse(e.answersKeptSince)));
  const answersOf = (d: BlankCauseEvidence['documents'][number]) =>
    unread(d) ? [] : names.flatMap((n) => (d.answers?.[n] ? [{ documentId: d.id, name: n, ...d.answers[n]! }] : []));
  const answers = answering.flatMap(answersOf);
  const answered = (...states: string[]) => answers.find((a) => states.includes(a.s));
  const at = (a: { documentId: string; name: string; p?: number }) => ({ documentId: a.documentId, field: a.name, page: a.p });
  const hasValue = (n: string) => answers.some((a) => a.name === n && a.s === 'VALUE');
  const value = (field.parts ? names.every(hasValue) : names.some(hasValue)) ? answered('VALUE') : undefined;

  if (e.refusal) return picked('REFUSED', { ...e.refusal });
  if (value && !field.composite) return picked('READ_NOT_PUBLISHED', at(value));
  const refused = answers.find((a) => a.s === 'REFUSED' && !hasValue(a.name) && !field.optionalReaderNames?.includes(a.name));
  if (refused) return picked('REFUSED', { ...at(refused), rule: refused.r });

  // Only the latest carrying document may state an absence, read and with no other answer of the field failed.
  const latest = answering[0];
  const latestAnswers = latest ? answersOf(latest) : [];
  const failed = latestAnswers.some(
    (x) => ['MISSED', 'LOW_CONFIDENCE_OCR', 'REFUSED'].includes(x.s) && !field.optionalReaderNames?.includes(x.name),
  );
  if (!failed && !absenceContradicted(field, e)) {
    const absent = latestAnswers.find((x) => x.s === 'STATED_NOT_PRINTED' && isStatedAbsenceReason(x.r));
    if (absent) {
      const cause = NOTHING_TO_STATE_REASONS.has(absent.r!) ? 'NOT_APPLICABLE' : 'NOT_PRINTED';
      return picked(cause, { ...at(absent), reason: absent.r });
    }
  }
  const pending = answering.find(unread);
  if (pending) return picked('NOT_READ_YET', { documentId: pending.id });
  // MISSED only means "not found", which also happens when a document does not print the field. It is a reader
  // fault only where the document type always prints it, or where the reader saw it and could not read it.
  const typeOf = (id: string) => e.documents.find((d) => d.id === id)!.type;
  const missed = answers.find(
    (a) =>
      (a.s === 'LOW_CONFIDENCE_OCR' || (a.s === 'MISSED' && field.mustPrintIn?.includes(typeOf(a.documentId)))) &&
      !hasValue(a.name) &&
      !field.optionalReaderNames?.includes(a.name),
  );
  // Only a sure miss is a reader fault: the part must exist and the field must be one documents print.
  const unsure = field.mayBeAbsent || (field.needs !== undefined && e.saleType === undefined);
  if (missed && !unsure) return picked('READER_MISSED', at(missed));
  return null;
}
