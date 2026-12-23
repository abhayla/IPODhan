import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '@ipodhan/shared/db/schema';
import { FIELD_READER_LOGIC_SINCE } from '../services/extractor-version-floors.js';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { FIELD_PLAN_HELD_READ_PREFIX, FIELD_PLAN_RECLAIM_MAX_ATTEMPTS } from '@ipodhan/shared/repositories/ipo-field-plan-repository';

/**
 * OD-245 follow-up: IPOs that need a walk ONLY because a field's website reader changed. A reader change makes every
 * closed IPO with an EXHAUSTED / CHECK_FAILED / NOT_AVAILABLE_YET row for that field due at once (prod 2026-12-19: 381 of
 * 400 closed IPOs for the refund and credit dates). The nightly job's cap of ten is sized for new work, so the backlog
 * would drain in about 38 nights, newest first. This lane carries those picks on a cap of their own and never takes a slot
 * from the ordinary picks. A walk of such an IPO asks only the reopened rows, so it costs one page fetch.
 */
export const CLOSED_IPO_READER_LANE_CAP = 30;

/** OD-290: blanks are filled only for IPOs closed in the last month (owner, 23 Dec 2026), on a cap of their own. */
export const WRITER_REFUSED_WINDOW_DAYS = 31;
export const WRITER_REFUSED_CAP = 30;

/** Coordinator condition (OD-245): after this many lane walks, a night above this unreachable share stops the lane. */
export const READER_LANE_MIN_SAMPLE = 4;
export const READER_LANE_MAX_UNREACHABLE_RATE = 0.5;

export interface ReaderLanePick {
  id: string;
  closeDate: string | null;
  status: string;
  offeringType: string;
  answersOnly: false;
}

export async function selectReaderChangePicks(
  db: Pick<NodePgDatabase<typeof schema>, 'execute'>,
  cap: number,
  readerChanges: Readonly<Record<string, string>> = FIELD_READER_LOGIC_SINCE
): Promise<ReaderLanePick[]> {
  if (cap <= 0 || Object.keys(readerChanges).length === 0) return [];
  const readerChangesJson = JSON.stringify(readerChanges);
  const result = await db.execute(sql`
    SELECT i.id, i.close_date AS "closeDate", i.status::text AS status, i.offering_type::text AS "offeringType", false AS "answersOnly"
      FROM ipos i
      LEFT JOIN closed_ipo_resourcing r ON r.ipo_id = i.id
     WHERE i.hidden_at IS NULL
       AND upper(i.status::text) IN ('LISTED', 'CLOSED') AND i.close_date < CURRENT_DATE
       AND EXISTS (
         SELECT 1 FROM ipo_field_plan p
           CROSS JOIN LATERAL (SELECT ((${readerChangesJson}::jsonb) ->> (p.table_name || '.' || p.field_name))::timestamptz AS at) rc
          WHERE p.ipo_id = i.id AND p.state IN ('EXHAUSTED', 'CHECK_FAILED', 'NOT_AVAILABLE_YET') AND p.last_attempt_at IS NOT NULL
            AND (p.last_attempt_at AT TIME ZONE 'UTC') < rc.at
            AND (r.ipo_id IS NULL OR r.last_attempt_at < rc.at)
       )
     ORDER BY i.close_date DESC, i.id
     LIMIT ${cap}
  `);
  return (result.rows ?? result) as unknown as ReaderLanePick[];
}

/**
 * Was the walk unable to get the rows this lane reopened? The job's SOURCE_UNREACHABLE means ANY field of the IPO failed
 * transiently; on prod 22 Dec that was 37 to 144 other fields per IPO, so the lane stopped after four walks every night
 * while the reopened date fields were never the thing judged. Only a reopened field asked since the reader change and
 * left CHECK_FAILED counts. A `[gap:` cause (no mapping, a refused writer) or a rejected value means the source did
 * answer. A source page that is down answers CHECK_FAILED without a throw, so the reason code is not used to find it.
 * A date the reader rejects is filed as COVERAGE_GAP with `FAILED_VALIDATION` in the cause, so the cause is read too.
 */
export async function readerFieldsUnreachable(
  db: Pick<NodePgDatabase<typeof schema>, 'execute'>,
  ipoId: string,
  readerChanges: Readonly<Record<string, string>> = FIELD_READER_LOGIC_SINCE
): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT EXISTS (
      SELECT 1 FROM ipo_field_plan p
        CROSS JOIN LATERAL (SELECT ((${JSON.stringify(readerChanges)}::jsonb) ->> (p.table_name || '.' || p.field_name))::timestamptz AS at) rc
       WHERE p.ipo_id = ${ipoId}::uuid AND p.state = 'CHECK_FAILED' AND (p.last_attempt_at AT TIME ZONE 'UTC') >= rc.at
         AND coalesce(p.cause, '') NOT LIKE '%[gap:%'
         AND coalesce(p.cause, '') NOT LIKE '%:CHECK_FAILED:FAILED_VALIDATION:%'
         AND coalesce(p.reason_code, '') NOT IN ('FAILED_VALIDATION', 'LOST_TO_HIGHER_PRIORITY')
    ) AS unreachable
  `);
  const rows = (result.rows ?? result) as unknown as Array<{ unreachable?: boolean }>;
  return rows[0]?.unreachable === true;
}

/**
 * OD-290: a writer flag was off, so the walk parked rows CHECK_FAILED under a writer gap key. The claim re-offers such a
 * row once the key changes, but only if something walks the IPO, and no job event carries a flag change (the data job
 * walks only IPOs with document work). Prod 23 Dec 2026: recently closed IPOs kept blank allotment, refund and credit
 * dates after the flag came on. Only rows the claim would offer are picked (under the attempts cap, no held-read stamp):
 * the walk then rewrites the cause and the pick ends. A walk that fails or runs out of time is picked again next night.
 */
export async function selectWriterRefusedPicks(
  db: Pick<NodePgDatabase<typeof schema>, 'execute'>,
  cap: number,
  childWriterOn: boolean = FEATURE_FLAGS.ENABLE_CHILD_TABLE_CONSOLIDATION
): Promise<ReaderLanePick[]> {
  if (cap <= 0 || !childWriterOn) return [];
  const result = await db.execute(sql`
    SELECT i.id, i.close_date AS "closeDate", i.status::text AS status, i.offering_type::text AS "offeringType", false AS "answersOnly"
      FROM ipos i
     WHERE i.hidden_at IS NULL
       AND upper(i.status::text) IN ('LISTED', 'CLOSED') AND i.close_date < CURRENT_DATE
       AND i.close_date >= CURRENT_DATE - ${WRITER_REFUSED_WINDOW_DAYS}::int
       AND EXISTS (
         SELECT 1 FROM ipo_field_plan p
          WHERE p.ipo_id = i.id AND p.state = 'CHECK_FAILED' AND p.attempts < ${FIELD_PLAN_RECLAIM_MAX_ATTEMPTS}
            AND p.cause LIKE '%:WRITE_REFUSED:CHILD_TABLE_CONSOLIDATION_DISABLED%'
            AND left(p.cause, ${FIELD_PLAN_HELD_READ_PREFIX.length}::int) <> ${FIELD_PLAN_HELD_READ_PREFIX}
       )
     ORDER BY i.close_date DESC, i.id
     LIMIT ${cap}
  `);
  return (result.rows ?? result) as unknown as ReaderLanePick[];
}
