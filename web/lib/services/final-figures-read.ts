import { db } from '@/lib/db/index';
import { loadFigureEvidence, loadFigureEvidenceFor } from '@ipodhan/shared/repositories/final-figure-evidence';
import type { FigureEvidence } from '@ipodhan/shared/utils/final-figures';
import { logger } from '@/lib/logger';

/**
 * Unknown is not proven: with no readable record every figure shows blank, on any IPO. Only a page or
 * API answer built while the read fails is blank, and it is rebuilt within its own cache window.
 */
export const UNREADABLE_EVIDENCE: FigureEvidence = {
  documentTypes: [],
  receipts: [],
  adminHeld: new Set(),
  unreadable: true,
};

function logUnreadable(ipoId: string, error: unknown): void {
  const cause = error instanceof Error ? (error.cause as { message?: string; code?: string } | undefined) : undefined;
  logger.error(
    { ipoId, error: error instanceof Error ? error.message : String(error), cause: cause?.message, code: cause?.code },
    'Figure evidence could not be read; financial figures are not shown as final'
  );
}

/** The evidence `final-figures` decides on. */
export async function figureEvidenceOf(ipo: { id: string }): Promise<FigureEvidence> {
  try {
    return await loadFigureEvidence(db, ipo.id);
  } catch (error) {
    logUnreadable(ipo.id, error);
    return UNREADABLE_EVIDENCE;
  }
}

/** The same for many IPOs, over the caller's connection. */
export async function figureEvidenceFor(
  executor: Parameters<typeof loadFigureEvidenceFor>[0],
  ipoIds: readonly string[]
): Promise<Map<string, FigureEvidence>> {
  try {
    return await loadFigureEvidenceFor(executor, ipoIds);
  } catch (error) {
    logUnreadable(ipoIds.join(','), error);
    return new Map(ipoIds.map((id) => [id, UNREADABLE_EVIDENCE]));
  }
}
