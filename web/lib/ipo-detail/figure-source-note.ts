import type { FigureSource } from '@ipodhan/shared/utils/final-figures';

/** What a financial table says about where its figures came from. */
export function figureSourceNote(source: FigureSource): string {
  if (source === 'DOCUMENT') return 'From the offer document.';
  if (source === 'MIXED') return 'Some figures are from the offer document; others are from a secondary IPO data source.';
  return 'Not yet confirmed from an offer document.';
}
