// A42: every indexable page must name ITSELF as its canonical page. Until 14 Dec 2026 about 20 pages
// inherited the home page's canonical from the root layout, which tells Google they duplicate the home page.
// Returns null when the canonical is the page's own path, else a short reason.
export function canonicalHit(html, route) {
  const tag = (html || '').match(/<link[^>]+rel="canonical"[^>]*>/);
  if (!tag) return 'no canonical link';
  const href = (tag[0].match(/href="([^"]*)"/) || [])[1];
  if (!href) return 'canonical link has no href';
  let path;
  try {
    path = new URL(href, 'https://x.invalid').pathname;
  } catch {
    return `canonical is not a URL: ${href}`;
  }
  const norm = (p) => (p.replace(/\/+$/, '') || '/');
  return norm(path) === norm(route) ? null : `canonical is ${href}, not this page`;
}
