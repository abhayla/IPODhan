/**
 * Item 9 — a stored corrigendum becomes admin-reviewed SUGGESTIONS (OD-90, spec section 2.5.5 as
 * amended, F-163). Nothing here writes a field on its own: `recordCorrigendumSuggestions` only
 * inserts rows into the admin conflicts queue (`data_conflicts`, OD-61/OD-63), and the field is
 * written only by `acceptCorrigendumSuggestion`, which the admin's resolve action calls.
 *
 * Why suggestions and not an automatic write (F-163): three real corrigenda (Rays of Belief,
 * Skyways, Hy-Tech) use three unrelated phrasings and only one changes a field a document may
 * write. So the rule set below is SMALL and explicit, and any correction sentence it cannot map
 * still reaches the admin as `field = unknown` with its quote.
 */
import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema';
import { dataConflicts, fieldSources, financialData, ipoDetails, ipos, ipoValuation } from '../db/schema';
import { noticeFigures, type NoticeFigure } from './corrigendum-figures';
import { writeAdminFieldValue, type AdminFieldWriteResult } from './admin-field-write';

type Db = NodePgDatabase<typeof schema>;

/** One page of a corrigendum, as the reader produced it. `ocr` marks a page read by OCR (section 2.2.1). */
export interface CorrigendumPage {
  page: number;
  text: string;
  ocr: boolean;
  confidence?: number | null;
}

export const UNKNOWN_FIELD = 'unknown';
export const CORRIGENDUM_ORIGIN = 'CORRIGENDUM';
export const CORRIGENDUM_ACCEPTED = 'CORRIGENDUM_ACCEPTED';
export const CORRIGENDUM_DISMISSED = 'CORRIGENDUM_DISMISSED';

/**
 * §9.2 item 9 (OD-102, OD-66): a document read AFTER an admin save printed a different value for
 * the admin-held field. Same row shape as a corrigendum suggestion (document_id set, value1 = the
 * admin value under source ADMIN, value2 = the document's value), so the queue, the item 16
 * `newer-document-disagrees` alert and this file's accept / dismiss all apply unchanged. The row's
 * table / row key / field are the held field's own; `evidence.origin` marks it.
 */
export const NEWER_DOCUMENT_ORIGIN = 'NEWER_DOCUMENT';

/**
 * §9.2 item 25: one suggestion per (document, field, row), ever. The key has no value in it, so a
 * dismissed suggestion never returns for the same document, and a different document gets its own.
 */
export function newerDocumentSuggestionKey(documentId: string, tableName: string, rowKey: string, fieldName: string): string {
  return createHash('sha256').update(`${NEWER_DOCUMENT_ORIGIN}|${documentId}|${tableName}|${rowKey}|${fieldName}`).digest('hex');
}

/** True for an item 41 row (OD-161: a document's own-record value listed against a website value). */
export function isDocumentOwnRecordListing(row: { evidence?: unknown } | null | undefined): boolean {
  const e = row?.evidence as { rule?: unknown } | null | undefined;
  return !!e && e.rule === 'OD-161';
}

/** True for an OD-161 listing whose document value FAILED the field's checks (evidence.reasonCode FAILED_VALIDATION). */
export function isFailedValidationListing(row: { evidence?: unknown } | null | undefined): boolean {
  const e = row?.evidence as { reasonCode?: unknown } | null | undefined;
  return isDocumentOwnRecordListing(row) && !!e && e.reasonCode === 'FAILED_VALIDATION';
}

/** True for an item 9 row (evidence.origin NEWER_DOCUMENT). */
export function isNewerDocumentSuggestion(row: { evidence?: unknown } | null | undefined): boolean {
  const e = row?.evidence as { origin?: unknown } | null | undefined;
  return !!e && e.origin === NEWER_DOCUMENT_ORIGIN;
}

/** Where each mappable field lives, and whether it is exchange-owned (E-1, section 1.2.1). */
export const CORRIGENDUM_FIELD_TARGETS: Record<string, { table: 'ipos' | 'ipo_details'; exchangeOwned: boolean }> = {
  designatedExchange: { table: 'ipo_details', exchangeOwned: false },
  openDate: { table: 'ipos', exchangeOwned: true },
  closeDate: { table: 'ipos', exchangeOwned: true },
};

