/**
 * OD-358: the reader answers every field with a state (scraper/scripts/answer_states.py), but only values
 * were kept. A missed field left no trace, so nobody could say why the page showed it blank.
 * Kept out of `documents`, whose rows the public API returns whole.
 */

export interface FieldAnswer {
  /** VALUE, REFUSED, STATED_NOT_PRINTED, MISSED or LOW_CONFIDENCE_OCR. */
  s: string;
  /** The reader's reason, only where no value was taken. */
  r?: string;
  /** The page a reader turns to, as document_field_receipts.page holds it (the extractor counts from zero). */
  p?: number;
}

export interface DocumentFieldAnswers {
  readerVersion: string;
  answers: Record<string, FieldAnswer>;
}

interface AnswerCarrier {
  fields?: Record<
    string,
    { state?: string | null; page?: number | null; refused_page?: number | null; check?: { detail?: string | null } | null } | null
  > | null;
}

const REASON_LIMIT = 300;

export function fieldAnswersFromExtraction(extraction: AnswerCarrier): Record<string, FieldAnswer> | null {
  const answers: Record<string, FieldAnswer> = {};
  for (const [name, field] of Object.entries(extraction.fields ?? {})) {
    if (!field?.state) continue;
    const reason = field.state === 'VALUE' ? null : field.check?.detail;
    const page = field.page ?? field.refused_page;
    answers[name] = {
      s: field.state,
      ...(reason ? { r: reason.slice(0, REASON_LIMIT) } : {}),
      ...(typeof page === 'number' ? { p: page + 1 } : {}),
    };
  }
  return Object.keys(answers).length > 0 ? answers : null;
}
