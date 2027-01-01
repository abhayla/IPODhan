/**
 * W11-01 (requirement 11.3, OD-177): once a day, remove by itself what another company's document wrote.
 * It only chooses which documents and reports; the finding and the clearing are foreign-document-repair.ts,
 * the same code the manual repair-foreign-documents tool runs.
 *
 * Cleared without a person only when the printed CIN proves another company (`dailyClearRefusal`) and the IPO
 * is open, upcoming or closed in the last 7 days (D177). `apply: false` (the switch off) only lists.
 */
import { sql } from 'drizzle-orm';
import { inRereadWindow } from '@ipodhan/shared/utils/reread-window';
import {
  findForeignDocuments,
  dailyClearRefusal,
  repairForeignDocument,
  type ForeignDocument,
  type ForeignDocumentRepairResult,
} from '../../services/foreign-document-repair.js';
import type { RereadExecutor } from '../../services/reread-answer-clear.js';

const STEP = 'repair:foreign-documents';

export interface ForeignDocumentJobDeps {
  db: RereadExecutor;
  apply: boolean;
  now: Date;
  notify: (title: string, body: string, dedupeKey: string) => void;
  invalidate: (slugs: string[]) => Promise<void>;
  logger: {
    info: (fields: object, message: string) => void;
    warn: (fields: object, message: string) => void;
    error: (fields: object, message: string) => void;
  };
}

export interface ForeignDocumentJobSummary {
  found: number;
  /** Cleared (apply) or would be cleared (switch off). */
  cleared: ForeignDocumentRepairResult[];
  /** In scope but not proven enough to clear without a person. */
  listed: Array<{ documentId: string; slug: string | null; reason: string }>;
  outOfScope: number;
  failed: string[];
}

/** IPOs of `docs` that are open, upcoming or closed in the last 7 days. */
async function idsInScope(db: RereadExecutor, docs: ForeignDocument[], now: Date): Promise<Set<string>> {
  const ids = [...new Set(docs.map((d) => d.ipo.id))];
  if (ids.length === 0) return new Set();
  const { rows } = await db.execute(sql`
    SELECT id, status::text AS status, to_char(close_date, 'YYYY-MM-DD') AS close_date
      FROM ipos WHERE id::text = ANY(string_to_array(${ids.join(',')}, ','))`);
  return new Set(
    (rows as Array<{ id: string; status: string | null; close_date: string | null }>)
      .filter((r) => inRereadWindow({ status: r.status, closeDate: r.close_date }, now))
      .map((r) => String(r.id))
  );
}

const failureText = (slug: string | null, documentId: string, e: unknown): string => {
  const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
  const detail = cause?.message ? ` (cause: ${cause.message}${cause.code ? ` ${cause.code}` : ''})` : '';
  return `${slug ?? '?'} ${documentId}: ${e instanceof Error ? e.message : String(e)}${detail}`;
};

/**
 * What the admin is told about one repaired document, or null when there is nothing to say. Rows left behind are
 * said even when nothing was removed: the document is inactive now and no later run looks again. A re-activated
 * copy with nothing removed and nothing left is deactivated without a second notice.
 */
export function foreignDocumentNotice(
  r: Pick<ForeignDocumentRepairResult, 'deactivated' | 'cleared' | 'held' | 'notClearable' | 'unproven' | 'receiptsDeleted'>
): string | null {
  if (!r.deactivated || (r.cleared.length === 0 && r.receiptsDeleted === 0 && r.unproven.length === 0)) return null;
  // A table whose rows this run removed is not something to check, unless some of its rows are left.
  const removed = (id: string): boolean => {
    const table = id.slice(0, id.indexOf('.'));
    return r.cleared.some((c) => c.startsWith(`${table}[`)) && !r.unproven.some((u) => u.startsWith(`${table}:`));
  };
  const byHand = [...r.notClearable.filter((id) => !removed(id)), ...r.unproven];
  return `Cleared: ${r.cleared.join(', ') || 'no values'}. Kept (admin): ${r.held.join(', ') || 'none'}. ` +
    `Check by hand: ${byHand.join(', ') || 'none'}.`;
}

export async function runForeignDocumentJob(deps: ForeignDocumentJobDeps): Promise<ForeignDocumentJobSummary> {
  const { db, apply, now, logger } = deps;
  const found = await findForeignDocuments(db);
  const scope = await idsInScope(db, found, now);
  const summary: ForeignDocumentJobSummary = { found: found.length, cleared: [], listed: [], outOfScope: 0, failed: [] };

  const proven: ForeignDocument[] = [];
  for (const doc of found) {
    if (!scope.has(doc.ipo.id)) {
      summary.outOfScope++;
      continue;
    }
    try {
      const reason = await dailyClearRefusal(db, doc);
      if (reason === null) proven.push(doc);
      else {
        summary.listed.push({ documentId: doc.documentId, slug: doc.ipo.slug ?? null, reason });
        logger.info({ step: STEP, slug: doc.ipo.slug, documentId: doc.documentId, basis: doc.basis, reason }, 'Possible document of another company: listed, not cleared');
      }
    } catch (e) {
      summary.failed.push(failureText(doc.ipo.slug ?? null, doc.documentId, e));
    }
  }

  // Only PROVEN documents stop counting as "this IPO's own document prints the same value".
  const foreignDocumentIds = proven.map((d) => d.documentId);
  const changed = new Set<string>();
  for (const doc of proven) {
    try {
      const r = await repairForeignDocument(db, doc, { apply, foreignDocumentIds });
      summary.cleared.push(r);
      const owner = doc.owner.companyName ?? doc.owner.slug ?? doc.owner.id;
      const fields = {
        step: STEP, slug: doc.ipo.slug, documentId: doc.documentId, docType: doc.docType, owner: doc.owner.slug, basis: doc.basis,
        cleared: r.cleared, held: r.held, laterSource: r.laterSource, ownDocumentAgrees: r.ownDocumentAgrees,
        notClearable: r.notClearable, unproven: r.unproven, receipts: r.receiptsDeleted,
      };
      logger.info(fields, apply ? "Another company's document cleared" : "Another company's document: would clear (switch off, nothing written)");
      const notice = apply ? foreignDocumentNotice(r) : null;
      if (notice === null) continue;
      if (doc.ipo.slug) changed.add(doc.ipo.slug);
      deps.notify(
        `Removed another company's document from ${doc.ipo.companyName ?? doc.ipo.slug}`,
        `${doc.docType} ${doc.basis}, which is ${owner}. ${notice}`,
        `foreign-document:${doc.documentId}`
      );
    } catch (e) {
      summary.failed.push(failureText(doc.ipo.slug ?? null, doc.documentId, e));
    }
  }

  if (changed.size > 0) {
    try {
      await deps.invalidate([...changed]);
    } catch (e) {
      logger.warn({ step: STEP, slugs: [...changed], cause: e instanceof Error ? e.message : String(e) }, 'Cache not invalidated (non-fatal): it expires by TTL');
    }
  }
  if (summary.failed.length > 0) logger.error({ step: STEP, failed: summary.failed }, 'Foreign document step: some documents failed');
  return summary;
}
