// A43: structured data must be a real <script type="application/ld+json"> in the first HTML.
// Until 14 Dec 2026 it was rendered through next/script, which injects after load, so crawlers
// that read the raw HTML saw none. Returns null when at least one block exists and parses, else a reason.
export function jsonLdHit(html) {
  const blocks = [...(html || '').matchAll(/<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)];
  if (blocks.length === 0) return 'no <script type="application/ld+json"> in the first HTML';
  for (const b of blocks) {
    try {
      JSON.parse(b[1]);
    } catch {
      return 'a JSON-LD block does not parse as JSON';
    }
  }
  return null;
}
