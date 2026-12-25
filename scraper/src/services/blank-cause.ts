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

/** When the reader's answers started to be kept (PR 2278). A read before this has none through no fault. */
export const ANSWERS_KEPT_SINCE = '2026-12-27T00:00:00.000Z';

export interface BlankCauseEvidence {
  notApplicable?: boolean;
  notAnnounced?: boolean;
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
  /** Another site prints a value: we may not claim the document does not. No number is kept. */
  anotherSiteShows?: boolean;
}

export interface PickedCause {
  cause: BlankCause;
  proof: Record<string, unknown>;
}

const picked = (cause: BlankCause, proof: Record<string, unknown> = {}): PickedCause => ({ cause, proof });

export function pickBlankCause(field: BlankCauseField, e: BlankCauseEvidence): PickedCause {
  if (field.notShown) return picked('NOT_SHOWN_BY_US');
  if (e.notApplicable) return picked('NOT_APPLICABLE');
  if (e.notAnnounced) return picked('NOT_ANNOUNCED_YET');

  const carrying = field.reader ? e.documents.filter((d) => field.docs?.includes(d.type)) : [];
  const answers = carrying
    .filter((d) => d.readByCurrentReader)
    .flatMap((d) => (field.reader ?? []).flatMap((n) => (d.answers?.[n] ? [{ documentId: d.id, name: n, ...d.answers[n]! }] : [])));
  const answered = (...states: string[]) => answers.find((a) => states.includes(a.s));
  const at = (a: { documentId: string; name: string; p?: number }) => ({ documentId: a.documentId, field: a.name, page: a.p });

  const absent = answers.find((a) => a.s === 'STATED_NOT_PRINTED' && isStatedAbsenceReason(a.r));
  if (absent && !answered('VALUE') && !e.anotherSiteShows) {
    const cause = NOTHING_TO_STATE_REASONS.has(absent.r!) ? 'NOT_APPLICABLE' : 'NOT_PRINTED';
    return picked(cause, { ...at(absent), reason: absent.r });
  }
  if (e.filingDisagrees) return picked('FILING_DISAGREES', { ...e.filingDisagrees });

  if (field.reader) {
    if (carrying.length === 0) return picked('NO_DOCUMENT', { docs: field.docs });
    const unread = carrying.find(
      (d) => !d.readByCurrentReader || (!d.answers && (!d.readAt || d.readAt < ANSWERS_KEPT_SINCE))
    );
    if (unread) return picked('NOT_READ_YET', { documentId: unread.id });
  }

  const missed = answered('MISSED', 'LOW_CONFIDENCE_OCR');
  if (missed && !answered('VALUE')) return picked('READER_MISSED', at(missed));
  if (e.refusal) return picked('REFUSED', { ...e.refusal });
  const refused = answered('REFUSED');
  if (refused && !answered('VALUE')) return picked('REFUSED', { ...at(refused), rule: refused.r });
  const value = answered('VALUE');
  if (value) return picked('READ_NOT_PUBLISHED', at(value));
  if (field.exchange && e.sourceAsked) return picked('SOURCE_NO_ANSWER');
  if (field.inputs && e.blankInputs?.length) return picked('INPUT_MISSING', { inputs: e.blankInputs });
  return picked('UNKNOWN');
}
