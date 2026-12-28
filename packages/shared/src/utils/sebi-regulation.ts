/**
 * Which SEBI ICDR citation can apply to an issue (OD-346). Chapter II (regulation 6) is the mainboard
 * eligibility route and Chapter IX (regulations 229 to 280) governs SME issues. Some SME offer documents
 * carry mainboard cover text ("in terms of Regulation 6(1)") beside their own 229(2) eligibility, so a
 * citation from the other chapter is a filing typo: it is never stored and never shown.
 */
export function regulationFitsSegment(segment: string | null | undefined, cited: string): boolean {
  const number = Number(/(\d+)\s*\(/.exec(cited)?.[1]);
  if (segment === 'SME') return number !== 6;
  if (segment === 'MAINBOARD') return !(number >= 229 && number <= 280);
  return true;
}

export function servedIpoDetails<T extends { sebiRegulationCited?: string | null }>(
  segment: string | null | undefined,
  details: T | null | undefined
): T | null {
  if (!details) return null;
  const cited = details.sebiRegulationCited;
  if (!cited || regulationFitsSegment(segment, cited)) return details;
  return { ...details, sebiRegulationCited: null };
}
