/**
 * A final offer document (RHP, prospectus) refused a value: a draft's value already stored in that
 * column goes too, so the page does not keep showing it (spec §1 document type order, OD-30, OD-281).
 *
 * Cleared only when the column's own record says the value came from the draft, or from the refused
 * document itself. Kept, and logged, when an admin or an exchange holds or confirms it, when another
 * document supplied it, or when no record says where it came from.
 */
import { sql } from 'drizzle-orm';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { clearIpoColumnsForRereadAnswer } from './data-persister.js';
import { FILING_CLEARABLE_COLUMNS } from './filing-clearable-columns.js';
import { refusedByFinalDocument } from './final-document-refusals.js';
import { nameFieldRefusal } from '@ipodhan/shared/utils/name-check';
import { isOlderReadOfSameDocument, type RereadExecutor } from './reread-answer-clear.js';
import logger from '../utils/logger.js';

type Table = 'ipos' | 'ipo_details' | 'financial_data';
const TABLES: ReadonlySet<string> = new Set<Table>(['ipos', 'ipo_details', 'financial_data']);

/** Columns a refusal can name that no single extractor field writes. */
const COMBINED_SQL_COLUMNS: Readonly<Record<string, string>> = {
  'ipos.issueSize': 'issue_size',
  'ipos.companyWebsite': 'company_website',
  'ipo_details.ofsIssue': 'ofs_issue',
  'ipo_details.issueType': 'issue_type',
  'ipo_details.allocationPct': 'allocation_pct',
  'ipo_details.bidWindows': 'bid_windows',
};

/** Read per call: the map's SQL names come from the schema, which is not read at import time. */
const oneToOne = (id: string) => FILING_CLEARABLE_COLUMNS.find((c) => `${c.tableName}.${c.column}` === id);

/** Refusals that say only "what was read is not a name": nothing is learnt about a stored value that is one. */
const NAME_SHAPE_RULES: ReadonlySet<string> = new Set(['DOC_HOLD:LEAD_MANAGER_NAMES', 'DOC_HOLD:REGISTRAR_NAME', 'DOC_HOLD:OFFICER_NAME']);

const EXCHANGES: ReadonlySet<string> = new Set(['NSE', 'BSE']);

interface Provenance {
  source: string | null;
  data_lineage: unknown;
  witnesses: unknown;
}

const lineageOf = (p: Provenance) => (p.data_lineage ?? {}) as { docType?: unknown; documentId?: unknown };

export const comparable = (v: unknown): string => {
  const text = typeof v === 'string' ? v.trim() : JSON.stringify(v);
  const n = Number(text);
  return text !== '' && Number.isFinite(n) ? String(n) : String(text).toLowerCase();
};

const exchangeConfirms = (witnesses: unknown, stored: unknown): boolean =>
  Array.isArray(witnesses) &&
  witnesses.some((w: { source?: unknown; value?: unknown }) => EXCHANGES.has(String(w?.source)) && comparable(w?.value) === comparable(stored));

/** Why the stored value stays, or null when it may be cleared. */
export function keepReason(p: Provenance | undefined, stored: unknown, refusingDocumentId: string | null): string | null {
  if (!p) return 'no record of where the value came from';
  if (p.source !== 'DRHP') return `written by ${p.source}`;
  const { docType, documentId } = lineageOf(p);
  const fromRefused = refusingDocumentId !== null && documentId === refusingDocumentId;
  if (docType !== 'DRHP' && !fromRefused) return 'another document supplied it';
  return exchangeConfirms(p.witnesses, stored) ? 'an exchange stated the same value' : null;
}

interface ClearInput {
  ipoId: string;
  documentId: string | null;
  written: ReadonlySet<string>;
  extractorVersion?: string | null;
  /** `table.column` this read itself refused (never a failed check run or an empty read). */
  refusedNow?: ReadonlySet<string>;
  /**
   * `table.column` this read refused for any reason. A refusal left open by ANOTHER document is not this
   * document's: re-reading the document that wrote the value must not clear it (D15, spec pending item 9).
   */
  refusedByThisRead?: ReadonlySet<string>;
}

/** OD-345: a newer reader refuses, in this read, the split an older read of this same document wrote: a misread. */
const newerReadRefusesItsOwn = (p: Provenance | undefined, id: string, input: ClearInput): boolean =>
  p !== undefined &&
  input.refusedNow?.has(id) === true &&
  isOlderReadOfSameDocument(
    { source: p.source, dataLineage: p.data_lineage },
    { documentId: input.documentId, sourceSha: null, extractorVersion: input.extractorVersion ?? null }
  );

export interface FinalRefusalClearResult {
  cleared: string[];
  kept: Array<{ field: string; why: string }>;
}

