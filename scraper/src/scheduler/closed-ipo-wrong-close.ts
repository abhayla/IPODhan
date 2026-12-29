/**
 * Requirement 1.16, detection: a plan row marked as filled whose value is empty, refused, or from a lower
 * source than allowed, for open, upcoming and closed-within-7-days IPOs. It reports; it changes nothing.
 */
import { sql, type SQL } from 'drizzle-orm';
import { columnToCamelCase } from '../config/field-name-case.js';
import { isUnsettledAnswer, sourceDidNotAnswer } from '../services/field-plan-unsettled.js';
import { hasStoredColumn, type StoredValueReads } from '../services/field-plan-walk-stored-values.js';
import { CLOSED_IPO_HELD_TABLES } from './closed-ipo-plan-settlement.js';

export type WrongCloseReason = 'VALUE_EMPTY' | 'VALUE_REFUSED' | 'SOURCE_NOT_RANKED' | 'BETTER_SOURCE_DID_NOT_ANSWER';

export interface ClosedRowFacts {
  cause: string | null;
  chosenSource: string | null;
  /** The row's ranked sources, rank 1 first. */
  ranks: ReadonlyArray<string | null>;
  /** Per-source answers: the plan row's, else the stored value's witnesses. */
  answers: ReadonlyArray<{ source: string; outcome?: string; cause?: string }>;
}

export function wrongCloseReason(row: ClosedRowFacts, hasValue: boolean): WrongCloseReason | null {
  if (!hasValue) return 'VALUE_EMPTY';
  const chosen = row.chosenSource;
  if (!chosen || chosen === 'ADMIN') return null;
  const rank = row.ranks.indexOf(chosen) + 1;
  if (rank === 0) return 'SOURCE_NOT_RANKED';
  // A row credited from the stored value saw no write of its own, so the walk's full rule applies to it;
  // a row the walk wrote may sit below a REFUSED source (spec 5.3 rule 4), never below a silent one.
  const credited = row.cause?.startsWith('STORED_BY_WRITER:') === true;
  for (const answer of row.answers) {
    const at = row.ranks.indexOf(answer.source) + 1;
    if (at === 0 || at > rank || answer.outcome === undefined) continue;
    const text = answer.cause ?? '';
    const refused = answer.outcome === 'CHECK_FAILED' && /VALIDATION_REFUSED|:FAILED_VALIDATION/.test(text);
    if (at === rank) {
      if (refused) return 'VALUE_REFUSED';
      continue;
    }
    if (sourceDidNotAnswer([text])) return 'BETTER_SOURCE_DID_NOT_ANSWER';
    if (credited && isUnsettledAnswer(answer.outcome, answer.cause)) return 'VALUE_REFUSED';
  }
  return null;
}

export interface WrongCloseReport {
  checked: number;
  wrong: number;
  /** Every wrongly closed row, by identity. */
  rows: Array<{ slug: string; field: string; reason: WrongCloseReason }>;
  /** Rows that could not be read, with the first cause. */
  unreadable: number;
  unreadableCause?: string;
}

interface SuppliedRow {
  ipo_id: string;
  slug: string;
  table_name: string;
  field_name: string;
  cause: string | null;
  chosen_source: string | null;
  rank1_source: string | null;
  rank2_source: string | null;
  rank3_source: string | null;
  answers: ClosedRowFacts['answers'] | null;
}

const rowsOf = <T>(result: unknown): T[] => ((result as { rows?: T[] }).rows ?? (result as T[])) as T[];

export async function reportWrongCloses(
  db: { execute: (q: SQL) => Promise<unknown> },
  params: { closedSince: string; columnValues: StoredValueReads['columnValues'] }
): Promise<WrongCloseReport> {
  const report: WrongCloseReport = { checked: 0, wrong: 0, rows: [], unreadable: 0 };
  const supplied = rowsOf<SuppliedRow>(
    await db.execute(sql`
      SELECT p.ipo_id, i.slug, p.table_name, p.field_name, p.cause, p.chosen_source,
             p.rank1_source, p.rank2_source, p.rank3_source, p.answers
        FROM ipo_field_plan p JOIN ipos i ON i.id = p.ipo_id
       WHERE p.state = 'SUPPLIED' AND p.row_key = '' AND i.hidden_at IS NULL
         AND (upper(i.status::text) IN ('UPCOMING', 'OPEN')
              OR (upper(i.status::text) IN ('CLOSED', 'LISTED') AND i.close_date >= ${params.closedSince}::date))
       ORDER BY i.slug, p.table_name, p.field_name`)
  );

  for (const row of supplied) {
    const field = columnToCamelCase(row.field_name);
    if (!CLOSED_IPO_HELD_TABLES.includes(row.table_name) || !hasStoredColumn(row.table_name, field)) continue;
    try {
      const values = await params.columnValues(row.ipo_id, row.table_name, field);
      let answers = row.answers;
      if (!answers) {
        // A row table (ipo_valuation) keys its records by row, so every record of the column is read.
        const witnessed = rowsOf<{ witnesses: ClosedRowFacts['answers'] | null }>(
          await db.execute(sql`
            SELECT witnesses FROM field_sources
             WHERE ipo_id = ${row.ipo_id}::uuid AND table_name = ${row.table_name} AND field_name = ${field}`)
        );
        answers = witnessed.flatMap((w) => w.witnesses ?? []);
      }
      report.checked += 1;
      const reason = wrongCloseReason(
        { cause: row.cause, chosenSource: row.chosen_source, ranks: [row.rank1_source, row.rank2_source, row.rank3_source], answers },
        values.some((v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0))
      );
      if (reason) report.rows.push({ slug: row.slug, field: `${row.table_name}.${row.field_name}`, reason });
    } catch (error) {
      const err = error as Error & { cause?: { message?: string; code?: string } };
      report.unreadable += 1;
      report.unreadableCause ??= [err.message, err.cause?.message, err.cause?.code].filter(Boolean).join(' / ');
    }
  }
  report.wrong = report.rows.length;
  return report;
}
