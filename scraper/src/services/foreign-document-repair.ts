/**
 * Repair of rows already written from another IPO's document (OD-177; class
 * `document-of-another-ipo-read-onto-this-ipo`).
 *
 * The guard in `persistFilingExtraction` stops NEW reads. A document read before the guard left
 * three things behind on the wrong IPO: the values it wrote, its receipts (which the field plan
 * walk still trusts) and the document row itself. This module finds such documents with the same
 * rule the guard uses and, for each, in ONE transaction that first takes the ipos row lock every
 * writer takes:
 *   1. clears every value whose CURRENT provenance is a document write (source DRHP) naming this
 *      document, the way a re-read refusal clears a value (reread-answer-clear.ts): reason row,
 *      provenance retired to field_sources_retired, the plan row reopened so the next source is asked;
 *   2. deletes the document's receipts;
 *   3. marks the document inactive. A later discovery of the same URL can re-activate the row; a
 *      re-read is then refused by the guard, and with no receipts the walk has nothing to answer from.
 * Kept, and named in the result: an admin-held value, a hidden or scraper-locked row; a value a later
 * source wrote (the lineage can still name the document, the source no longer is DRHP); a value one
 * of this IPO's OTHER documents also printed (an identical later value never re-stamps provenance,
 * OD-73, so the value is the IPO's own).
 * ipos.issueSize and the other financial_data columns (per-FY series, ratios) are cleared when the stored value is
 * exactly what this document printed; otherwise they and the listing-sentence columns are recorded as residue.
 * Table rows (promoters, peers, statements, valuation and the rest) are cleared by foreign-document-table-clear.ts.
 * The daily run calls this through scheduler/jobs/foreign-document-job.ts (W11-01), one step at a time inside the wake.
 * Run the manual tool outside the scraper's wake: a writer that stores its provenance row in a later transaction
 * than its value could otherwise be read half-way (the same exposure clearRereadAnswers has).
 */
import { sql } from 'drizzle-orm';
import { cinRegistration } from '@ipodhan/shared/utils/cin';
import { lockAndReadFieldHolds, protectionTableName } from '@ipodhan/shared/services/field-hold';
import { clearForeignDocumentIssueSize, clearIpoColumnsForRereadAnswer } from './data-persister.js';
import { getTableColumns } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { FILING_CLEARABLE_COLUMNS, type ClearableTable } from './filing-clearable-columns.js';
import { otherIpoOwningDocument, sameCompany, TWIN_OPEN_WINDOW_DAYS, type GuardIpo, type OtherIpoOwner } from './document-other-ipo-guard.js';
import { readCins } from './document-identity-binding.js';
import { coverNamesCompany, coverNameJudgeable } from './document-download-verifier.js';
import { decideSharedBytesOwner, decideByValueEvidence, decideUncertainOwner, type EvidenceField, type SharedBytesVerdict } from './shared-bytes-owner.js';
import type { RereadExecutor } from './reread-answer-clear.js';
import { clearForeignDocumentTables } from './foreign-document-table-clear.js';

export const FOREIGN_DOCUMENT_RULE_ID = 'FAILED_VALIDATION';

/**
 * ipo_details columns built from several extractor fields. One field's answer must not clear them
 * (NOT_ONE_TO_ONE_COLUMNS); a whole document that belongs to another IPO does.
 */
const WHOLE_DOCUMENT_COLUMNS = ['allocationPct', 'bidWindows', 'ofsIssue', 'issueType'] as const;
const DETAILS_COLUMNS = getTableColumns(schema.ipoDetails) as Record<string, { name: string }>;
const REPAIRABLE: ReadonlyArray<{ tableName: ClearableTable; column: string; sqlColumn: string }> = [
  ...FILING_CLEARABLE_COLUMNS,
  ...WHOLE_DOCUMENT_COLUMNS.map((column) => ({ tableName: 'ipo_details' as const, column, sqlColumn: DETAILS_COLUMNS[column].name })),
];

