import type { EntityBasis } from '@ipodhan/shared/utils/kpi-period';

const listed = (years: number[]) => {
  const names = years.map((y) => `FY${y}`);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
};

/**
 * What a reader must be told beside figures that are not the company's own (E-predecessor-figures-note).
 * `years` are the years the block shows; leave it out where the block does not know which year it shows.
 * Null when the filing made no such statement, or none of the shown years is one it names.
 */
export function predecessorNote(
  basis: EntityBasis | null | undefined,
  years?: ReadonlyArray<number | null | undefined>
): string | null {
  if (!basis) return null;
  const known = years?.filter((y): y is number => typeof y === 'number') ?? [];
  const shown = (all: number[] | undefined) => (all ?? []).filter((y) => known.length === 0 || known.includes(y));
  const predecessor = shown(basis.predecessorYears);
  const combined = shown(basis.combinedYears);
  const earlier = basis.predecessor === 'predecessor business' ? 'an earlier business' : `an earlier ${basis.predecessor}`;
  const parts = [
    predecessor.length > 0 ? `${listed(predecessor)} figures are of ${earlier} that the company took over.` : null,
    combined.length > 0
      ? `${listed(combined)} figures combine ${predecessor.length > 0 ? 'that business' : earlier} with the company, so they are not the company's alone.`
      : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? `${parts.join(' ')} This is as the offer document states.` : null;
}
