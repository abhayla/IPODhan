/**
 * E-lead-manager-stale-rows, live path. A website or exchange name for the lead manager stays on the row when the offer
 * document is read later: the persister files the document's answer and leaves the replacement to the field walk
 * (OD-161, OD-162), and the walk does not reliably return to a closed or listed IPO (a-j-packaging-ltd kept NSE's cut
 * name beside the RHP's full one). The daily closed-row reconcile applies the recorded answer.
 *
 * This is a NARROWER rule than OD-161: it writes only when every stored name is one of the document's firms (equal, or a
 * cut or short form of it), so it can complete or extend a list but never swap a firm for another or drop one (reader
 * misses of a co-lead are real: alps-digital-devices-ltd, optimystix). Other differences are reported by slug.
 */
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Redis } from 'ioredis';
import type * as schema from '@ipodhan/shared/db/schema';
import { FieldSourcesRepository, IPORepository, getIntermediariesKey } from '@ipodhan/shared';
import { HeldByAdminError } from '@ipodhan/shared/services/field-hold';
import logger from '../utils/logger.js';
import { sanitizeLeadManagers } from '../utils/validators.js';
import { WEBSITE_OWNER_SOURCES } from './ocr-value-mark.js';
import { webClaim } from './write-source-claims.js';

/** Final offer documents only (a DRHP's banker list can still change), best first. */
const FINAL_DOCUMENTS = ['PROSPECTUS', 'RHP'] as const;

export interface LeadManagerReceipt {
  value: string;
  document: { documentId: string; docType: string; filingDate: string | null };
}

export type LeadManagerCorrection =
  | { verdict: 'CORRECT'; names: string[]; document: LeadManagerReceipt['document'] }
  | { verdict: 'KEEP_OWNER' | 'KEEP_SAME' | 'KEEP_DIFFERENT_FIRM' | 'NO_DOCUMENT_ANSWER' };

const words = (name: string): string[] =>
  name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\([^)]*\)/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !['private', 'pvt', 'limited', 'ltd', 'llp'].includes(w))
    .map((w) => (w === 'services' ? 'service' : w));

/** True when `stored` is `read` or a cut or short form of it: its words appear in `read`, in order and unbroken. */
function sameFirm(stored: string, read: string): boolean {
  const s = words(stored);
  const r = words(read);
  if (s.join(' ') === r.join(' ')) return true;
  return s.length >= 2 && ` ${r.join(' ')} `.includes(` ${s.join(' ')} `);
}

function namesOf(value: string): string[] | null {
  try {
    const list: unknown = JSON.parse(value);
    if (!Array.isArray(list) || list.length === 0 || !list.every((n) => typeof n === 'string')) return null;
    const clean = sanitizeLeadManagers(list as string[]);
    return clean && clean.length === list.length ? clean : null;
  } catch {
    return null;
  }
}

export function decideDocumentLeadManagers(input: {
  stored: string[];
  owner: string | null;
  receipts: readonly LeadManagerReceipt[];
}): LeadManagerCorrection {
  if (!input.owner || !WEBSITE_OWNER_SOURCES.has(input.owner)) return { verdict: 'KEEP_OWNER' };
  const best = FINAL_DOCUMENTS.map((type) =>
    input.receipts
      .filter((r) => r.document.docType === type)
      .sort((a, b) => String(b.document.filingDate ?? '').localeCompare(String(a.document.filingDate ?? '')))[0]
  ).find(Boolean);
  const names = best ? namesOf(best.value) : null;
  if (!best || !names) return { verdict: 'NO_DOCUMENT_ANSWER' };

  const unused = [...names];
  for (const stored of input.stored) {
    const i = unused.findIndex((read) => sameFirm(stored, read));
    if (i === -1) return { verdict: 'KEEP_DIFFERENT_FIRM' };
    unused.splice(i, 1);
  }
  const key = (list: string[]) => list.map((n) => words(n).join(' ')).sort().join('|');
  if (key(input.stored) === key(names)) return { verdict: 'KEEP_SAME' };
  return { verdict: 'CORRECT', names, document: best.document };
}

type Db = NodePgDatabase<typeof schema>;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
// A cache that holds nothing: the writes run inside the transaction and the real cache is dropped after commit.
const NO_CACHE = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async (): Promise<string[]> => [] } as Partial<Redis> as Redis;

interface Row {
  id: string;
  slug: string;
  stored: string[];
  owner: string | null;
  inWindow: boolean;
  receipts: Array<{ value: string; documentId: string; docType: string; filingDate: string | null; url: string | null; readAt: string | null }>;
}

