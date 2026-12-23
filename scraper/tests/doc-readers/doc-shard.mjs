// Splits the accuracy run over parallel CI jobs and puts the shard reports back together.

// A page with no text layer goes through OCR, which costs several times a text page.
const weight = (d) => (d.pages || 0) + 5 * (d.pagesWithoutText || 0);

/** The documents of shard `index` (1-based) of `count`: heaviest first, each onto the lightest shard so far. */
export function shardDocuments(docs, index, count) {
  if (!(Number.isInteger(index) && Number.isInteger(count) && index >= 1 && index <= count)) {
    throw new Error(`bad shard ${index}/${count}`);
  }
  const shards = Array.from({ length: count }, () => ({ load: 0, docs: [] }));
  for (const d of [...docs].sort((a, b) => weight(b) - weight(a) || a.id.localeCompare(b.id))) {
    const lightest = shards.reduce((min, s) => (s.load < min.load ? s : min));
    lightest.docs.push(d);
    lightest.load += weight(d);
  }
  return shards[index - 1].docs;
}

/** `missing` = expected ids that no shard reported at all (a lost or crashed shard). */
export function mergeReports(reports, expectedIds) {
  const perDoc = reports.flatMap((r) => r.perDoc || []);
  const notes = reports.flatMap((r) => r.notes || []);
  const downloadFailures = reports.flatMap((r) => r.downloadFailures || []);
  const seen = new Set([...perDoc, ...downloadFailures].map((d) => d.id));
  return { perDoc, notes, downloadFailures, missing: expectedIds.filter((id) => !seen.has(id)) };
}
