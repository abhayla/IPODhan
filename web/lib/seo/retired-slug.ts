/**
 * A slug is retired only when a redirect row names it as an old slug AND sends
 * it to a different row. A redirect whose target is the row itself is a
 * leftover and must not hide a live page (A29).
 */
export function isRetiredSlug(
  ipo: { id: string; slug: string },
  redirectTargetByOldSlug: Map<string, string>
): boolean {
  if (!redirectTargetByOldSlug.has(ipo.slug)) return false;
  return redirectTargetByOldSlug.get(ipo.slug) !== ipo.id;
}
