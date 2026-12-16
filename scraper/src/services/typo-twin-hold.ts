/**
 * Typo-twin field hold (E-typo-twin, OD-233). The shared merge gate no longer refuses a typo twin whose issue size or
 * price band disagrees; this check decides instead. The merge keeps the survivor's value, so a disagreeing field is
 * safe only when the survivor's value has a recorded source (the exchange row). A disagreeing field with no recorded
 * source on the survivor would have to be blanked and awaited by the spec; that write is not built, so the pair is HELD,
 * named, and nothing is written (fail closed). Pure; the caller reads the survivor's recorded field names.
 */
export const TYPO_TWIN_RULED_FIELDS = ['issueSize', 'priceRangeMin', 'priceRangeMax'] as const;
const REL_TOLERANCE = 0.01;

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

/** null = the pair may merge; a string = why it is held. */
export function typoTwinFieldHold(
  keep: Record<string, unknown> | null | undefined,
  drop: Record<string, unknown> | null | undefined,
  keepRecordedFields: ReadonlySet<string> | null
): string | null {
  if (!keep || !drop) return 'the dry run did not return both rows, so field agreement was not read (OD-233)';
  const disagreeing: string[] = [];
  for (const f of TYPO_TWIN_RULED_FIELDS) {
    const a = num(keep[f]);
    const b = num(drop[f]);
    if (a === null || b === null) continue;
    if (Math.abs(a - b) / Math.max(a, b) > REL_TOLERANCE) disagreeing.push(f);
  }
  if (disagreeing.length === 0) return null;
  if (keepRecordedFields === null) return `${disagreeing.join(', ')} disagree and the survivor's recorded sources were not read (OD-233)`;
  const unsourced = disagreeing.filter((f) => !keepRecordedFields.has(f));
  if (unsourced.length === 0) return null;
  return `${unsourced.join(', ')} disagree between the rows and the survivor has no recorded source for it; the spec blanks and awaits it, which is not built, so the pair is held (OD-233)`;
}
