// Classifies scraper pm2 log lines into a stable errorClass, keyed by
// (ipoId, docType, errorClass) so a tick can diff today's failure set
// against yesterday's instead of reporting a bare count (signal-ownership
// R1/R2, T-496).
//
// Ordered table: first matching rule wins. Each rule is a predicate over
// the parsed pino JSON line (not a raw-text regex) so a message rewording
// doesn't silently reclassify a failure as "other".

const RULES = [
  {
    // T-504/#402: a numeric(precision,scale) column too narrow for the value
    // (Postgres code 22003) is a distinct, actionable class from a generic
    // insert failure — it names its own root cause (a column-width defect,
    // fixable by widening) rather than "something in the insert broke".
    // Ordered ahead of `persist-insert-failed` since both match the same
    // "insert into" log line; this rule wins when the code is present.
    errorClass: 'persist-numeric-overflow',
    match: (l) =>
      l.msg === 'Filing persist failed (non-fatal)' &&
      typeof l.error === 'string' &&
      /insert into/i.test(l.error) &&
      (l.code === '22003' || /numeric field overflow/i.test(String(l.cause ?? ''))),
  },
  {
    errorClass: 'persist-insert-failed',
    match: (l) => l.msg === 'Filing persist failed (non-fatal)' && typeof l.error === 'string' && /insert into/i.test(l.error),
  },
  {
    // #426: the numeric guard's own REFUSAL (scraper/src/services/filing-persister.ts
    // `mark()`, level 40 — a value that would overflow a numeric(precision,scale)
    // column is refused before the insert, never thrown) is a distinct write-path
    // event from the THROW-path rule above (level 50, driver code 22003), but its
    // message also matches the generic 'other' rule's /refused/i pattern, so it
    // fell into 'other' with no docType — exactly the counts-not-identities shape
    // signal-ownership R6 exists to stop. Matched on the guard's own literal
    // message prefix (`${reason}: value refused for ...`, filing-persister.ts) so a
    // message rewording breaks this rule loudly (test fails) rather than silently
    // reclassifying back to 'other'.
    errorClass: 'persist-numeric-overflow',
    match: (l) => typeof l.msg === 'string' && l.msg.startsWith('persist-numeric-overflow: value refused for'),
  },
  {
    // Same guard, the 'unparseable' arm (a comma/locale-formatted or non-numeric
    // string) — was previously not an ERROR_CLASSES member at all.
    errorClass: 'persist-numeric-unparseable',
    match: (l) => typeof l.msg === 'string' && l.msg.startsWith('persist-numeric-unparseable: value refused for'),
  },
  {
    errorClass: 'unit-unparseable',
    match: (l) => l.msg === 'W-45 cross-document agreement refused the paired persist — nothing written' && typeof l.reason === 'string' && /no parseable unit/i.test(l.reason),
  },
  {
    errorClass: 'spawn-timeout-hard',
    match: (l) => typeof l.error === 'string' && /ETIMEDOUT/i.test(l.error) && /spawn/i.test(l.error) && l.hardFailure === true,
  },
  {
    errorClass: 'spawn-timeout-soft',
    match: (l) => typeof l.error === 'string' && /ETIMEDOUT/i.test(l.error) && /spawn/i.test(l.error) && l.hardFailure !== true,
  },
  {
    errorClass: 'anchor-deterministic-refusal',
    match: (l) => typeof l.msg === 'string' && /^Anchor allocation report failed/.test(l.msg) && l.deterministic === true,
  },
  {
    // E-cg-report82-lead-manager (W1): the report 82 column guard
    // (scraper/src/scrapers/chittorgarh-report82-columns.ts) refuses a whole read when an expected column
    // is missing or renamed. The line carries no ipoId (the read is source-wide), so extractFailures
    // keys it by the missing column names instead; matched on the guard's own literal message so a
    // rewording breaks this rule's test rather than reclassifying it as nothing.
    errorClass: 'report82-columns-missing',
    match: (l) => typeof l.msg === 'string' && l.msg.startsWith('Chittorgarh report 82: expected columns missing or renamed'),
  },
  {
    // Row E-share-action-followups: a stopped bonus/split read leaves a new action unseen, so the page would compare
    // prices across two share bases. Source-wide: no ipoId, keyed by what failed.
    errorClass: 'corporate-action-read',
    match: (l) => typeof l.msg === 'string' && l.msg.startsWith('Corporate action read') && l.level >= 50,
  },
  {
    // Scope per T-496 dod: level 40/50 lines carrying one of the named markers
    // (hardFailure / "persist failed" / "refused" / "spawn failed" / "report failed"),
    // or an explicit hardFailure:true. This deliberately excludes document-discovery
    // noise like "Document BLOCKED_ALL — every source failed" (a different, already
    // budget-tracked signal, not a write-path failure) from swamping the tick.
    errorClass: 'other',
    match: (l) =>
      (l.level === 50 || l.level === 40) &&
      typeof l.msg === 'string' &&
      (l.hardFailure === true || /persist failed|refused|spawn failed|report failed/i.test(l.msg)),
  },
];

