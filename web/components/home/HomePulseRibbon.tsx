'use client';

import { ListingKpiRibbon, type RibbonCell } from '@/components/listing/ListingKpiRibbon';
import { useCutoffNow } from '@/components/listing/ipo-status';
import { readerStatus } from '@/lib/utils/reader-status';

/**
 * The home strip with "Open now" recounted on the reader's clock, so a page cached before the bidding cut-off does
 * not count an IPO as open after it (requirement 9.3).
 */
export function HomePulseRibbon({ cells, openCloseDates }: { cells: RibbonCell[]; openCloseDates: (string | null)[] }) {
  const now = useCutoffNow();
  const shown =
    now == null
      ? cells
      : cells.map((cell) =>
          cell.label === 'Open now'
            ? { ...cell, value: openCloseDates.filter((d) => readerStatus('OPEN', d, now) === 'OPEN').length }
            : cell,
        );
  return <ListingKpiRibbon cells={shown} />;
}
