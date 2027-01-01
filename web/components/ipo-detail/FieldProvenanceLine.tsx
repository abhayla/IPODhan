/**
 * OD-39 — the line under a key-facts block saying where its numbers came from
 * and when that source was read (OD-72: "From the offer document, read 21 Sep 2026").
 *
 * When there is nothing to say it renders NOTHING. No "source unknown", no grey
 * placeholder, no skeleton. The whole value of this line is that a reader can
 * trust it; a placeholder under every block on every page teaches them within a
 * week that the line means nothing, and then the real one is invisible too.
 *
 * A disagreement between sources is never shown here. Per OD-39 that is
 * admin-only — `data_conflicts` has its own surface, and a reader cannot act on
 * "two sources disagree" anyway.
 */

import type { FieldProvenance } from '@/lib/repositories/ipo-field-plan-repository';
import { blockSources } from '@/lib/services/provenance-field-groups';
import { figureTimeIst } from '@/lib/utils/read-date-ist';

export { figureTimeIst, readDateIst } from '@/lib/utils/read-date-ist';

export interface FieldProvenanceLineProps {
  /** null, or a row with no source, renders nothing — see the file header. */
  provenance: Pick<
    FieldProvenance,
    'chosenSource' | 'chosenDocumentType' | 'confirmedAt'
  > | null;
}

/** A block's source line: the words come from blockSources, never from fixed text in the page. */
export function SourceLine({ line }: { line: string | null }) {
  if (!line) return null;
  return <p className="mt-1 text-xs text-gray-600">{line}</p>;
}

/**
 * OD-72 (2026-09-23, "Facts, no marker"): the line states only facts -- the
 * source and the date it was READ. No age-based stale marker. A row with a
 * source but no recorded read date names the source and no date; a source that
 * is unknown or mixed prints nothing (D145, replaces OD-258's "Updated" line).
 */
export function FieldProvenanceLine({ provenance }: FieldProvenanceLineProps) {
  return <SourceLine line={provenance ? blockSources({ value: provenance }, ['value']).line : null} />;
}

export interface LiveFigureAsAtProps {
  /** Reader-facing name of the figure, e.g. "Subscription". Not printed in the compact form. */
  label?: string;
  /** Short form for a table cell or card, under a figure already named by its heading. */
  compact?: boolean;
  /** The source's own observation time of the figure; null/invalid renders nothing. */
  at: Date | string | null | undefined;
}

/**
 * OD-72: a live bidding figure shows the time of the figure --
 * "Subscription as at 10:30 PM, 22 Sep". The time is the source's observation
 * time (subscriptions.timestamp, W-38), never the time we fetched it.
 */
export function LiveFigureAsAt({ label, at, compact }: LiveFigureAsAtProps) {
  if (!at) return null;
  const when = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  if (compact) {
    return <span className="block whitespace-nowrap text-xs font-normal text-gray-600">As at {figureTimeIst(when)}</span>;
  }
  return (
    <p className="mt-1 text-xs text-gray-600">
      {label} as at {figureTimeIst(when)}
    </p>
  );
}