/** Columns worked out or merged across documents: cleared only when the stored value is exactly what the document printed. */
const PRINTED_PROOF_COLUMNS: ReadonlyArray<{ tableName: 'ipos' | 'financial_data'; column: string; sqlColumn: string }> = (
  [['ipos', schema.ipos], ['financial_data', schema.financialData]] as const
).flatMap(([tableName, table]) =>
  Object.entries(getTableColumns(table) as Record<string, { name: string; notNull: boolean }>)
    .filter(([column, c]) => !c.notNull && (tableName === 'ipos' ? column === 'issueSize' : !['id', 'ipoId'].includes(column)))
    .filter(([column]) => !REPAIRABLE.some((r) => r.tableName === tableName && r.column === column))
    .map(([column, c]) => ({ tableName, column, sqlColumn: c.name }))
);

/** Key-sorted JSON, so jsonb text ({"a": 1}) and a receipt ({"a":1}) compare as one value. */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** "182" and "182.00" are one value; jsonb compares parsed; text compares trimmed and case-blind. */
function sameValue(a: string, b: string): boolean {
  const [x, y] = [a.trim(), b.trim()];
  if (x !== '' && y !== '' && Number.isFinite(Number(x)) && Number.isFinite(Number(y))) return Number(x) === Number(y);
  if (/^[[{]/.test(x) && /^[[{]/.test(y)) {
    try {
      return canonicalJson(JSON.parse(x)) === canonicalJson(JSON.parse(y));
    } catch {
      // not JSON after all: compare as text
    }
  }
  return x.toLowerCase() === y.toLowerCase();
}

export interface ForeignDocument {
  documentId: string;
  docType: string;
  sha256: string | null;
  ipo: GuardIpo;
  owner: OtherIpoOwner;
  /** Which finder named it, and on what evidence (printed in the dry run and in the retired-provenance reason). */
  leg: 'cin' | 'sha256';
  /** The evidence class that named it: the mirror clear runs for 'value_match' and 'uncertain_owner'. */
  by?: 'cin' | 'cover_name' | 'value_match' | 'uncertain_owner';
  basis: string;
}

/** One document whose bytes are active on two IPOs, with the decision of `decideSharedBytesOwner`. */
export interface SharedBytesPair {
  documentId: string;
  docType: string;
  sha256: string;
  ipo: GuardIpo;
  other: GuardIpo;
  otherDocumentId: string;
  /** Page text read: from this copy, from the other copy, or none. */
  coverFrom: 'this copy' | 'other copy' | 'none';
  /** A cin receipt exists on this copy (false while the cover prints a CIN means an extractor gap). */
  hasCinReceipt: boolean;
  printedCins: string[];
  verdict: SharedBytesVerdict;
  /** OD-222: set only when no cover text exists; what the value evidence read, printed in the dry run. */
  evidence?: { fields: number; matched: string[]; ownHits: string[]; neutral: string[]; otherPages: string; ownPages: string };
}

export interface ForeignDocumentRepairResult {
  documentId: string;
  cleared: string[];
  /** Kept: admin hold, hidden row or scraper lock. */
  held: string[];
  /** Lineage names the document but a later source wrote the stored value. */
  laterSource: string[];
  /** Another document of this IPO printed the same value. */
  ownDocumentAgrees: string[];
  /** Derived or per-FY column: left as is and recorded as residue. */
  notClearable: string[];
  /** Provenance names the document and the column is already empty. */
  alreadyEmpty: string[];
  /** Table rows that may be the document's but cannot be proven so: left as they are. */
  unproven: string[];
  receiptsDeleted: number;
  deactivated: boolean;
  reopenedPlanRows: number;
}

/** sameCinCompany() in SQL, the same expression as scripts/lib/document-of-another-ipo.mjs. `col` is a literal column name. */
const cinCompanySql = (col: string) => {
  const cin = `upper(regexp_replace(${col}, '\\s+', '', 'g'))`;
  return sql.raw(`CASE WHEN length(${cin}) = 21 THEN substr(${cin}, 7, 6) || substr(${cin}, 16, 6) ELSE ${cin} END`);
};

type Row = Record<string, unknown>;
const rowsOf = (res: { rows: unknown[] }): Row[] => res.rows as Row[];
const text = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

/** Every active document whose own receipt prints a CIN that is another IPO's (the guard's rule). */
export async function findForeignDocuments(db: RereadExecutor, sharedPairs?: SharedBytesPair[]): Promise<ForeignDocument[]> {
  const candidates = rowsOf(
    await db.execute(sql`
      SELECT d.id AS document_id, d.type::text AS doc_type, d.sha256, r.value AS printed_cin,
             i.id AS ipo_id, i.cin, i.slug, i.company_name, to_char(i.open_date, 'YYYY-MM-DD') AS open_date
        FROM document_field_receipts r
        JOIN documents d ON d.id = r.document_id
        JOIN ipos i ON i.id = d.ipo_id
       WHERE r.table_name = 'ipos' AND r.row_key = '' AND r.field_name = 'cin' AND r.value IS NOT NULL
         AND d.is_active IS NOT FALSE
       ORDER BY i.slug, d.id`)
  );
  const findByCin = async (cin: string): Promise<GuardIpo[]> =>
    rowsOf(
      await db.execute(sql`
        SELECT id, cin, slug, company_name, to_char(open_date, 'YYYY-MM-DD') AS open_date
          FROM ipos WHERE ${cinCompanySql('cin')} = ${cinRegistration(cin)}`)
    ).map((h) => ({ id: String(h.id), cin: text(h.cin), slug: text(h.slug), companyName: text(h.company_name), openDate: text(h.open_date) }));

  const found: ForeignDocument[] = [];
  for (const c of candidates) {
    const ipo: GuardIpo = { id: String(c.ipo_id), cin: text(c.cin), slug: text(c.slug), companyName: text(c.company_name), openDate: text(c.open_date) };
    const owner = await otherIpoOwningDocument(ipo, text(c.printed_cin), findByCin);
    if (owner) found.push({ documentId: String(c.document_id), docType: String(c.doc_type), sha256: text(c.sha256), ipo, owner, leg: 'cin', by: 'cin', basis: `prints CIN ${owner.cin}` });
  }
  // The shared-bytes leg: the same decision the nightly floor's sha256 leg is raised on, made from the stored cover.
  const known = new Set(found.map((f) => f.documentId));
  for (const p of sharedPairs ?? (await findSharedBytesPairs(db))) {
    if (p.verdict.verdict !== 'FOREIGN' || known.has(p.documentId)) continue;
    found.push({
      documentId: p.documentId, docType: p.docType, sha256: p.sha256, ipo: p.ipo,
      owner: { id: p.other.id, slug: p.other.slug ?? null, companyName: p.other.companyName ?? null, cin: String(p.other.cin ?? '') },
      leg: 'sha256', by: p.verdict.by, basis: `has the same bytes as document ${p.otherDocumentId} of another IPO and is judged not this IPO's (${p.verdict.reason})`,
    });
  }
  return found;
}

/** Current stored values of the columns whose provenance names `documentId` (source DRHP): what the document wrote onto this IPO. */
async function lineageValues(db: RereadExecutor, ipoId: string, documentId: string): Promise<EvidenceField[]> {
  const written = rowsOf(
    await db.execute(sql`
      SELECT table_name, field_name FROM field_sources
       WHERE ipo_id = ${ipoId}::uuid AND row_key = '' AND source = 'DRHP' AND data_lineage->>'documentId' = ${documentId}
       ORDER BY table_name, field_name`)
  );
  const out: EvidenceField[] = [];
  for (const w of written) {
    const f = REPAIRABLE.find((c) => c.tableName === String(w.table_name) && c.column === String(w.field_name));
    if (!f) continue;
    const key = f.tableName === 'ipos' ? sql`id` : sql`ipo_id`;
    const v = text(rowsOf(await db.execute(sql`SELECT ${sql.identifier(f.sqlColumn)}::text AS v FROM ${sql.identifier(f.tableName)} WHERE ${key} = ${ipoId}::uuid`))[0]?.v);
    if (v !== null) out.push({ id: `${f.tableName}.${f.column}`, value: v });
  }
  return out;
}

/** Stored page text of an IPO's active documents other than the shared bytes, with page counts per document (printed in the dry run). */
async function otherDocumentsText(db: RereadExecutor, ipoId: string, sha256: string): Promise<{ text: string; counts: string }> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT d.id AS document_id, d.type::text AS doc_type, p.text
        FROM documents d JOIN document_pages p ON p.document_id = d.id
       WHERE d.ipo_id = ${ipoId}::uuid AND d.is_active IS NOT FALSE AND d.sha256 IS DISTINCT FROM ${sha256}
       ORDER BY d.id, p.page_number`)
  );
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(`${r.doc_type} ${String(r.document_id).slice(0, 8)}`, (counts.get(`${r.doc_type} ${String(r.document_id).slice(0, 8)}`) ?? 0) + 1);
  return { text: rows.map((r) => String(r.text ?? '')).join('\n'), counts: [...counts].map(([k, n]) => `${k}=${n}p`).join(', ') || 'none' };
}

const COVER_PAGES = 3;

/**
 * Every active document whose bytes are active on another IPO of a different company that opens within
 * TWIN_OPEN_WINDOW_DAYS (the floor's sha256 leg), each with `decideSharedBytesOwner`'s verdict. Both
 * copies of a pair appear; both can be FOREIGN only by 'uncertain_owner' (OD-232).
 */
export async function findSharedBytesPairs(db: RereadExecutor): Promise<SharedBytesPair[]> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT d.id AS document_id, d.type::text AS doc_type, d.sha256, od.id AS other_document_id,
             i.id AS ipo_id, i.cin, i.slug, i.company_name, to_char(i.open_date, 'YYYY-MM-DD') AS open_date,
             o.id AS o_id, o.cin AS o_cin, o.slug AS o_slug, o.company_name AS o_company_name, to_char(o.open_date, 'YYYY-MM-DD') AS o_open_date,
             EXISTS (SELECT 1 FROM document_field_receipts r WHERE r.document_id = d.id AND r.table_name = 'ipos' AND r.row_key = '' AND r.field_name = 'cin' AND r.value IS NOT NULL) AS has_cin_receipt
        FROM documents d
        JOIN ipos i ON i.id = d.ipo_id
        JOIN documents od ON od.sha256 = d.sha256 AND od.ipo_id <> d.ipo_id AND od.is_active IS NOT FALSE
        JOIN ipos o ON o.id = od.ipo_id
       WHERE d.sha256 IS NOT NULL AND d.is_active IS NOT FALSE
         AND i.cin IS NOT NULL AND o.cin IS NOT NULL
         AND ${cinCompanySql('i.cin')} <> ${cinCompanySql('o.cin')}
         AND i.open_date IS NOT NULL AND o.open_date IS NOT NULL
         AND abs(i.open_date::date - o.open_date::date) <= ${TWIN_OPEN_WINDOW_DAYS}
       ORDER BY i.slug, d.id`)
  );
  const pagesOf = async (documentId: string): Promise<string> =>
    rowsOf(await db.execute(sql`SELECT text FROM document_pages WHERE document_id = ${documentId}::uuid AND page_number <= ${COVER_PAGES} ORDER BY page_number`))
      .map((r) => String(r.text ?? ''))
      .join('\n');
  const pairs: SharedBytesPair[] = [];
  for (const r of rows) {
    const ipo: GuardIpo = { id: String(r.ipo_id), cin: text(r.cin), slug: text(r.slug), companyName: text(r.company_name), openDate: text(r.open_date) };
    const other: GuardIpo = { id: String(r.o_id), cin: text(r.o_cin), slug: text(r.o_slug), companyName: text(r.o_company_name), openDate: text(r.o_open_date) };
    if (sameCompany(ipo, other)) continue;
    let cover = await pagesOf(String(r.document_id));
    let coverFrom: SharedBytesPair['coverFrom'] = cover.trim() === '' ? 'none' : 'this copy';
    if (coverFrom === 'none') {
      cover = await pagesOf(String(r.other_document_id));
      coverFrom = cover.trim() === '' ? 'none' : 'other copy';
    }
    const pair: SharedBytesPair = {
      documentId: String(r.document_id), docType: String(r.doc_type), sha256: String(r.sha256), ipo, other,
      otherDocumentId: String(r.other_document_id), coverFrom, hasCinReceipt: r.has_cin_receipt === true,
      printedCins: readCins(cover),
      verdict: decideSharedBytesOwner({ ipo, other, coverText: cover }),
    };
    if (coverFrom === 'none') {
      // OD-222: no cover text on either copy (read before page text was stored): decide from values and the OTHER documents' text.
      const sha = String(r.sha256);
      const [fields, otherDocs, ownDocs] = await Promise.all([lineageValues(db, ipo.id, pair.documentId), otherDocumentsText(db, other.id, sha), otherDocumentsText(db, ipo.id, sha)]);
      const v = decideByValueEvidence({ fields, otherText: otherDocs.text, ownText: ownDocs.text });
      pair.verdict = decideUncertainOwner({ evidence: v, writtenValues: fields.length });
      pair.evidence = { fields: fields.length, matched: v.matched, ownHits: v.ownHits, neutral: v.neutral, otherPages: otherDocs.counts, ownPages: ownDocs.counts };
    }
    pairs.push(pair);
  }
  return pairs;
}

/** OCR swaps and separators folded away, so a badly read own CIN is still found. Folding only ever keeps a document. */
const foldCinText = (s: string): string =>
  s.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/S/g, '5').replace(/B/g, '8');

