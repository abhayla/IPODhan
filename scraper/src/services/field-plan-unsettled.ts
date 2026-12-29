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