/**
 * @param {object} line - a parsed pino JSON log line
 * @returns {{ipoId: string|null, docType: string|null, errorClass: string, hardFailure: boolean, company: string|null, time: string|null, raw: object}|null}
 *   null when the line is not a failure line at all (level < 40).
 */
export function classifyLine(line) {
  if (!line || typeof line !== 'object') return null;
  if (typeof line.level !== 'number' || line.level < 40) return null;

  const rule = RULES.find((r) => r.match(line));
  if (!rule) return null;

  return {
    ipoId: line.ipoId ?? null,
    docType: line.docType ?? null,
    errorClass: rule.errorClass,
    hardFailure: line.hardFailure === true,
    company: line.company ?? line.companyName ?? null,
    time: line.time ?? null,
    raw: line,
  };
}

/** Which parts of the bonus/split read failed: an exchange, a database write, or the whole step. */
function corporateActionParts(line) {
  if (!Array.isArray(line.errors) || line.errors.length === 0) return 'step';
  const part = (e) => (/bseindia/i.test(e) ? 'BSE' : /nseindia|\bNSE\b/i.test(e) ? 'NSE' : 'write');
  return [...new Set(line.errors.map((e) => part(String(e))))].sort().join('|');
}

/**
 * Parses raw pm2 log text (one JSON object per line; pm2 sometimes prefixes
 * a timestamp before the JSON, and non-JSON lines must be skipped, never
 * thrown on).
 * @param {string} text
 * @returns {object[]}
 */
export function parseLogLines(text) {
  const out = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const jsonStart = line.indexOf('{');
    if (jsonStart === -1) continue;
    try {
      out.push(JSON.parse(line.slice(jsonStart)));
    } catch {
      // Not a parseable JSON log line (pm2 banner, stack trace continuation) — skip.
    }
  }
  return out;
}

/**
 * Resolves failures to identities by cross-referencing the per-IPO summary
 * line ("Filing auto-persist complete for one IPO", level 30) for company
 * name, since individual failure lines don't always carry `company`.
 * @param {object[]} parsedLines
 * @returns {Map<string, {ipoId: string, docType: string|null, errorClass: string, hardFailure: boolean, company: string, firstSeen: string}>}
 *   keyed by `${ipoId}::${docType}::${errorClass}`
 */
export function extractFailures(parsedLines) {
  const companyByIpoId = new Map();
  for (const l of parsedLines) {
    const ipoId = l.ipoId;
    const company = l.company ?? l.companyName;
    if (ipoId && company && !companyByIpoId.has(ipoId)) {
      companyByIpoId.set(ipoId, company);
    }
  }

  const failures = new Map();
  for (const l of parsedLines) {
    const classified = classifyLine(l);
    if (!classified) continue;
    if (classified.errorClass === 'report82-columns-missing') {
      // Source-wide failure: identity is the source plus the named columns (R1: never a bare count).
      classified.ipoId = 'source:chittorgarh-report82';
      classified.docType = Array.isArray(l.missingColumns) && l.missingColumns.length ? [...l.missingColumns].sort().join('|') : '-';
      classified.company = 'Chittorgarh report 82';
    }
    if (classified.errorClass === 'corporate-action-read') {
      classified.ipoId = 'source:corporate-actions';
      classified.docType = corporateActionParts(l);
      classified.company = 'Exchange corporate actions';
    }
    if (!classified.ipoId) continue;

    const key = `${classified.ipoId}::${classified.docType ?? '-'}::${classified.errorClass}`;
    const company = classified.company ?? companyByIpoId.get(classified.ipoId) ?? 'unknown';
    const existing = failures.get(key);
    if (!existing || (classified.time && classified.time < existing.firstSeen)) {
      failures.set(key, {
        ipoId: classified.ipoId,
        docType: classified.docType,
        errorClass: classified.errorClass,
        hardFailure: classified.hardFailure,
        company,
        firstSeen: classified.time ?? existing?.firstSeen ?? null,
      });
    }
  }
  return failures;
}

export const ERROR_CLASSES = RULES.map((r) => r.errorClass);
