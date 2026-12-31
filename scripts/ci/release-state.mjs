/**
 * Tracker document state/current against the live site (E-check-state-current-stale: it named an older release
 * twice). The script cannot reach the tracker, so the release thread exports the document and passes the file.
 */
export function readStateProdSha(text) {
  for (const line of text.split('\n')) {
    try {
      const doc = JSON.parse(line.slice(line.indexOf('{')));
      const sha = /^\s*([0-9a-f]{7,40})\b/.exec(doc?.data?.prod_sha ?? doc?.prod_sha ?? '')?.[1];
      if (sha) return sha;
    } catch {
      // A line that is not a document, for example a notice around the export.
    }
  }
  return null;
}

export function judgeLiveState(text, liveSha) {
  const named = readStateProdSha(text);
  if (!named) return { status: 'FAIL', lines: ['the state file holds no prod_sha: export tracker document state/current again'] };
  if (named.startsWith(liveSha) || liveSha.startsWith(named)) return { status: 'PASS', lines: [] };
  return { status: 'FAIL', lines: [`tracker state/current names ${named} as live, /api/version serves ${liveSha}: correct prod_sha there, export it again`] };
}
