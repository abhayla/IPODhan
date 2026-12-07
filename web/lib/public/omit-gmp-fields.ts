// OD-172 (SEBI PR No. 76/2026): IPO Dhan publishes no grey market premium. The stored
// `ipos` GMP columns and `gmp_records` rows stay in the database, unread by the public
// surface. Public reads pass through this omission so no GMP field reaches a page's
// props, an API body or a cache-served value written before the change.
const GMP_KEY = /gmp/i;
const GMP_TEXT = /\bgmp\b|grey[\s_-]?market/i;

// A stored `ratingRationale` was written by a rating job that still weighed GMP. These are
// the two clause shapes those jobs wrote (rating-service: "positive GMP (₹120, +40%)";
// rating-calculator: "Strong grey market premium" inside a "Strengths: a, b." list).
const RATIONALE_GMP_CLAUSES = [
  /(?:,\s*)?\b(?:positive|negative) GMP \([^)]*\)/gi,
  /(?:,\s*)?\b(?:Strong|Weak or negative) grey market premium/gi,
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Removes grey-market-premium clauses from a stored rating rationale. A sentence that
 * still mentions GMP after the known clauses are cut is dropped whole; if nothing is
 * left the rationale is null (shown as "no rationale", never a GMP figure).
 */
export function scrubGmpFromRationale(text: string | null): string | null {
  if (!text || !GMP_TEXT.test(text)) return text;
  let out = text;
  for (const clause of RATIONALE_GMP_CLAUSES) out = out.replace(clause, '');
  out = out
    .replace(/\b(Strengths|Concerns|Note):\s*,\s*/g, '$1: ')
    .replace(/\b(?:Strengths|Concerns|Note):\s*\.\s*/g, '')
    .replace(/\s+,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (GMP_TEXT.test(out)) {
    out = out
      .split(/(?<=\.)\s+/)
      .filter((sentence) => !GMP_TEXT.test(sentence))
      .join(' ')
      .trim();
  }
  return out.length > 0 ? out : null;
}

/**
 * Returns a copy of `value` with every object key containing "gmp" (any case) removed,
 * at any depth, and any `ratingRationale` string scrubbed of GMP clauses. Arrays and
 * plain objects are copied; Dates and other class instances are returned as they are.
 * The input is never mutated (cached objects may be shared).
 */
export function omitGmpFields<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => omitGmpFields(item)) as unknown as T;
  }
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (GMP_KEY.test(key)) continue;
    out[key] =
      key === 'ratingRationale' && typeof item === 'string'
        ? scrubGmpFromRationale(item)
        : omitGmpFields(item);
  }
  return out as T;
}