const selectRows = (today: string, windowDays: number, onlyId?: string) => sql`
  SELECT i.id::text AS id, i.slug, i.lead_managers AS stored,
         (SELECT fs.source::text FROM field_sources fs
           WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.row_key = '' AND fs.field_name = 'leadManagers') AS owner,
         (i.close_date >= (${today}::date - ${windowDays}::int)) AS "inWindow",
         json_agg(json_build_object('value', r.value, 'documentId', d.id::text, 'docType', d.type::text,
                                    'filingDate', d.filing_date::text, 'url', d.url, 'readAt', d.extracted_at)) AS receipts
    FROM ipos i
    JOIN documents d ON d.ipo_id = i.id AND d.is_active IS NOT FALSE
    JOIN document_field_receipts r ON r.document_id = d.id AND r.table_name = 'ipos' AND r.row_key = ''
     AND r.field_name = 'leadManagers' AND r.source_text = 'TEXT' AND r.value IS NOT NULL
   WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.status IN ('CLOSED', 'LISTED')
     AND i.close_date < ${today}::date AND jsonb_typeof(i.lead_managers::jsonb) = 'array'
     ${onlyId ? sql`AND i.id = ${onlyId}::uuid` : sql``}
   GROUP BY i.id
   ORDER BY i.slug`;

const decideRow = (row: Row): LeadManagerCorrection =>
  decideDocumentLeadManagers({
    stored: row.stored,
    owner: row.owner,
    receipts: row.receipts.map((r) => ({ value: r.value, document: { documentId: r.documentId, docType: r.docType, filingDate: r.filingDate } })),
  });

export interface LeadManagerCorrectionResult {
  corrected: string[];
  /** Closed before the window: what the same rule would write. Reported only, never written here. */
  olderWouldCorrect: string[];
  /** The document names other firms than the row: not written, for a person to read. */
  differentFirm: string[];
  failed: string[];
}

export async function runDocumentLeadManagerCorrectionPass(deps: {
  db: Db;
  redis: Redis | null;
  /** IST calendar day, yyyy-mm-dd. */
  today: string;
  windowDays: number;
  caller: string;
  onError?: (slug: string, error: unknown) => void;
}): Promise<LeadManagerCorrectionResult> {
  const out: LeadManagerCorrectionResult = { corrected: [], olderWouldCorrect: [], differentFirm: [], failed: [] };
  const door = 'ipo-repository.update:merge';
  for (const row of rowsOf<Row>(await deps.db.execute(selectRows(deps.today, deps.windowDays)))) {
    const decision = decideRow(row);
    if (decision.verdict === 'KEEP_DIFFERENT_FIRM') out.differentFirm.push(row.slug);
    if (decision.verdict !== 'CORRECT') continue;
    if (!row.inWindow) {
      out.olderWouldCorrect.push(row.slug);
      continue;
    }
    try {
      const changed = await deps.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT 1 FROM ipos WHERE id = ${row.id}::uuid FOR UPDATE`);
        // Decided again under the row lock: another writer may have changed the value or its owner.
        const [cur] = rowsOf<Row>(await tx.execute(selectRows(deps.today, deps.windowDays, row.id)));
        const now = cur ? decideRow(cur) : null;
        if (!cur || now?.verdict !== 'CORRECT') return false;
        const receipt = cur.receipts.find((r) => r.documentId === now.document.documentId)!;
        const readAt = new Date(receipt.readAt ?? Date.now()); // app-clock-ok: the document's read time, a provenance note
        const { dropped } = await new IPORepository(tx, NO_CACHE).updateReportingHolds(row.id, { leadManagers: now.names } as never, {
          honourProtection: { source: deps.caller }, door, claim: webClaim('DRHP', receipt.url, readAt),
        });
        if (dropped.length > 0) throw new HeldByAdminError(row.id, dropped);
        const stamped = await new FieldSourcesRepository(tx, NO_CACHE).trackFieldUpdate({
          ipoId: row.id, tableName: 'ipos', fieldName: 'leadManagers', source: 'DRHP', confidence: 100,
          previousValue: JSON.stringify(cur.stored), previousSource: cur.owner as never, incomingValue: JSON.stringify(now.names),
          dataLineage: { method: 'DOCUMENT_LEAD_MANAGER_CORRECTION', docType: now.document.docType, documentId: now.document.documentId, door },
          updatedBy: deps.caller,
        });
        if (!stamped) throw new Error(`provenance row of ${row.slug} leadManagers was not written; nothing written`);
        return true;
      });
      if (!changed) continue;
      out.corrected.push(row.slug);
      if (deps.redis) {
        const repo = new IPORepository(deps.db, deps.redis);
        await Promise.all([repo.invalidateIpoCache(row.id, row.slug), deps.redis.del(getIntermediariesKey(row.id))]).catch((e) =>
          logger.warn({ slug: row.slug, error: e instanceof Error ? e.message : String(e) }, 'Lead manager correction: cache invalidation failed (non-fatal)')
        );
      }
    } catch (e) {
      if (e instanceof HeldByAdminError) continue;
      out.failed.push(row.slug);
      deps.onError?.(row.slug, e);
    }
  }
  return out;
}
