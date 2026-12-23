// #1246 (D'): `field_extraction_failures` holds two different things. `NOT_PRINTED` rows
// are recorded ABSENCES (the document does not print the section, OD-62 / #545 C); every
// other rule_id is a value a rule rejected or a section the reader could not read. Only
// the second kind is "rule(s) rejected values" and only it may count against --fail-over.
export const ABSENCE_RULE_IDS = new Set(['NOT_PRINTED']);

// The second-site cross-check (scraper/src/services/second-site-financials.ts) lists values for a person to
// compare with the document. No rule rejected them, so they never count against --fail-over either.
export const CROSS_CHECK_KINDS = new Map([
  ['SECOND_SITE_MISMATCH', 'mismatch'],
  ['NEWER_DOCUMENT_MISSING', 'newer_missing'],
  ['SECOND_SITE_UNWITNESSED', 'unwitnessed'],
]);

export function splitExtractionFailureRows(rows) {
  const absences = [];
  const rejections = [];
  const crossChecks = [];
  for (const r of rows ?? []) {
    if (CROSS_CHECK_KINDS.has(r.rule_id)) crossChecks.push(r);
    else (ABSENCE_RULE_IDS.has(r.rule_id) ? absences : rejections).push(r);
  }
  return { absences, rejections, crossChecks };
}