/** Does `text` print this company's registration (state, year, serial) anywhere, whatever the listing letter or industry code? */
export function printsCinRegistration(text: string, cin: string | null | undefined): boolean {
  const reg = cinRegistration(cin);
  if (!reg) return false;
  return new RegExp(`${foldCinText(reg.slice(0, 6))}[A-Z0-9]{3}${foldCinText(reg.slice(6))}`).test(foldCinText(text));
}

/**
 * W11-01: why the daily run may NOT clear a found document by itself, or null when the printed CIN proves it.
 * A price band advert is a whole newspaper page and prints other advertisers' CINs (E-od177-ownpage), so another
 * company's CIN is proof only when the IPO's own CIN and name are printed nowhere in any stored page of these bytes.
 */
export async function dailyClearRefusal(db: RereadExecutor, doc: ForeignDocument): Promise<string | null> {
  if (doc.by !== 'cin') return 'no printed-CIN proof';
  if (!cinRegistration(doc.ipo.cin)) return 'this IPO has no stored CIN, so its own CIN cannot be ruled out';
  const pages = rowsOf(
    await db.execute(sql`
      SELECT p.text FROM document_pages p JOIN documents d ON d.id = p.document_id
       WHERE d.id = ${doc.documentId}::uuid OR d.sha256 = ${doc.sha256}
       ORDER BY d.id, p.page_number`)
  );
  const text = pages.map((r) => String(r.text ?? '')).join('\n');
  if (text.trim() === '') return 'no page text stored, so its own CIN cannot be ruled out';
  if (printsCinRegistration(text, doc.ipo.cin)) return "the document also prints this IPO's own CIN";
  // OCR can add or drop a digit of the own CIN (Glass Wall and Veegaland adverts), so the name is asked too.
  const name = doc.ipo.companyName ?? '';
  if (!coverNameJudgeable(name)) return 'the company name is too short to search the document for';
  return coverNamesCompany(text, name) ? 'the document also names this company' : null;
}