export interface ParsedSuggestion {
  fieldName: string; // camelCase field, or UNKNOWN_FIELD
  tableName: string;
  proposedValue: string | null;
  statedOldValue: string | null;
  quote: string;
  page: number;
  ocr: boolean;
  ocrConfidence: number | null;
}

const QUOTE_CH = `["“”'‘’]?`;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAY = '(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\\s*)?';
const DATE = `${DAY}([A-Z][a-z]+\\s*\\d{1,2}[.,]?\\s*\\d{4})`;

// Rule 1 (Rays of Belief, text layer): "<Designated Stock Exchange> ... should be read as "NSE" instead of "BSE"".
const DESIGNATED_EXCHANGE = new RegExp(
  `Designated\\s+Stock\\s+Exchange[\\s\\S]{0,160}?read\\s+as\\s+${QUOTE_CH}(NSE|BSE)${QUOTE_CH}\\s+instead\\s+of\\s+${QUOTE_CH}(NSE|BSE)${QUOTE_CH}`,
  'gi'
);
// Rule 2 (Skyways, OCR): "... updated from Wednesday, August 26, 2026 to Thursday, August 27, 2026".
const DATE_CHANGE = new RegExp(`(?:updated|revised|changed|extended|modified)\\s+from\\s+${DATE}\\s+to\\s+${DATE}`, 'gi');
const CLOSE_LABEL = /(?:Issue|Bid|Offer)(?:\s*\/\s*(?:Issue|Bid|Offer))?\s+(?:clos\w*)/gi;
const OPEN_LABEL = /(?:Issue|Bid|Offer)(?:\s*\/\s*(?:Issue|Bid|Offer))?\s+(?:open\w*)/gi;
// A correction sentence no rule maps still reaches the admin (field = unknown).
const CORRECTION_CUE = /should\s+be\s+read\s+as|instead\s+of|(?:updated|revised)\s+from\s+\S+/gi;

