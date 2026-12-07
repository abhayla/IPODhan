// OD-172: the realtime score dropped its GMP input. A stored ipo_scores row written by
// any other algorithm version (realtime-v1.0 and the seeded 1.0.0 rows included GMP in
// market performance or sentiment) is stale: readers ignore it and the score is recomputed.
export const SCORE_ALGORITHM_VERSION = 'realtime-v2.0';

export function isCurrentScoreVersion(algorithmVersion: string | null | undefined): boolean {
  return algorithmVersion === SCORE_ALGORITHM_VERSION;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Returns a copy of `value` in which every `ipoScore` object whose `algorithmVersion` is
 * not the current one is replaced by null, at any depth. Covers values cached in Redis
 * before the version filter existed. The input is never mutated.
 */
export function withCurrentScoresOnly<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => withCurrentScoresOnly(item)) as unknown as T;
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'ipoScore' && isPlainObject(item)) {
      out[key] = isCurrentScoreVersion(item.algorithmVersion as string | null | undefined) ? item : null;
    } else {
      out[key] = withCurrentScoresOnly(item);
    }
  }
  return out as T;
}
