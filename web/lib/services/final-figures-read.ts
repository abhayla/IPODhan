import { db } from '@/lib/db/index';
import { loadFigureEvidence } from '@ipodhan/shared/repositories/final-figure-evidence';
import { figuresAreGated, type FigureEvidence } from '@ipodhan/shared/utils/final-figures';
import { logger } from '@/lib/logger';

const NOTHING_HELD: FigureEvidence = { documentTypes: [], receipts: [], adminHeld: new Set() };

/** The evidence `final-figures` decides on. Read only while the IPO is upcoming, open or closed. */
export async function figureEvidenceOf(ipo: { id: string; status?: string | null }): Promise<FigureEvidence> {
  if (!figuresAreGated(ipo.status, ['RHP'])) return NOTHING_HELD;
  try {
    return await loadFigureEvidence(db, ipo.id);
  } catch (error) {
    // Unknown is not final: the figures stay blank until the evidence can be read again.
    const cause = error instanceof Error ? (error.cause as { message?: string; code?: string } | undefined) : undefined;
    logger.error(
      { ipoId: ipo.id, error: error instanceof Error ? error.message : String(error), cause: cause?.message, code: cause?.code },
      'Figure evidence could not be read; financial figures are not shown as final'
    );
    return { ...NOTHING_HELD, documentTypes: ['RHP'] };
  }
}