function normalise(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** "August 27, 2026" -> "2026-08-27"; null when it is not a real calendar date. */
export function parseLongDate(s: string): string | null {
  const m = /^([A-Za-z]+)\s*(\d{1,2})[.,]?\s*(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  const day = Number(m[2]);
  const year = Number(m[3]);
  const d = new Date(Date.UTC(year, month, day));
  if (d.getUTCMonth() !== month || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

/** Start of the sentence containing `idx`: just after the previous ". " (or "1. " list marker). */
function sentenceStart(text: string, idx: number, maxBack = 300): number {
  const from = Math.max(0, idx - maxBack);
  const window = text.slice(from, idx);
  const re = /[.;:]\s+/g;
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(window)) !== null) last = m.index + m[0].length;
  return last >= 0 ? from + last : from;
}

/**
 * Pure: turn the pages of one corrigendum into suggestions. Deterministic, no I/O.
 */
export function parseCorrigendumSuggestions(pages: CorrigendumPage[]): ParsedSuggestion[] {
  const out: ParsedSuggestion[] = [];
  for (const p of pages) {
    const text = normalise(p.text ?? '');
    if (!text) continue;
    const covered: Array<[number, number]> = [];
    const base = { page: p.page, ocr: p.ocr, ocrConfidence: p.ocr ? p.confidence ?? null : null };

    for (const m of text.matchAll(DESIGNATED_EXCHANGE)) {
      const start = sentenceStart(text, m.index!);
      const end = m.index! + m[0].length;
      covered.push([start, end]);
      out.push({
        ...base,
        fieldName: 'designatedExchange',
        tableName: 'ipo_details',
        proposedValue: m[1].toUpperCase(),
        statedOldValue: m[2].toUpperCase(),
        quote: text.slice(start, end),
      });
    }

    for (const m of text.matchAll(DATE_CHANGE)) {
      const oldIso = parseLongDate(m[1]);
      const newIso = parseLongDate(m[2]);
      const lookFrom = Math.max(0, m.index! - 220);
      const before = text.slice(lookFrom, m.index!);
      const lastOf = (re: RegExp): number => {
        let at = -1;
        for (const x of before.matchAll(re)) at = x.index!;
        return at;
      };
      const closeAt = lastOf(CLOSE_LABEL);
      const openAt = lastOf(OPEN_LABEL);
      let fieldName = UNKNOWN_FIELD;
      let labelAt = -1;
      if (closeAt >= 0 && closeAt >= openAt) {
        fieldName = 'closeDate';
        labelAt = closeAt;
      } else if (openAt >= 0) {
        fieldName = 'openDate';
        labelAt = openAt;
      }
      const start = labelAt >= 0 ? lookFrom + labelAt : sentenceStart(text, m.index!);
      const end = m.index! + m[0].length;
      covered.push([start, end]);
      out.push({
        ...base,
        fieldName: newIso ? fieldName : UNKNOWN_FIELD,
        tableName: fieldName === UNKNOWN_FIELD ? 'ipos' : CORRIGENDUM_FIELD_TARGETS[fieldName].table,
        proposedValue: newIso,
        statedOldValue: oldIso,
        quote: text.slice(start, end),
      });
    }

    for (const m of text.matchAll(CORRECTION_CUE)) {
      const at = m.index!;
      if (covered.some(([s, e]) => at >= s && at < e)) continue;
      const start = sentenceStart(text, at);
      const dot = text.indexOf('. ', at);
      const end = Math.min(dot >= 0 ? dot + 1 : text.length, at + 300);
      covered.push([start, end]);
      out.push({
        ...base,
        fieldName: UNKNOWN_FIELD,
        tableName: 'ipos',
        proposedValue: null,
        statedOldValue: null,
        quote: text.slice(start, end),
      });
    }
  }
  return out;
}

export function suggestionKey(documentId: string, fieldName: string, quote: string): string {
  return createHash('sha256').update(`${documentId}|${fieldName}|${quote}`).digest('hex');
}

async function readStored(
  db: Db,
  ipoId: string,
  tableName: string,
  fieldName: string
): Promise<{ value: string | null; source: string | null }> {
  let value: string | null = null;
  if (tableName === 'ipo_details' && fieldName === 'designatedExchange') {
    const r = await db.select({ v: ipoDetails.designatedExchange }).from(ipoDetails).where(eq(ipoDetails.ipoId, ipoId)).limit(1);
    value = r[0]?.v ?? null;
  } else if (tableName === 'ipos' && (fieldName === 'closeDate' || fieldName === 'openDate')) {
    const col = fieldName === 'closeDate' ? ipos.closeDate : ipos.openDate;
    const r = await db.select({ v: col }).from(ipos).where(eq(ipos.id, ipoId)).limit(1);
    value = r[0]?.v == null ? null : String(r[0].v);
  }
  const src = await db
    .select({ s: fieldSources.source })
    .from(fieldSources)
    .where(and(eq(fieldSources.ipoId, ipoId), eq(fieldSources.tableName, tableName), eq(fieldSources.rowKey, ''), eq(fieldSources.fieldName, fieldName)))
    .limit(1);
  return { value, source: src[0]?.s ?? null };
}

export interface RecordResult {
  parsed: number;
  inserted: number;
  duplicates: number;
  ids: string[];
}

/** OD-339: a share figure read from a notice, listed beside ours. Only an admin writes it. */
export const NOTICE_FIGURE_RULE = 'OD-339';

export function isNoticeFigure(row: { evidence?: unknown } | null | undefined): boolean {
  const e = row?.evidence as { rule?: unknown } | null | undefined;
  return !!e && e.rule === NOTICE_FIGURE_RULE;
}

/** Sentences no rule maps are one item per notice. */
export function noticeItems(parsed: ParsedSuggestion[]): ParsedSuggestion[] {
  const mapped = parsed.filter((s) => s.fieldName !== UNKNOWN_FIELD);
  const unknown = parsed.filter((s) => s.fieldName === UNKNOWN_FIELD);
  if (unknown.length === 0) return mapped;
  return [...mapped, { ...unknown[0], quote: unknown.map((s) => s.quote).join(' | ').slice(0, 2000) }];
}

/** Every notice has at least one item: none opens when we hold no row for its figure, or already show it. */
async function ensureNoticeItem(
  db: Db,
  args: { ipoId: string; documentId: string; pages: CorrigendumPage[] },
  result: RecordResult
): Promise<void> {
  const [existing] = await db.select({ id: dataConflicts.id }).from(dataConflicts).where(eq(dataConflicts.documentId, args.documentId)).limit(1);
  if (existing) return;
  const page = args.pages[0];
  const rows = await db
    .insert(dataConflicts)
    .values({
      ipoId: args.ipoId,
      tableName: 'ipos',
      rowKey: '',
      fieldName: UNKNOWN_FIELD,
      source1: 'DRHP',
      value1: null,
      source2: 'DRHP',
      value2: null,
      severity: 'WARNING',
      documentId: args.documentId,
      suggestionKey: suggestionKey(args.documentId, UNKNOWN_FIELD, 'whole notice'),
      evidence: { origin: CORRIGENDUM_ORIGIN, rule: NOTICE_FIGURE_RULE, quote: normalise(page?.text ?? '').slice(0, 2000), page: page?.page ?? 1 },
    })
    .onConflictDoNothing({ target: dataConflicts.suggestionKey })
    .returning({ id: dataConflicts.id });
  if (rows.length > 0) {
    result.inserted++;
    result.ids.push(rows[0].id);
  }
}

/** A notice prints lakhs or millions; net worth may be stored in crore. The old figure shows which. */
function inStoredUnit(figure: NoticeFigure, stored: number | null): string | null {
  if (figure.printed === null || figure.fieldName !== 'netWorth') return figure.printed;
  const scale = [1, 0.1, 0.01].find((s) => stored !== null && Math.abs(Number(figure.statedOld) * s - stored) < 0.006);
  return scale === undefined ? null : (Number(figure.printed) * scale).toFixed(2);
}

async function figureRows(db: Db, ipoId: string, f: NoticeFigure): Promise<Array<{ rowKey: string; stored: string | null }>> {
  const table = { ipo_details: ipoDetails, financial_data: financialData, ipo_valuation: ipoValuation }[f.tableName];
  const column = (table as unknown as Record<string, never>)[f.fieldName];
  const rows = (await db
    .select({ value: column, ...(f.tableName === 'ipo_valuation' && { key: ipoValuation.pricingEvent }) })
    .from(table as never)
    .where(eq((table as typeof ipoDetails).ipoId, ipoId))) as Array<{ value: unknown; key?: string }>;
  return rows.map((r) => ({ rowKey: r.key ?? '', stored: r.value == null ? null : String(r.value) }));
}

async function recordNoticeFigures(
  db: Db,
  args: { ipoId: string; documentId: string },
  figures: NoticeFigure[],
  result: RecordResult
): Promise<void> {
  for (const f of figures) {
    for (const row of await figureRows(db, args.ipoId, f)) {
      const stored = row.stored === null ? null : Number(row.stored);
      const value = inStoredUnit(f, stored);
      // We already show what the notice prints: nothing to settle.
      if (value !== null && stored !== null && Math.abs(Number(value) - stored) < 0.005) continue;
      const rows = await db
        .insert(dataConflicts)
        .values({
          ipoId: args.ipoId,
          tableName: f.tableName,
          rowKey: row.rowKey,
          fieldName: f.fieldName,
          source1: 'DRHP',
          value1: row.stored,
          source2: 'DRHP',
          value2: value,
          severity: 'WARNING',
          documentId: args.documentId,
          suggestionKey: suggestionKey(args.documentId, `${f.tableName}.${row.rowKey}.${f.fieldName}`, f.printed ?? 'unread'),
          evidence: {
            origin: CORRIGENDUM_ORIGIN,
            rule: NOTICE_FIGURE_RULE,
            quote: f.quote,
            page: f.page,
            printed: f.printed,
            statedOldValue: f.statedOld,
            partsAddUp: f.partsAddUp,
          },
        })
        .onConflictDoNothing({ target: dataConflicts.suggestionKey })
        .returning({ id: dataConflicts.id });
      if (rows.length > 0) {
        result.inserted++;
        result.ids.push(rows[0].id);
      } else {
        result.duplicates++;
      }
    }
  }
}

/**
 * Record one suggestion row per parsed correction. Idempotent per (document, field, quote): the
 * second run of the same document inserts nothing (unique suggestion_key, ON CONFLICT DO NOTHING).
 * NEVER writes the field itself.
 */
export async function recordCorrigendumSuggestions(
  db: Db,
  args: { ipoId: string; documentId: string; pages: CorrigendumPage[] }
): Promise<RecordResult> {
  const figures = noticeFigures(args.pages);
  const parsed = noticeItems(parseCorrigendumSuggestions(args.pages));
  const result: RecordResult = { parsed: parsed.length, inserted: 0, duplicates: 0, ids: [] };
  for (const s of parsed) {
    const target = CORRIGENDUM_FIELD_TARGETS[s.fieldName];
    const stored = target ? await readStored(db, args.ipoId, s.tableName, s.fieldName) : { value: null, source: null };
    const exchangeOwned = target?.exchangeOwned ?? false;
    const rows = await db
      .insert(dataConflicts)
      .values({
        ipoId: args.ipoId,
        tableName: s.tableName,
        rowKey: '',
        fieldName: s.fieldName,
        // source1/value1 = what is stored now. `source1` is NOT NULL in the conflicts table; when
        // nothing recorded a source for the stored value, 'DRHP' (the document label) stands in
        // and evidence.storedSource says null — the admin sees the truth in the evidence.
        source1: (stored.source ?? 'DRHP') as never,
        value1: stored.value,
        source2: 'DRHP',
        value2: s.proposedValue,
        severity: 'WARNING',
        resolutionReason: null,
        documentId: args.documentId,
        suggestionKey: suggestionKey(args.documentId, s.fieldName, s.quote),
        evidence: {
          origin: CORRIGENDUM_ORIGIN,
          quote: s.quote,
          page: s.page,
          ocr: s.ocr,
          ocrConfidence: s.ocrConfidence,
          statedOldValue: s.statedOldValue,
          storedSource: stored.source,
          exchangeOwned,
          // E-1: for an exchange-owned field the stored value IS the exchange value; shown beside
          // the suggestion so the admin decides against it, never blind.
          exchangeValue: exchangeOwned ? stored.value : null,
        },
      })
      .onConflictDoNothing({ target: dataConflicts.suggestionKey })
      .returning({ id: dataConflicts.id });
    if (rows.length > 0) {
      result.inserted++;
      result.ids.push(rows[0].id);
    } else {
      result.duplicates++;
    }
  }
  await recordNoticeFigures(db, args, figures, result);
  await ensureNoticeItem(db, args, result);
  return result;
}

export interface SuggestionDecision {
  ok: boolean;
  conflictId: string;
  fieldName?: string;
  appliedValue?: string | null;
  error?: string;
  /** Set when the shared admin write refused (INVALID / NOT_FOUND / CONFLICT). */
  writeResult?: AdminFieldWriteResult;
}

async function loadOpenSuggestion(db: Db, conflictId: string) {
  const rows = await db
    .select()
    .from(dataConflicts)
    .where(and(eq(dataConflicts.id, conflictId), isNull(dataConflicts.resolvedAt)))
    .limit(1);
  const row = rows[0];
  if (!row || !row.documentId) return null;
  return row;
}

// One definition (packages/shared/src/utils/conflict-reasons.ts), re-exported for existing callers.
export { isCorrigendumSuggestion } from '../utils/conflict-reasons';

/**
 * The admin ACCEPTS a suggestion: the proposed value is written as an ADMIN value (field_sources
 * source ADMIN, field protection on — ADMIN outranks every source and holds, OD-90), and the row
 * is closed. One transaction.
 */
export async function acceptCorrigendumSuggestion(
  db: Db,
  conflictId: string,
  adminName: string,
  note: string | undefined,
  /** §9.2 item 20: the field's version token when the admin opened the queue row. Never read here. */
  expectedVersion: string,
  /** OD-104/OD-113: the accepting admin's account id, stored with the write. */
  adminId: string
): Promise<SuggestionDecision> {
  const row = await loadOpenSuggestion(db, conflictId);
  if (!row) return { ok: false, conflictId, error: 'not an open corrigendum suggestion' };
  // Item 9: the suggestion names its own held field (any table, any row); a corrigendum maps to
  // the three fields CORRIGENDUM_FIELD_TARGETS knows.
  // Item 41 (OD-161) listings name their own field too, on any table, so they take the same branch.
  const newerDocument = isNewerDocumentSuggestion(row) || isDocumentOwnRecordListing(row) || isNoticeFigure(row);
  const target = newerDocument ? { table: row.tableName, exchangeOwned: false } : CORRIGENDUM_FIELD_TARGETS[row.fieldName];
  if (!target || row.value2 == null) {
    return { ok: false, conflictId, fieldName: row.fieldName, error: 'suggestion names no writable field; dismiss it or edit the field by hand' };
  }
  const value = row.value2;
  // OD-108 (round 3 fix): a document value that FAILED the field's checks is saved only through the CHECKED
  // (typed) path and only with a written reason (the accept note). KEPT / REPLACED rows and corrigendum rows
  // are an admin picking a source's stored value (section 9) and keep the storedPick path.
  const failedValidation = isFailedValidationListing(row);
  if (failedValidation && !note?.trim()) {
    return {
      ok: false,
      conflictId,
      fieldName: row.fieldName,
      error: 'INVALID: this document value failed the field check; accepting it needs a written reason in the note (OD-108). Nothing was written.',
    };
  }
  const alreadyDecided = new Error('corrigendum suggestion already decided');
  let refused: AdminFieldWriteResult | null = null;
  try {
    await db.transaction(async (tx) => {
      const t = tx as unknown as Db;
      // Claim the row FIRST, re-checking it is still open: a second concurrent accept blocks on this
      // row lock, re-evaluates `resolved_at IS NULL` after the first commits, claims nothing, and
      // rolls back before writing any field (PR #989 review, MINOR 5).
      const claimed = await t
        .update(dataConflicts)
        .set({
          resolvedSource: 'ADMIN',
          resolutionReason: CORRIGENDUM_ACCEPTED,
          resolvedBy: adminName,
          resolvedAt: sql`now()`,
          adminNote: note ?? null,
        })
        .where(and(eq(dataConflicts.id, conflictId), isNull(dataConflicts.resolvedAt)))
        .returning({ id: dataConflicts.id });
      if (claimed.length === 0) throw alreadyDecided;
      // §9.2 item 11: an accept is an admin PICK of the document's value. It goes through the ONE
      // admin write (row lock, version check, value, ADMIN provenance merged into data_lineage,
      // protection, audit row) inside this transaction, so the claim and the write commit together.
      const write = await writeAdminFieldValue(t, {
        ipoId: row.ipoId,
        tableName: target.table,
        ...(newerDocument && row.rowKey ? { row: { rowKey: row.rowKey } } : {}),
        fieldName: row.fieldName,
        // The document's value from the suggestion's own stored row, never from the request.
        ...(failedValidation
          ? {
              value,
              mode: { kind: 'typed' as const, sourceNote: `document ${row.documentId} (OD-161 value that failed its check, accepted with a written reason)` },
              overrideReason: note,
            }
          : { mode: { kind: 'storedPick' as const, sourceLabel: 'DOC', readDate: null, value } }),
        expectedVersion,
        actor: { name: adminName, adminId },
        entryPoint: 'corrigendum-accept',
        detail: {
          method: newerDocument ? 'ADMIN_NEWER_DOCUMENT_ACCEPT' : 'ADMIN_CORRIGENDUM_ACCEPT',
          documentId: row.documentId,
          conflictId,
          note: note ?? null,
        },
      });
      if (write.kind !== 'OK') {
        refused = write;
        throw alreadyDecided;
      }
    });
  } catch (error) {
    if (refused) {
      const r = refused as AdminFieldWriteResult;
      return {
        ok: false,
        conflictId,
        fieldName: row.fieldName,
        error: r.kind === 'CONFLICT' ? 'CONFLICT: the field changed after the queue was opened' : `${r.kind}: ${(r as { reason: string }).reason}`,
        writeResult: r,
      };
    }
    if (error === alreadyDecided) {
      return { ok: false, conflictId, fieldName: row.fieldName, error: 'not an open corrigendum suggestion' };
    }
    throw error;
  }
  return { ok: true, conflictId, fieldName: row.fieldName, appliedValue: value };
}

/** The admin DISMISSES a suggestion: the row is closed and NOTHING else is written. */
export async function dismissCorrigendumSuggestion(
  db: Db,
  conflictId: string,
  adminName: string,
  note?: string
): Promise<SuggestionDecision> {
  const row = await loadOpenSuggestion(db, conflictId);
  if (!row) return { ok: false, conflictId, error: 'not an open corrigendum suggestion' };
  const claimed = await db
    .update(dataConflicts)
    .set({
      resolvedSource: row.source1,
      resolutionReason: CORRIGENDUM_DISMISSED,
      resolvedBy: adminName,
      resolvedAt: sql`now()`,
      adminNote: note ?? null,
    })
    // Re-check it is still open: a dismiss racing an accept must not overwrite the accept.
    .where(and(eq(dataConflicts.id, conflictId), isNull(dataConflicts.resolvedAt)))
    .returning({ id: dataConflicts.id });
  if (claimed.length === 0) return { ok: false, conflictId, fieldName: row.fieldName, error: 'not an open corrigendum suggestion' };
  return { ok: true, conflictId, fieldName: row.fieldName, appliedValue: null };
}