/** Repair one foreign document. `apply: false` reads the same rows and writes nothing. */
export async function repairForeignDocument(
  db: RereadExecutor,
  doc: ForeignDocument,
  options: { apply: boolean; foreignDocumentIds?: readonly string[] }
): Promise<ForeignDocumentRepairResult> {
  const result: ForeignDocumentRepairResult = {
    documentId: doc.documentId, cleared: [], held: [], laterSource: [], ownDocumentAgrees: [], notClearable: [], alreadyEmpty: [],
    unproven: [], receiptsDeleted: 0, deactivated: false, reopenedPlanRows: 0,
  };
  const foreignIds = [...new Set([doc.documentId, ...(options.foreignDocumentIds ?? [])])];
  const cause =
    `OD-177: ${doc.docType} document ${doc.documentId} ${doc.basis}, which is ` +
    `${doc.owner.companyName ?? doc.owner.slug ?? doc.owner.id}; the value it wrote on this IPO is cleared and the next source is asked.`;
  const recordFailure = (tx: RereadExecutor, tableName: string, column: string, value: string | null, why: string) =>
    tx.execute(sql`
      INSERT INTO field_extraction_failures
        (ipo_id, table_name, field_name, row_key, document_id, document_sha256, rule_id, rank_attempted, extracted_value, cause)
      VALUES (${doc.ipo.id}::uuid, ${tableName}, ${column}, '', ${doc.documentId}::uuid, ${doc.sha256},
              ${FOREIGN_DOCUMENT_RULE_ID}, 'DRHP', ${value === null ? null : value.slice(0, 2000)}, ${why})`);

  await db.transaction(async (tx) => {
    // The ipos row lock first: provenance is read only after no other writer can change it.
    const ipoHold = (await lockAndReadFieldHolds(tx, [doc.ipo.id], 'ipos')).get(doc.ipo.id);
    if (!ipoHold) return; // IPO row gone: nothing to repair, nothing detached.
    const written = rowsOf(
      await tx.execute(sql`
        SELECT table_name, field_name, source FROM field_sources
         WHERE ipo_id = ${doc.ipo.id}::uuid AND row_key = '' AND data_lineage->>'documentId' = ${doc.documentId}
         ORDER BY table_name, field_name`)
    );
    const clearedValues = new Map<string, string>();
    for (const w of written) {
      const tableName = String(w.table_name);
      const column = String(w.field_name);
      const id = `${tableName}.${column}`;
      if (w.source !== 'DRHP') {
        result.laterSource.push(id);
        continue;
      }
      let f: { tableName: string; column: string; sqlColumn: string } | undefined = REPAIRABLE.find((c) => c.tableName === tableName && c.column === column);
      const printedProof = f ? undefined : PRINTED_PROOF_COLUMNS.find((c) => c.tableName === tableName && c.column === column);
      if (printedProof) {
        const key = tableName === 'ipos' ? sql`id` : sql`ipo_id`;
        const stored = text(rowsOf(await tx.execute(sql`SELECT to_jsonb(${sql.identifier(printedProof.sqlColumn)}) #>> '{}' AS v FROM ${sql.identifier(tableName)} WHERE ${key} = ${doc.ipo.id}::uuid`))[0]?.v);
        const printed = rowsOf(
          await tx.execute(sql`SELECT value FROM document_field_receipts WHERE document_id = ${doc.documentId}::uuid AND table_name = ${tableName} AND row_key = '' AND field_name = ${column} AND value IS NOT NULL`)
        );
        if (stored === null || printed.some((p) => sameValue(String(p.value), stored))) f = printedProof;
      }
      if (!f) {
        result.notClearable.push(id);
        if (options.apply) await recordFailure(tx, tableName, column, null, `${cause} NOT cleared by the repair (cannot be proven from what the document printed): check this value by hand.`);
        continue;
      }
      const hold = f.tableName === 'ipos' ? ipoHold : (await lockAndReadFieldHolds(tx, [doc.ipo.id], protectionTableName(f.tableName, ''))).get(doc.ipo.id);
      if (!hold || hold.hidden || hold.protectedFields.has(f.column) || (f.tableName === 'ipos' && hold.writeBlocked)) {
        result.held.push(id);
        continue;
      }
      // table and column names come only from REPAIRABLE / PRINTED_PROOF_COLUMNS (constants), never from input.
      const key = f.tableName === 'ipos' ? sql`id` : sql`ipo_id`;
      const current = text(
        rowsOf(await tx.execute(sql`SELECT ${sql.identifier(f.sqlColumn)}::text AS v FROM ${sql.identifier(f.tableName)} WHERE ${key} = ${doc.ipo.id}::uuid`))[0]?.v
      );
      if (current === null) {
        result.alreadyEmpty.push(id);
        continue;
      }
      const own = rowsOf(
        await tx.execute(sql`
          SELECT r.value FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
           WHERE d.ipo_id = ${doc.ipo.id}::uuid AND d.is_active IS NOT FALSE
             AND r.table_name = ${f.tableName} AND r.row_key = '' AND r.field_name = ${f.column} AND r.value IS NOT NULL
             AND NOT (r.document_id::text = ANY(string_to_array(${foreignIds.join(',')}, ',')))`)
      );
      if (own.some((o) => sameValue(String(o.value), current))) {
        result.ownDocumentAgrees.push(id);
        continue;
      }
      result.cleared.push(id);
      clearedValues.set(id, current);
      if (!options.apply) continue;

      if (f.tableName === 'ipos' && !printedProof) {
        await clearIpoColumnsForRereadAnswer(tx, doc.ipo.id, [f.column]);
      } else if (f.tableName === 'ipos') {
        await clearForeignDocumentIssueSize(tx, doc.ipo.id); // the only `ipos` column in PRINTED_PROOF_COLUMNS
      } else {
        // financial_data has no updated_at column; ipo_details does.
        await tx.execute(sql`
          UPDATE ${sql.identifier(f.tableName)} SET ${sql.identifier(f.sqlColumn)} = NULL${f.tableName === 'ipo_details' ? sql`, updated_at = now()` : sql``}
           WHERE ipo_id = ${doc.ipo.id}::uuid`);
      }
      await recordFailure(tx, f.tableName, f.column, current, cause);
      await tx.execute(sql`
        WITH gone AS (
          DELETE FROM field_sources
           WHERE ipo_id = ${doc.ipo.id}::uuid AND table_name = ${f.tableName} AND row_key = '' AND field_name = ${f.column}
             AND source = 'DRHP' AND data_lineage->>'documentId' = ${doc.documentId}
          RETURNING *)
        INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
        SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
      // The column is empty now, so whatever the plan row said (supplied, not printed, exhausted) it is asked again.
      const reopened = await tx.execute(sql`
        UPDATE ipo_field_plan
           SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
         WHERE ipo_id = ${doc.ipo.id}::uuid AND table_name = ${f.tableName} AND row_key = ''
           AND field_name = ${f.sqlColumn} AND state <> 'PENDING'
        RETURNING id`);
      result.reopenedPlanRows += reopened.rows.length;
    }

    // Mirror (OD-222, one named pair only): ipos.companyDescription carries no lineage, it was written in the same extraction as
    // ipo_details.companyDescription. Cleared with it only when it holds the very same text and still has no lineage.
    const mirrorOf = clearedValues.get('ipo_details.companyDescription');
    const mirror = REPAIRABLE.find((c) => c.tableName === 'ipos' && c.column === 'companyDescription');
    if ((doc.by === 'value_match' || doc.by === 'uncertain_owner') && mirrorOf !== undefined && mirror && !ipoHold.hidden && !ipoHold.protectedFields.has('companyDescription') && !ipoHold.writeBlocked) {
      const cur = text(rowsOf(await tx.execute(sql`SELECT ${sql.identifier(mirror.sqlColumn)}::text AS v FROM ipos WHERE id = ${doc.ipo.id}::uuid`))[0]?.v);
      const prov = rowsOf(
        await tx.execute(sql`
          SELECT source, data_lineage IS NULL AS no_lineage FROM field_sources
           WHERE ipo_id = ${doc.ipo.id}::uuid AND table_name = 'ipos' AND row_key = '' AND field_name = 'companyDescription'`)
      )[0];
      if (cur !== null && sameValue(cur, mirrorOf) && (!prov || (prov.source === 'DRHP' && prov.no_lineage === true))) {
        result.cleared.push('ipos.companyDescription (mirror of ipo_details.companyDescription)');
        if (options.apply) {
          await clearIpoColumnsForRereadAnswer(tx, doc.ipo.id, ['companyDescription']);
          await recordFailure(tx, 'ipos', 'companyDescription', cur, `${cause} Cleared as the mirror of ipo_details.companyDescription (same text, no lineage).`);
          await tx.execute(sql`
            WITH gone AS (
              DELETE FROM field_sources
               WHERE ipo_id = ${doc.ipo.id}::uuid AND table_name = 'ipos' AND row_key = '' AND field_name = 'companyDescription' AND data_lineage IS NULL
              RETURNING *)
            INSERT INTO field_sources_retired (ipo_id, table_name, row_key, field_name, source, record, retired_reason)
            SELECT g.ipo_id, g.table_name, g.row_key, g.field_name, g.source, to_jsonb(g), ${cause} FROM gone g`);
          const reopened = await tx.execute(sql`
            UPDATE ipo_field_plan
               SET state = 'PENDING', next_due_at = now(), reason_code = NULL, cause = ${cause}, updated_at = now()
             WHERE ipo_id = ${doc.ipo.id}::uuid AND table_name = 'ipos' AND row_key = ''
               AND field_name = ${mirror.sqlColumn} AND state <> 'PENDING'
            RETURNING id`);
          result.reopenedPlanRows += reopened.rows.length;
        }
      }
    }

    // Table rows, before the receipts that prove them are deleted below.
    const tables = await clearForeignDocumentTables(tx, {
      ipoId: doc.ipo.id, documentId: doc.documentId, documentSha256: doc.sha256, foreignIds,
      apply: options.apply, cause, ruleId: FOREIGN_DOCUMENT_RULE_ID, sameValue,
    });
    result.cleared.push(...tables.cleared);
    result.held.push(...tables.held);
    result.laterSource.push(...tables.laterSource);
    result.ownDocumentAgrees.push(...tables.ownDocumentAgrees);
    result.unproven.push(...tables.unproven);
    result.reopenedPlanRows += tables.reopenedPlanRows;

    const receipts = rowsOf(await tx.execute(sql`SELECT count(*)::int AS n FROM document_field_receipts WHERE document_id = ${doc.documentId}::uuid`))[0];
    result.receiptsDeleted = Number(receipts?.n ?? 0);
    result.deactivated = true;
    if (!options.apply) return;
    await tx.execute(sql`DELETE FROM document_field_receipts WHERE document_id = ${doc.documentId}::uuid`);
    await tx.execute(sql`UPDATE documents SET is_active = false, updated_at = now() WHERE id = ${doc.documentId}::uuid`);
  });
  return result;
}
