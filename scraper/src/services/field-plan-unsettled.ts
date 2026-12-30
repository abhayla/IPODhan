/**
 * The ONE rule for "may this source still answer this field?". The walk uses it to decide whether a lower
 * source's value may close a row, and the closed-IPO job reads the walk's recorded answers and causes with
 * it (requirement 1.16). A second copy of this rule in the job missed one refusal text after another.
 */
import { fieldPlanGapCodeOf } from '@ipodhan/shared/utils/field-plan-config-gap';

/** What the walk appends to a check failure that asking again cannot change. */
export const DEFINITIVE_SUFFIX = ' (definitive)';

/**
 * One recorded answer: unsettled unless it is a value, a "not printed", a "not yet", or a check failure the
 * walk tagged as a structural gap or definitive. A refusal is a check failure with neither tag, and an
 * outcome this rule does not know is unsettled.
 */
export function isUnsettledAnswer(outcome: string, cause: string | undefined): boolean {
  if (outcome === 'SUPPLIED' || outcome === 'NOT_PRINTED' || outcome === 'NOT_AVAILABLE_YET') return false;
  if (outcome !== 'CHECK_FAILED') return true;
  const text = cause ?? '';
  if (text.includes(':VALIDATION_REFUSED:')) return true;
  return !text.includes(DEFINITIVE_SUFFIX) && fieldPlanGapCodeOf(text) === null;
}

export interface CauseSegment {
  source: string;
  unsettled: boolean;
}

/** `rank<N>:<SOURCE>:<KIND>` (or `provisional-rank<N>:...`), the shape of every per-source part of a row cause. */
const SEGMENT_START = /(?:provisional-)?rank\d:([A-Z_]+):([A-Z_]+)/g;
/** Kinds that leave nothing to ask: the source answered, or the writer (not the source) turned the value away. */
const SETTLED_KINDS: ReadonlySet<string> = new Set(['NOT_AVAILABLE_YET', 'WRITE_REFUSED', 'LOST_TO_PRIORITY']);

/**
 * The per-source parts of a plan row's `cause`, each with the same verdict as a recorded answer. The source
 * is read by NAME: the rank number in an old cause is the order of that day.
 */
export function causeSegments(cause: string): CauseSegment[] {
  const starts = [...cause.matchAll(SEGMENT_START)];
  return starts.map((start, i) => {
    const [, source, kind] = start;
    const text = cause.slice(start.index, starts[i + 1]?.index).replace(/[;\s]+$/, '');
    const unsettled = kind === 'CHECK_FAILED' ? isUnsettledAnswer(kind, text) : !SETTLED_KINDS.has(kind);
    return { source, unsettled };
  });
}

/**
 * Did any rank fail because its source could not be read (OD-80: never report a site down otherwise)?
 * A gap (no mapping, no document type, no fetcher), a definitive or a refused value means it answered.
 * A source page that is down answers CHECK_FAILED without a throw, so an unflagged one counts.
 */
export function sourceDidNotAnswer(failures: readonly string[]): boolean {
  return failures.some(
    (f) =>
      f.includes(':THROWN:') ||
      (f.includes(':CHECK_FAILED:') &&
        !f.includes('[gap:') &&
        !f.endsWith(DEFINITIVE_SUFFIX) &&
        !f.includes(':CHECK_FAILED:FAILED_VALIDATION:'))
  );
}

/** Stamped on the cause of a row held open for this reason; the closed-IPO job asks such a row again. */
export const NO_ANSWER_MARKER = '[no-answer]';

/** The failures of the sources ranked ABOVE `rank` that did not answer in this pass. */
export function unansweredAbove(failures: readonly string[], rank: number): string[] {
  return failures.filter((f) => {
    const at = /^rank(\d):/.exec(f);
    return at !== null && Number(at[1]) < rank && sourceDidNotAnswer([f]);
  });
}

export interface HoldableOutcome {
  writeHappened: boolean;
  state?: string;
  reasonCode?: string | null;
  cause?: string | null;
  gapKey?: string | null;
  chosen?: unknown;
  chosenShown?: boolean;
}

/**
 * Requirement 1.16: while a better source has not answered, a lower source may show its value but may not
 * CLOSE the field, and no other ending may park it: the row stays open so that source is asked again.
 */
export function holdOpenForUnanswered<T extends HoldableOutcome>(outcome: T, unanswered: readonly string[]): T {
  if (unanswered.length === 0 || !outcome.writeHappened) return outcome;
  const known = outcome.cause ?? '';
  const failed = [known, ...unanswered.filter((f) => !known.includes(f))];
  // A writer gap (OD-99) stays parked under its key: that leaves it uncharged, so it cannot stick at the
  // attempts cap, and the ask after a writer change reads every rank. No slot asks it, so no marker.
  if (outcome.gapKey) return { ...outcome, cause: failed.filter(Boolean).join('; ') };
  const state = outcome.state === 'NOT_AVAILABLE_YET' ? outcome.state : ('CHECK_FAILED' as const);
  const cause = [...failed, NO_ANSWER_MARKER].filter(Boolean).join('; ');
  // `chosen` stays: the value is on the page, so its source line must still name where it came from.
  return { ...outcome, ...(outcome.chosen !== undefined ? { chosenShown: true } : {}), state, cause, ...(state === 'CHECK_FAILED' ? { reasonCode: 'SOURCE_UNREACHABLE' } : {}) } as T;
}
