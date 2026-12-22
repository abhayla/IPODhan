// Turns two reads of the database into one list: what a live IPO's documents did not give us, and why.
// `NOT_PRINTED` is left out: the document does not print the value, so nothing of ours failed.
import { splitExtractionFailureRows } from './field-extraction-failures-split.mjs';

export function classifyGaps(failureRows, documentRows) {
  const values = splitExtractionFailureRows(failureRows).rejections.map((r) => ({
    slug: r.slug,
    status: r.status,
    field: `${r.table_name}.${r.field_name}`,
    // A value was read and a rule rejected it, or no value was read at all.
    kind: r.extracted_value === null || r.extracted_value === '' ? 'missed' : 'refused',
    detail: `${r.rule_id}: ${r.cause}`,
    ...(r.extracted_value ? { read: r.extracted_value } : {}),
  }));
  const unread = (documentRows ?? []).map((d) => ({
    slug: d.slug,
    status: d.status,
    field: d.doc_type,
    kind: 'unread',
    detail: d.extraction_status,
  }));
  return [...values, ...unread];
}

export function formatGaps(gaps) {
  const count = (kind) => gaps.filter((g) => g.kind === kind).length;
  const head = `DOCUMENT_GAPS ipos=${new Set(gaps.map((g) => g.slug)).size} refused=${count('refused')} missed=${count('missed')} unread=${count('unread')}`;
  const lines = gaps.map(
    (g) => `${g.slug} (${g.status}) ${g.kind} ${g.field}: ${String(g.detail).slice(0, 200)}${g.read ? ` [read: ${String(g.read).slice(0, 80)}]` : ''}`
  );
  return [head, ...lines].join('\n');
}
