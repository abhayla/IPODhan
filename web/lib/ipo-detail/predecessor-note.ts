import type { EntityBasis } from '@ipodhan/shared/utils/kpi-period';

const named = (basis: EntityBasis) =>
  basis.predecessor === 'predecessor business' ? 'an earlier business' : `an earlier ${basis.predecessor}`;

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
  const earlier = named(basis);
  const parts = [
    predecessor.length > 0
      ? `${listed(predecessor)} profit and loss, net worth and cash flow figures are of ${earlier} that the company took over.`
      : null,
    combined.length > 0
      ? `${listed(combined)} profit and loss figures combine ${predecessor.length > 0 ? 'that business' : earlier} with the company, so they are not the company's alone.`
      : null,
  ].filter((p): p is string => p !== null);
  // Net worth is named only for predecessor years: for a combined year it is the company's own (Nexa RHP p139).
  return parts.length > 0
    ? `${parts.join(' ')} The same goes for EPS, P/E and other figures worked out from them. This is as the offer document states.`
    : null;
}

/**
 * The note for the ratios and balance-sheet table. A predecessor year can carry both businesses there
 * (Nexa RHP p71: the company's own balance sheet for FY2025; p74: the proprietorship's) and the stored
 * statement does not say which a figure is, so this never claims either.
 */
export function predecessorBalanceNote(
  basis: EntityBasis | null | undefined,
  years: ReadonlyArray<number>
): string | null {
  if (!basis) return null;
  const predecessor = basis.predecessorYears.filter((y) => years.includes(y));
  const combined = basis.combinedYears.filter((y) => years.includes(y));
  const earlier = named(basis);
  const parts = [
    predecessor.length > 0
      ? `${listed(predecessor)} ${predecessor.length > 1 ? 'are years' : 'is a year'} of ${earlier} that the company took over. A figure here for ${predecessor.length > 1 ? 'those years' : 'that year'} can be that business's or the company's own: this table does not tell them apart, so check the offer document.`
      : null,
    combined.length > 0
      ? `${listed(combined)} ratios worked out from profit include ${predecessor.length > 0 ? 'that business' : earlier}, so they are not the company's alone.`
      : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' ') : null;
}