export async function clearDraftValuesFinalRefused(
  db: RereadExecutor,
  input: ClearInput
): Promise<FinalRefusalClearResult> {
  const result: FinalRefusalClearResult = { cleared: [], kept: [] };
  await db.transaction(async (tx) => {
    const open = (
      await tx.execute(sql`
        SELECT table_name, field_name, rule_id, cause FROM field_extraction_failures
         WHERE ipo_id = ${input.ipoId}::uuid AND resolved_at IS NULL`)
    ).rows as Array<{ table_name: string; field_name: string; rule_id: string; cause: string | null }>;
    const refused = refusedByFinalDocument(
      open.map((r) => ({ tableName: r.table_name, fieldName: r.field_name, ruleId: r.rule_id, cause: r.cause }))
    );
    const otherRefusals = refusedByFinalDocument(
      open
        .filter((r) => !NAME_SHAPE_RULES.has(r.rule_id))
        .map((r) => ({ tableName: r.table_name, fieldName: r.field_name, ruleId: r.rule_id, cause: r.cause }))
    );
    await clearColumns(tx, input, refused, result, {
      keep: (prov, stored, id) =>
        // Ruling W6 / D15: a garbled name list never blanks a good one.
        !otherRefusals.has(id) && nameFieldRefusal(id.split('.')[0], id.split('.')[1], stored) === null
          ? 'a misread name does not clear a stored one'
          :
        // OD-345: a refused or ambiguous read proves nothing against a split from another read
        // (Ecofuel's 50/15/35, set by corrigendum); only a clear split replaces that one.
        id === 'ipo_details.allocationPct' && !newerReadRefusesItsOwn(prov, id, input)
          ? 'a split is replaced only by a clear split'
          : keepReason(prov, stored, input.refusedByThisRead?.has(id) === false ? null : input.documentId),
      cause: 'the final document was refused this value; the value a draft or an earlier read stored is cleared',
    });
  });
  logResult(input.ipoId, result, '[final-refusal-clear] stored values of fields the final document was refused');
  return result;
}

/**
 * A document that was read again and now refuses its About paragraph as risk or legal text takes back the
 * About it wrote earlier. Only that document's own text goes: an About another document supplied, or an
 * admin or an exchange holds or confirms, stays.
 */
export async function clearOwnRefusedAbout(
  db: RereadExecutor,
  input: { ipoId: string; documentId: string | null; written: ReadonlySet<string> }
): Promise<FinalRefusalClearResult> {
  const result: FinalRefusalClearResult = { cleared: [], kept: [] };
  if (input.documentId === null) return result;
  await db.transaction(async (tx) => {
    await clearColumns(tx, input, new Set(['ipos.companyDescription', 'ipo_details.companyDescription']), result, {
      keep: (prov, stored) =>
        lineageOf(prov ?? { source: null, data_lineage: null, witnesses: null }).documentId === input.documentId
          ? keepReason(prov, stored, input.documentId)
          : 'another document supplied it',
      cause: 'the document that wrote this text now reads it as risk text; it is cleared',
    });
  });
  logResult(input.ipoId, result, '[final-refusal-clear] About text its own document now refuses');
  return result;
}

function logResult(ipoId: string, result: FinalRefusalClearResult, message: string): void {
  if (result.cleared.length > 0 || result.kept.length > 0) logger.info({ ipoId, ...result }, message);
}

async function clearColumns(
  tx: Parameters<Parameters<RereadExecutor['transaction']>[0]>[0],
  input: { ipoId: string; documentId: string | null; written: ReadonlySet<string> },
  ids: ReadonlySet<string>,
  result: FinalRefusalClearResult,
  rule: { keep: (prov: Provenance | undefined, stored: unknown, id: string) => string | null; cause: string }
): Promise<void> {
  for (const id of [...ids].sort()) {
    const [table, column] = id.split('.') as [Table, string];
    const sqlColumn = oneToOne(id)?.sqlColumn ?? COMBINED_SQL_COLUMNS[id];
    if (!sqlColumn || !TABLES.has(table) || input.written.has(id)) continue;
    const hold = (await lockAndReadFieldHolds(tx, [input.ipoId], protectionTableName(table, ''))).get(input.ipoId);
    if (!hold) return;
    const key = table === 'ipos' ? sql`id` : sql`ipo_id`;
    const [row] = (
      await tx.execute(sql`
        SELECT ${sql.identifier(sqlColumn)} AS v FROM ${sql.identifier(table)} WHERE ${key} = ${input.ipoId}::uuid LIMIT 1`)
    ).rows as Array<{ v: unknown }>;
    if (row?.v === null || row?.v === undefined) continue;
    const [prov] = (
      await tx.execute(sql`
        SELECT source, data_lineage, witnesses FROM field_sources
         WHERE ipo_id = ${input.ipoId}::uuid AND table_name = ${table} AND row_key = '' AND field_name = ${column}
         LIMIT 1`)
    ).rows as unknown as Provenance[];
    const why =
      hold.hidden || hold.protectedFields.has(column) || (table === 'ipos' && hold.writeBlocked)
        ? 'held by an admin'
        : rule.keep(prov, row.v, id);
    if (why) {
      result.kept.push({ field: id, why });
      continue;
    }
    if (table === 'ipos' && oneToOne(id)) {
      await clearIpoColumnsForRereadAnswer(tx, input.ipoId, [column]);
    } else {
      await tx.execute(sql`
        UPDATE ${sql.identifier(table)} SET ${sql.identifier(sqlColumn)} = NULL${table === 'financial_data' ? sql`` : sql`, updated_at = now()`}
         WHERE ${key} = ${input.ipoId}::uuid`);
    }
    const { cause } = rule;
    await tx.execute(sql`
      WITH gone AS (
        DELETE FROM field_sources
         WHERE ipo_id = ${input.ipoId}::uuid AND table_name = ${table} AND row_key = '' AND field_name = ${column}
        RETURNING *)
      INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
      SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
    const from = lineageOf(prov!).documentId;
    if (typeof from === 'string') {
      await tx.execute(sql`
        UPDATE ipo_field_plan SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
         WHERE ipo_id = ${input.ipoId}::uuid AND table_name = ${table} AND row_key = '' AND field_name = ${sqlColumn}
           AND state = 'SUPPLIED' AND chosen_document_id = ${from}::uuid`);
    }
    result.cleared.push(id);
  }
}
