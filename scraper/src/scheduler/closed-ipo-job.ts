/**
 * Item 17 (OD-22): the closed-IPO job.
 *
 * Owner instruction, 2026-09-09: "Closed IPOs are in the build, drained by the
 * 22:00 job, not deferred behind preconditions."
 *
 * What it is for, measured on staging 2026-09-20 rather than assumed: 74
 * PROSPECTUS documents sit `extraction_status = PENDING`, every one on a LISTED
 * IPO, the oldest filed 2026-06-16. Ten documents of the SAME type on the SAME
 * status are COMPLETED, and PROSPECTUS is in EXTRACTABLE_DOC_TYPES -- so the
 * extractor is not the gap. Nothing walks a LISTED IPO a second time to read a
 * prospectus filed after the initial DRHP/RHP-era pass. This job is that
 * consumer.
 *
 * Three rules it does not get to bend:
 *
 *  1. It never runs while the data job holds `scraper:cycle`. A second walker
 *     on the same rows is how two writers race, and the live-figure job always
 *     wins the slot.
 *  2. At most ten IPOs per run. The backlog is drained steadily, not in one
 *     sweep that competes with the live path for the same sources.
 *  3. Every attempt is recorded, including the failures, with a cause CLASS
 *     rather than a message. "Why did this IPO not finish" has to be countable
 *     per class (signal-ownership R1), not a string someone greps.
 */

import { selectReaderChangePicks, selectWriterRefusedPicks, WRITER_REFUSED_CAP, readerFieldsUnreachable, CLOSED_IPO_READER_LANE_CAP, READER_LANE_MIN_SAMPLE, READER_LANE_MAX_UNREACHABLE_RATE } from './closed-ipo-reader-lane.js';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import * as schema from '@ipodhan/shared/db/schema';
import { logger } from '../utils/logger.js';
import { FIELD_PLAN_RECLAIM_MAX_ATTEMPTS } from '@ipodhan/shared/repositories';
import { closeHeldPlanRows, makeClosedIpoHeldReader } from './closed-ipo-plan-settlement.js';
import { reportWrongCloses, type WrongCloseReport } from './closed-ipo-wrong-close.js';
import { sendAdminWrongCloses } from '../services/admin-alerts.js';
import { makeColumnValuesRead } from '../services/field-plan-walk-stored-values.js';
import { NO_ANSWER_MARKER } from '../services/field-plan-unsettled.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { FIELD_READER_LOGIC_SINCE } from '../services/extractor-version-floors.js';
import { CHILD_ROW_MISSING_REASON, SINGLETON_ROW_CHILD_TABLES, NO_ANCHOR_ROW_CAUSE } from '../services/consolidated-writer-capability.js';
import { fieldPlanGapToken } from '@ipodhan/shared/utils/field-plan-config-gap';

export type ClosedIpoOutcome = 'DONE' | 'PARTIAL' | 'FAILED';

export type ClosedIpoCauseClass =
  | 'DOCUMENT_UNOBTAINABLE'
  | 'EXTRACTOR_MISSING'
  | 'VALIDATION_REJECTED'
  | 'SOURCE_UNREACHABLE'
  | 'WRITE_SKIPPED'
  // OD-80: fields remain not due yet or waiting to retry -- nothing was down,
  // missing, rejected or skipped; the IPO is simply not finished.
  | 'FIELDS_PENDING';

export interface ClosedIpoCandidate {
  id: string;
  closeDate: Date | string | null;
  status: string;
  /** `ipos.offering_type` (IPO, RIGHTS, OFS, NCD, TENDER, ...), for the run log's per-type counts. */
  offeringType?: string | null;
  /** Selected ONLY for its OD-163(b) answers-only round: run that; no walk, no resourcing row. */
  answersOnly?: boolean;
  /** Picked by the reader-change lane (OD-245), after the ordinary picks. */
  readerLane?: boolean;
}

export interface ClosedIpoJobDeps {
  db: NodePgDatabase<typeof schema>;
  /** True while the data job holds `scraper:cycle` — the job refuses to start. */
  isCycleLockHeld: () => Promise<boolean>;
  /** Resource one IPO. Supplied by the caller so this module never imports the walk directly. */
  resourceIpo: (ipoId: string) => Promise<{
    outcome: ClosedIpoOutcome;
    causeClass?: ClosedIpoCauseClass;
    causeDetail?: string;
    fieldsWritten: number;
    fieldsLeftEmpty: number;
  }>;
  /**
   * Stamped onto every row so a later version can re-select an IPO this version gave up on.
   * Production passes `closedIpoResourcingVersion(...)` -- the manifest + extractor version (§6.2).
   */
  resourcedAtVersion: string;
  /**
   * F-31 (§6.4): take the `field_sources` snapshot for the IPOs about to be walked,
   * BEFORE the first of them is walked. It is the only thing that makes "roll back
   * per field" true past the first overwrite (§7.2). A throw aborts the run with no
   * IPO walked -- a walk without its snapshot is exactly what F-31 forbids.
   */
  snapshotFieldSources: (ipoIds: string[]) => Promise<{ path: string; rows: number }>;
  /**
   * Item 42 (OD-163(b)): run the answers-only round for an `answersOnly` pick. Absent = no such pick
   * is selected (production passes it only while ENABLE_VERDICT_WRITER is on).
   */
  runAnswersRound?: (ipoId: string) => Promise<{
    roundStamped: boolean;
    stoppedAtDeadline: boolean;
    asked: number;
    recorded: number;
    skipReason?: string;
  }>;
  /**
   * E-j-sector-populated: before selection, plant any plan row the current manifest ranks for an
   * already-resourced IPO that has none (reconciled, never regenerated). Non-fatal; absent = skipped.
   */
  reconcilePlans?: () => Promise<{ ipos: number; inserted: number; failed: number; durationMs?: number }>;
  now?: Date;
  cap?: number;
}

export interface ClosedIpoJobSummary {
  candidatesConsidered: number;
  attempted: number;
  outcomes: Record<ClosedIpoOutcome, number>;
  skippedCycleLockHeld: boolean;
  /** Item 42: picks that ran only the answers-only round (never counted in `attempted`/`outcomes`). */
  answersRoundOnly: number;
  /** #1493: answers-only picks by `<status>/<offering type>` (signal-ownership R1: a count with its identities). */
  answersRoundOnlyByType: Record<string, number>;
  /** Requirement 1.16: rows marked as filled that should not be; null when the check did not run. */
  wrongCloses?: WrongCloseReport | null;
  /** Where the F-31 snapshot for this run was written; null when nothing was selected. */
  snapshot: { path: string; rows: number } | null;
}

/** The most IPOs one night may take, all lists and all wakes of that night counted together. */
export const CLOSED_IPO_JOB_DEFAULT_CAP = 10;

/** D218: the job takes only IPOs closed in the last 7 days; older ones wait for the one combined scan (D177). */
export const CLOSED_IPO_JOB_WINDOW_DAYS = 7;

/**
 * The night a run belongs to: the latest 22:00 IST at or before `now`. A missed run made up the next
 * morning still belongs to that night, so it takes the same IPOs and shares the same limit.
 */
export function closedIpoNight(now: Date): { startsAt: Date; closedSince: string } {
  const dayMs = 24 * 60 * 60_000;
  const istMs = now.getTime() + IST_OFFSET_MINUTES * 60_000;
  let boundaryIstMs = Math.floor(istMs / dayMs) * dayMs + CLOSED_IPO_JOB_SLOT_IST_MINUTES * 60_000;
  if (boundaryIstMs > istMs) boundaryIstMs -= dayMs;
  return {
    startsAt: new Date(boundaryIstMs - IST_OFFSET_MINUTES * 60_000), // app-clock-ok: compared only with closed_ipo_resourcing.last_attempt_at, which this job writes from the same clock
    closedSince: istDayIso(new Date(boundaryIstMs - IST_OFFSET_MINUTES * 60_000 - CLOSED_IPO_JOB_WINDOW_DAYS * dayMs)),
  };
}

/** IPOs this night has already walked (a run that died half way must not be given a fresh ten). */
async function walkedThisNight(db: Pick<NodePgDatabase<typeof schema>, 'execute'>, startsAt: Date): Promise<number> {
  const result = await db.execute(sql`
    SELECT count(*)::int AS n FROM closed_ipo_resourcing WHERE last_attempt_at >= ${startsAt.toISOString()}::timestamptz
  `);
  const rows = (result.rows ?? result) as unknown as Array<{ n?: number | string }>;
  return Number(rows[0]?.n ?? 0);
}

/** `close_date` as YYYY-MM-DD; node-pg hands a `date` back as a local-midnight Date. */
function dayOf(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${two(value.getMonth() + 1)}-${two(value.getDate())}`;
}

/**
 * Closed, no anchor row, and no anchor report on file: nothing can fill the anchor fields. A held report
 * with no row is a report not yet read into the table, so the fields stay open. `i` is `ipos`.
 */
function noAnchorToRead(now: Date) {
  return sql`i.close_date < ${istDayIso(now)}::date
    AND NOT EXISTS (SELECT 1 FROM anchor_investors a WHERE a.ipo_id = i.id)
    AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.ipo_id = i.id AND d.type = 'ANCHOR_ALLOCATION_REPORT')`;
}

export async function hasNoAnchorToRead(
  db: Pick<NodePgDatabase<typeof schema>, 'execute'>,
  ipoId: string,
  now: Date
): Promise<boolean> {
  const result = await db.execute(sql`SELECT 1 FROM ipos i WHERE i.id = ${ipoId}::uuid AND ${noAnchorToRead(now)}`);
  return ((result.rows ?? result) as unknown as unknown[]).length > 0;
}

/**
 * Anchor fields only a document can answer were parked as a configuration gap before the walk could close
 * them, and a gap row is never re-asked under the same key. Queue them once so the walk settles them.
 */
export async function requeueNoAnchorFields(
  db: Pick<NodePgDatabase<typeof schema>, 'execute'>,
  closedSince: string,
  now: Date
): Promise<number> {
  const at = sql`(${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const result = await db.execute(sql`
    UPDATE ipo_field_plan p
       SET state = 'PENDING', next_due_at = ${at}, reason_code = NULL, updated_at = ${at}
      FROM ipos i
     WHERE i.id = p.ipo_id AND p.table_name = 'anchor_investors' AND p.state = 'CHECK_FAILED'
       AND p.cause LIKE ${`%${fieldPlanGapToken('NO_DOCUMENT_TYPE')}%`}
       AND i.close_date >= ${closedSince}::date
       AND ${noAnchorToRead(now)}
    RETURNING p.ipo_id
  `);
  return ((result.rows ?? result) as unknown as unknown[]).length;
}

/**
 * A field closed because its one-row-per-IPO table had no row (the walk cannot create it from one value)
 * is asked again once the row exists, while the IPO is still inside the window. `next_due_at` after the
 * last attempt is the reopen event the selection already reads.
 */
export async function reopenNoRowFields(
  db: Pick<NodePgDatabase<typeof schema>, 'execute'>,
  closedSince: string,
  now: Date
): Promise<number> {
  const rowArrived = sql.join(
    [...SINGLETON_ROW_CHILD_TABLES].map(
      (t) => sql`(p.table_name = ${t} AND EXISTS (SELECT 1 FROM ${sql.identifier(t)} c WHERE c.ipo_id = p.ipo_id))`
    ),
    sql` OR `
  );
  const at = sql`(${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const result = await db.execute(sql`
    UPDATE ipo_field_plan p
       SET state = 'PENDING', next_due_at = ${at}, reason_code = NULL, updated_at = ${at}
      FROM ipos i
     WHERE i.id = p.ipo_id AND p.state = 'EXHAUSTED'
       AND (p.cause LIKE ${`%:WRITE_REFUSED:${CHILD_ROW_MISSING_REASON}%`} OR p.cause = ${NO_ANCHOR_ROW_CAUSE})
       AND i.close_date >= ${closedSince}::date
       AND (${rowArrived})
    RETURNING p.ipo_id
  `);
  return ((result.rows ?? result) as unknown as unknown[]).length;
}

/**
 * The selection query, per the build card's four ordered rules.
 *
 * `close_date < CURRENT_DATE` is strict on purpose: an IPO that closed TODAY is
 * still settling, and re-reading it the same evening competes with the live
 * path for the same sources.
 *
 * The `IS DISTINCT FROM` on cause_class is what stops a permanently-stuck IPO
 * consuming a slot every night: a FAILED row is re-selected only when the
 * version that failed it has changed, so "we already tried this and it did not
 * work" is a fact about the evidence rather than a retry counter someone can
 * reset.
 *
 * ORDER BY leads with `(r.ipo_id IS NOT NULL)` -- never-walked IPOs (no
 * closed_ipo_resourcing row; `false` sorts first) take the nightly slots before
 * any re-pickable PARTIAL/FAILED one (OD-78, §6.1 rule 2). Measured on staging
 * 2026-09-23: 238 of 274 LISTED IPOs never walked, and every walked IPO ends
 * PARTIAL while the #884 config gap lasts -- without this key a ranks change
 * would hand the same newest PARTIAL IPOs every slot ahead of the backlog.
 *
 * Within each group it is `close_date DESC` -- newest closed first -- per spec §6.1 rule 3
 * (the owner's sequence, OD-22). #873 had re-ordered by the count of PENDING
 * extractable documents; OD-76 (2026-09-23) removed the premise: the walk this
 * job runs never reads a document (reading a PENDING one stays the document
 * cycle's job, OD-33), so a PENDING-document count ranks IPOs by work this job
 * cannot do. `i.id` is only a deterministic tie-break.
 *
 * `resourced_at_version` is built by `closedIpoResourcingVersion` from the
 * source-RANKINGS fingerprint (OD-78: rank lists + capable flags, not any
 * manifest edit) and the extractor version (§6.2) -- not a hand-bumped job
 * constant. Same ranks, same extractor = same cause = same outcome, so a
 * PARTIAL/FAILED IPO is eligible again only when one of those changes.
 *
 * OD-81 (owner, 2026-09-23): a PARTIAL IPO whose cause is FIELDS_PENDING is
 * picked again only on an EVENT -- no timer, never nightly without one:
 *   (1) its stage changed since the last attempt: the FORWARD step CLOSED -> LISTED.
 *       #932: every attempt records the status the job selected the IPO with
 *       (`closed_ipo_resourcing.status_at_attempt`, migration 0063), and the event
 *       is "recorded CLOSED, LISTED now". A backward flip (LISTED -> CLOSED) is not a
 *       stage change (OD-56, OD-127): status is newest-wins across sources, so a
 *       source flip-flop must not re-pick an IPO every night. This
 *       replaces the #919 inference from `listing_date`, which missed a status
 *       that flipped to LISTED more than a day after listing_date (while the job
 *       attempted it in the lag) and a LISTED IPO with no listing_date.
 *       Legacy rule: a row last attempted BEFORE 0063 has NULL; for it the old
 *       inference still applies (LISTED now AND listing_date on or after the IST
 *       date of `last_attempt_at`) -- so no IPO whose LISTED event the old rule
 *       would have caught is lost at the cut-over -- and that attempt records the
 *       status, so the inference is used at most once per row.
 *   (2) a new document for it was first seen after the last attempt
 *       (`document_fetch_state.first_seen_at`, a naive UTC column, read AT TIME
 *       ZONE 'UTC' so the comparison does not depend on the session zone).
 *   (3) the source rankings changed (OD-78): the `resourced_at_version` clause
 *       above, which already covers every PARTIAL/FAILED cause.
 *   (4) OD-179: a plan row of the IPO was REOPENED after the last attempt and has not been asked
 *       since: state PENDING with a `next_due_at` (a generated row has none; only a reopen --
 *       a repair, a supersession, an override -- writes one) later than the last attempt,
 *       and no attempt on the row since that moment. Whatever the last outcome (DONE too): the
 *       data job walks only IPOs its document cycle selects, and a CLOSED / LISTED IPO whose
 *       documents are all read is never selected, so without this event a reopened field of such
 *       an IPO is never asked again. `<=` on the row's own attempt: a supersession reopen stamps
 *       `next_due_at` and `last_attempt_at` with the same moment. Measured on staging 2026-12-13: Kanohar's 9 fields reopened by
 *       the foreign-document repair stayed unasked through two data runs. Once the job attempts the
 *       IPO its new `last_attempt_at` is later than the reopen, so the event fires once per reopen.
 *   (5) E-fl-docread (OD-171): a document of the IPO was re-read after BOTH the job's last attempt and the
 *       last attempt of a DOC-ranked, non-settled plan row it holds a value record for. Whatever the last
 *       outcome. The data job's PASS 3 walks only the IPOs its document cycle selects (live window), and the
 *       re-read of a LISTED IPO's document runs in PASS 2 extraction, not in a walk, so without this event
 *       the claim's receipt leg (`receiptNewerThanLastAttemptSql`) is never reached for such an IPO (prod,
 *       18 Dec 2026: 151 rows / 23 IPOs, 30 of them past the live window). The walk applies the exact
 *       predicate; the job's new `last_attempt_at` is later than the re-read, so the event fires once per re-read.
 *   (6) OD-245: a plan row of the IPO is EXHAUSTED, CHECK_FAILED or NOT_AVAILABLE_YET for a field whose website
 *       reader changed (`FIELD_READER_LOGIC_SINCE`) after BOTH that row's last attempt and the job's last attempt on
 *       the IPO. Whatever the last outcome. The walk's claim leg `reader_changed` then re-asks the row once; the job's
 *       new `last_attempt_at` is later than the instant, so the event fires once per reader change. Never a timer.
 *   (7) requirement 1.16: a row of an IPO inside the 7 days is held open because a better source did not
 *       answer (`NO_ANSWER_MARKER`), with attempts left. Asked at the job's next run.
 * Other PARTIAL/FAILED causes keep OD-78 unchanged. Never-walked IPOs still take
 * the slots first (ORDER BY), at most `cap` (ten) a night.
 *
 * This constant is the READABLE copy. The executed query is the bound `sql`
 * template in `selectClosedIpoCandidates`; a unit test renders that template and
 * asserts it equals this text (placeholders aside), so the two cannot drift, and
 * nothing interpolates this string into a query.
 */
export const CLOSED_IPO_CANDIDATES_SQL = `
  SELECT i.id, i.close_date AS "closeDate", i.status::text AS status, i.offering_type::text AS "offeringType", NOT w.walk AS "answersOnly"
    FROM ipos i
    LEFT JOIN closed_ipo_resourcing r ON r.ipo_id = i.id
    CROSS JOIN LATERAL (
      SELECT coalesce((
        r.ipo_id IS NULL
        OR (r.outcome IN ('PARTIAL', 'FAILED') AND r.resourced_at_version IS DISTINCT FROM $1)
        OR (
          r.outcome = 'PARTIAL' AND r.cause_class = 'FIELDS_PENDING'
          AND (
            (upper(r.status_at_attempt) = 'CLOSED' AND upper(i.status::text) = 'LISTED')
            OR (r.status_at_attempt IS NULL AND upper(i.status::text) = 'LISTED' AND i.listing_date >= (r.last_attempt_at AT TIME ZONE 'Asia/Kolkata')::date)
            OR EXISTS (
              SELECT 1 FROM document_fetch_state d
               WHERE d.ipo_id = i.id AND (d.first_seen_at AT TIME ZONE 'UTC') > r.last_attempt_at
            )
          )
        )
        OR EXISTS (
          SELECT 1 FROM ipo_field_plan p
           WHERE p.ipo_id = i.id AND p.state = 'PENDING' AND p.next_due_at IS NOT NULL
             AND (p.next_due_at AT TIME ZONE 'UTC') > r.last_attempt_at
             AND (p.last_attempt_at IS NULL OR p.last_attempt_at <= p.next_due_at)
        )
        OR EXISTS (
          SELECT 1 FROM ipo_field_plan p
            JOIN document_field_receipts x ON x.table_name = p.table_name AND x.row_key = p.row_key
            JOIN documents d ON d.id = x.document_id AND d.ipo_id = p.ipo_id
           WHERE p.ipo_id = i.id AND p.state IN ('PENDING', 'NOT_AVAILABLE_YET', 'CHECK_FAILED') AND p.last_attempt_at IS NOT NULL
             AND 'DOC' IN (coalesce(p.rank1_source, ''), coalesce(p.rank2_source, ''), coalesce(p.rank3_source, ''))
             AND d.is_active IS NOT FALSE AND d.extraction_status = 'COMPLETED'
             AND d.extracted_at > p.last_attempt_at AND (d.extracted_at AT TIME ZONE 'UTC') > r.last_attempt_at
             AND x.value IS NOT NULL AND x.value <> ''
             AND x.field_name = (
               SELECT string_agg(CASE WHEN t.o = 1 THEN t.w WHEN t.w ~ '^[a-z]' THEN upper(left(t.w, 1)) || substr(t.w, 2) WHEN t.w ~ '^[0-9]' THEN t.w ELSE '_' || t.w END, '' ORDER BY t.o)
                 FROM unnest(string_to_array(p.field_name, '_')) WITH ORDINALITY AS t(w, o))
        )
        OR EXISTS (
          SELECT 1 FROM ipo_field_plan p
            CROSS JOIN LATERAL (SELECT (($2::jsonb) ->> (p.table_name || '.' || p.field_name))::timestamptz AS at) rc
           WHERE p.ipo_id = i.id AND p.state IN ('EXHAUSTED', 'CHECK_FAILED', 'NOT_AVAILABLE_YET') AND p.last_attempt_at IS NOT NULL
             AND (p.last_attempt_at AT TIME ZONE 'UTC') < rc.at AND r.last_attempt_at < rc.at
        )
        OR (
          i.close_date >= $3::date AND EXISTS (
            SELECT 1 FROM ipo_field_plan p
             WHERE p.ipo_id = i.id AND p.state IN ('CHECK_FAILED', 'NOT_AVAILABLE_YET')
               AND p.attempts < $4 AND strpos(p.cause, $5) > 0
          )
        )
      ), false) AS due
    ) c
    CROSS JOIN LATERAL (
      SELECT coalesce((upper(i.status::text) IN ('LISTED', 'CLOSED') AND i.close_date < CURRENT_DATE AND c.due), false) AS walk
    ) w
   WHERE i.hidden_at IS NULL
     AND (
       w.walk
       OR (
         $6 AND i.answers_round_at IS NULL AND (
           (upper(i.status::text) = 'LISTED' AND i.close_date < CURRENT_DATE)
           OR (upper(i.status::text) IN ('CLOSED', 'UPCOMING') AND i.offering_type::text NOT IN ('IPO', 'OFS'))
         )
       )
     )
     AND ($7::date IS NULL OR i.close_date IS NULL OR i.close_date >= $8::date)
   ORDER BY (NOT w.walk), (r.ipo_id IS NOT NULL), i.close_date DESC, i.id
   LIMIT $9
`;

/**
 * The executed selection (§6.1 rules 1-4 + §6.2 retry + OD-81 events + OD-163(b) answers round),
 * bound parameters only. Exported (with the builder) so the integration test runs THIS query against
 * ipodhan_test and the unit test renders THIS template.
 *
 * Item 42 (OD-163(b), #1468 round 1 MAJOR-1): a LISTED IPO whose answers-only round never completed
 * (`answers_round_at IS NULL`) is selected even when no re-pick rule makes it due. Without this, a
 * LISTED IPO already DONE, or PARTIAL and not re-eligible (237 of 304 LISTED on staging, 2026-10-02),
 * never gets the round, and a round cut by the walk budget is never resumed. Such a pick
 * (`answersOnly`) is the LOWEST priority: it sorts after every never-walked IPO and every due re-pick,
 * inside the same `cap`, so it never displaces one. It runs ONLY the answers round (no walk, no
 * closed_ipo_resourcing write). `answersRound` false (no round runner: the verdict writer is off, so
 * the round could only skip) selects none of them: a pick that can never stamp must not take a slot.
 *
 * #1493 (OD-169): the same answers-only pick also takes CLOSED and UPCOMING rows whose `offering_type`
 * is neither 'IPO' nor 'OFS' (RIGHTS, NCD, TENDER, BUYBACK, INVITS, ...). OD-163(b) puts closed and
 * upcoming IPOs in the normal data slots, but the slots' PASS 3 selects `offering_type = 'IPO'` only, so
 * these rows had no path to the round (51 incl. 19 OFS on staging, 2026-10-03). OFS rows are excluded:
 * OD-53 freezes them and the round calls every listed source live. They are never WALKED here: `w.walk` is the walk
 * population (LISTED/CLOSED, closed before today, due; coalesced so a NULL close_date is "not a walk",
 * never NULL, which would read as answersOnly=false and get the row walked) and `answersOnly = NOT w.walk`, so a
 * never-walked UPCOMING NCD (due by the LEFT JOIN rule) only runs the round, sorted after every walk
 * pick inside the same cap. CLOSED/UPCOMING `offering_type = 'IPO'` rows stay with the data slots.
 * Gap (follow-up): such a row stamped by the round gets no answers for values stored AFTER the stamp
 * (OD-163(a) coverage runs at the IPO's next walk, and this job never walks an UPCOMING row).
 * The round asks only fields that apply to the type (section 1.11, manifest `na`; field-plan-answers-round.ts).
 */
export function closedIpoCandidatesQuery(
  resourcedAtVersion: string,
  cap: number,
  answersRound = false,
  readerChanges: Readonly<Record<string, string>> = FIELD_READER_LOGIC_SINCE,
  closedSince: string | null = null
) {
  const readerChangesJson = JSON.stringify(readerChanges);
  // Parameters are BOUND, never interpolated. `resourcedAtVersion` is an
  // internal string today, but a query built by string-replacement is the
  // wrong shape regardless of who supplies the value.
  return sql`
  SELECT i.id, i.close_date AS "closeDate", i.status::text AS status, i.offering_type::text AS "offeringType", NOT w.walk AS "answersOnly"
    FROM ipos i
    LEFT JOIN closed_ipo_resourcing r ON r.ipo_id = i.id
    CROSS JOIN LATERAL (
      SELECT coalesce((
        r.ipo_id IS NULL
        OR (r.outcome IN ('PARTIAL', 'FAILED') AND r.resourced_at_version IS DISTINCT FROM ${resourcedAtVersion})
        OR (
          r.outcome = 'PARTIAL' AND r.cause_class = 'FIELDS_PENDING'
          AND (
            (upper(r.status_at_attempt) = 'CLOSED' AND upper(i.status::text) = 'LISTED')
            OR (r.status_at_attempt IS NULL AND upper(i.status::text) = 'LISTED' AND i.listing_date >= (r.last_attempt_at AT TIME ZONE 'Asia/Kolkata')::date)
            OR EXISTS (
              SELECT 1 FROM document_fetch_state d
               WHERE d.ipo_id = i.id AND (d.first_seen_at AT TIME ZONE 'UTC') > r.last_attempt_at
            )
          )
        )
        OR EXISTS (
          SELECT 1 FROM ipo_field_plan p
           WHERE p.ipo_id = i.id AND p.state = 'PENDING' AND p.next_due_at IS NOT NULL
             AND (p.next_due_at AT TIME ZONE 'UTC') > r.last_attempt_at
             AND (p.last_attempt_at IS NULL OR p.last_attempt_at <= p.next_due_at)
        )
        OR EXISTS (
          SELECT 1 FROM ipo_field_plan p
            JOIN document_field_receipts x ON x.table_name = p.table_name AND x.row_key = p.row_key
            JOIN documents d ON d.id = x.document_id AND d.ipo_id = p.ipo_id
           WHERE p.ipo_id = i.id AND p.state IN ('PENDING', 'NOT_AVAILABLE_YET', 'CHECK_FAILED') AND p.last_attempt_at IS NOT NULL
             AND 'DOC' IN (coalesce(p.rank1_source, ''), coalesce(p.rank2_source, ''), coalesce(p.rank3_source, ''))
             AND d.is_active IS NOT FALSE AND d.extraction_status = 'COMPLETED'
             AND d.extracted_at > p.last_attempt_at AND (d.extracted_at AT TIME ZONE 'UTC') > r.last_attempt_at
             AND x.value IS NOT NULL AND x.value <> ''
             AND x.field_name = (
               SELECT string_agg(CASE WHEN t.o = 1 THEN t.w WHEN t.w ~ '^[a-z]' THEN upper(left(t.w, 1)) || substr(t.w, 2) WHEN t.w ~ '^[0-9]' THEN t.w ELSE '_' || t.w END, '' ORDER BY t.o)
                 FROM unnest(string_to_array(p.field_name, '_')) WITH ORDINALITY AS t(w, o))
        )
        OR EXISTS (
          SELECT 1 FROM ipo_field_plan p
            CROSS JOIN LATERAL (SELECT ((${readerChangesJson}::jsonb) ->> (p.table_name || '.' || p.field_name))::timestamptz AS at) rc
           WHERE p.ipo_id = i.id AND p.state IN ('EXHAUSTED', 'CHECK_FAILED', 'NOT_AVAILABLE_YET') AND p.last_attempt_at IS NOT NULL
             AND (p.last_attempt_at AT TIME ZONE 'UTC') < rc.at AND r.last_attempt_at < rc.at
        )
        OR (
          i.close_date >= ${closedSince}::date AND EXISTS (
            SELECT 1 FROM ipo_field_plan p
             WHERE p.ipo_id = i.id AND p.state IN ('CHECK_FAILED', 'NOT_AVAILABLE_YET')
               AND p.attempts < ${FIELD_PLAN_RECLAIM_MAX_ATTEMPTS} AND strpos(p.cause, ${NO_ANSWER_MARKER}) > 0
          )
        )
      ), false) AS due
    ) c
    CROSS JOIN LATERAL (
      SELECT coalesce((upper(i.status::text) IN ('LISTED', 'CLOSED') AND i.close_date < CURRENT_DATE AND c.due), false) AS walk
    ) w
   WHERE i.hidden_at IS NULL
     AND (
       w.walk
       OR (
         ${answersRound} AND i.answers_round_at IS NULL AND (
           (upper(i.status::text) = 'LISTED' AND i.close_date < CURRENT_DATE)
           OR (upper(i.status::text) IN ('CLOSED', 'UPCOMING') AND i.offering_type::text NOT IN ('IPO', 'OFS'))
         )
       )
     )
     AND (${closedSince}::date IS NULL OR i.close_date IS NULL OR i.close_date >= ${closedSince}::date)
   ORDER BY (NOT w.walk), (r.ipo_id IS NOT NULL), i.close_date DESC, i.id
   LIMIT ${cap}
`;
}

export async function selectClosedIpoCandidates(
  db: Pick<NodePgDatabase<typeof schema>, 'execute'>,
  resourcedAtVersion: string,
  cap: number,
  answersRound = false,
  readerChanges: Readonly<Record<string, string>> = FIELD_READER_LOGIC_SINCE,
  closedSince: string | null = null
): Promise<ClosedIpoCandidate[]> {
  const result = await db.execute(closedIpoCandidatesQuery(resourcedAtVersion, cap, answersRound, readerChanges, closedSince));
  return (result.rows ?? result) as unknown as ClosedIpoCandidate[];
}

export async function runClosedIpoJob(deps: ClosedIpoJobDeps): Promise<ClosedIpoJobSummary> {
  const summary: ClosedIpoJobSummary = {
    candidatesConsidered: 0,
    attempted: 0,
    outcomes: { DONE: 0, PARTIAL: 0, FAILED: 0 },
    skippedCycleLockHeld: false,
    answersRoundOnly: 0,
    answersRoundOnlyByType: {},
    snapshot: null,
  };

  if (await deps.isCycleLockHeld()) {
    // Not an error and not a failure: the data job owns the slot, and this one
    // waits for the next wake. Reported so a silent no-op is distinguishable
    // from a run that found nothing to do.
    summary.skippedCycleLockHeld = true;
    logger.info('closed-IPO job: scraper:cycle held by the data job — skipping this wake');
    return summary;
  }

  const cap = deps.cap ?? CLOSED_IPO_JOB_DEFAULT_CAP;
  const now = deps.now ?? new Date();

  if (deps.reconcilePlans) {
    try {
      const rec = await deps.reconcilePlans();
      logger.info(rec, 'closed-IPO job: plan reconcile (new manifest fields planted on already-resourced IPOs)');
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'closed-IPO job: plan reconcile FAILED (non-fatal); selection continues without it'
      );
    }
  }

  const night = closedIpoNight(now);
  try {
    const reopened = await reopenNoRowFields(deps.db, night.closedSince, now);
    if (reopened > 0) logger.info({ reopened }, 'closed-IPO job: fields reopened, their row has arrived');
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'closed-IPO job: reopening fields whose row arrived FAILED (non-fatal); selection continues'
    );
  }

  try {
    const requeued = await requeueNoAnchorFields(deps.db, night.closedSince, now);
    if (requeued > 0) logger.info({ requeued }, 'closed-IPO job: anchor fields queued again, no anchor report to read');
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'closed-IPO job: queueing anchor fields with no report FAILED (non-fatal); selection continues'
    );
  }

  // Run after the walks, and on a night that has no room left to walk.
  const checkCloses = async () => {
    try {
      const report = await reportWrongCloses(deps.db, {
        closedSince: night.closedSince,
        columnValues: makeColumnValuesRead(deps.db as never),
      });
      summary.wrongCloses = report;
      const log = report.wrong > 0 || report.unreadable > 0 ? 'warn' : 'info';
      logger[log](report, 'closed-IPO job: fields marked as filled that should not be');
      await sendAdminWrongCloses(report, istDayIso(night.startsAt));
    } catch (error) {
      const err = error as Error & { cause?: { message?: string; code?: string } };
      summary.wrongCloses = null;
      logger.warn(
        { error: err.message ?? String(error), cause: err.cause?.message, code: err.cause?.code },
        'closed-IPO job: checking filled fields FAILED (non-fatal)'
      );
    }
  };
  const closeHeld = async () => {
    try {
      const held = await closeHeldPlanRows(deps.db, {
        closedSince: night.closedSince,
        today: istDayIso(now),
        now,
        reader: makeClosedIpoHeldReader(deps.db as never),
      });
      if (held.closed > 0 || held.completed.length > 0 || held.unreadable > 0) {
        logger.info(held, 'closed-IPO job: fields closed because their value is held');
      }
    } catch (error) {
      const err = error as Error & { cause?: { message?: string; code?: string } };
      logger.warn(
        { error: err.message ?? String(error), cause: err.cause?.message, code: err.cause?.code },
        'closed-IPO job: closing fields that hold a value FAILED (non-fatal); they stay open'
      );
    }
  };

  const room = cap - (await walkedThisNight(deps.db, night.startsAt));
  if (room <= 0) {
    await closeHeld();
    await checkCloses();
    logger.info({ cap, nightStartedAt: night.startsAt.toISOString() }, 'closed-IPO job: this night already took its limit of IPOs');
    return summary;
  }

  const mainPicks = await selectClosedIpoCandidates(
    deps.db,
    deps.resourcedAtVersion,
    room,
    Boolean(deps.runAnswersRound),
    FIELD_READER_LOGIC_SINCE,
    night.closedSince
  );
  const inWindow = (c: { closeDate: Date | string | null }) => {
    const day = dayOf(c.closeDate);
    return day !== null && day >= night.closedSince;
  };
  // OD-245: reader-change backlog, after the ordinary picks, so it never displaces them.
  const taken = new Set(mainPicks.map((c) => c.id));
  // OD-290: rows refused while a writer flag was off; not in the reader lane, so its stop cannot drop them.
  const refusedPicks = (await selectWriterRefusedPicks(deps.db, WRITER_REFUSED_CAP)).filter((c) => !taken.has(c.id) && inWindow(c));
  for (const c of refusedPicks) taken.add(c.id);
  const readerPicks = (await selectReaderChangePicks(deps.db, CLOSED_IPO_READER_LANE_CAP)).filter((c) => !taken.has(c.id) && inWindow(c));
  const candidates = [...mainPicks, ...refusedPicks, ...readerPicks.map((c) => ({ ...c, readerLane: true }))].slice(
    0,
    room
  ) as typeof mainPicks;
  summary.candidatesConsidered = candidates.length;

  if (candidates.length > 0) {
    // F-31: before the FIRST IPO is walked, never after. A failure here throws
    // out of the job (the caller records the step as failed and does not stamp
    // the cadence, so the next wake retries) with no IPO touched.
    try {
      summary.snapshot = await deps.snapshotFieldSources(candidates.map((c) => c.id));
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      throw new Error(`closed-IPO job: F-31 field_sources snapshot failed, no IPO walked: ${cause}`);
    }
    logger.info(
      { path: summary.snapshot.path, rows: summary.snapshot.rows, ipos: candidates.length },
      'closed-IPO job: F-31 field_sources snapshot written before the first walk'
    );
  }

  let laneAttempted = 0;
  let laneUnreachable = 0;
  for (const candidate of candidates) {
    if (candidate.readerLane && laneAttempted >= READER_LANE_MIN_SAMPLE && laneUnreachable / laneAttempted > READER_LANE_MAX_UNREACHABLE_RATE) {
      logger.warn({ laneAttempted, laneUnreachable }, 'closed-IPO job: reader-change lane stopped for the night, source unreachable rate above 50%');
      break;
    }
    if (candidate.answersOnly) {
      // OD-163(b): no walk and no closed_ipo_resourcing write -- the outcome row stays the walk's
      // fact. The round's own stamp (`ipos.answers_round_at`) is the record: a round stopped at its
      // deadline leaves it NULL, so the IPO is picked again on a later night (lowest priority).
      summary.answersRoundOnly += 1;
      const typeKey = `${String(candidate.status ?? '').toUpperCase()}/${candidate.offeringType ?? 'UNKNOWN'}`;
      summary.answersRoundOnlyByType[typeKey] = (summary.answersRoundOnlyByType[typeKey] ?? 0) + 1;
      try {
        const r = deps.runAnswersRound
          ? await deps.runAnswersRound(candidate.id)
          : { roundStamped: false, stoppedAtDeadline: false, asked: 0, recorded: 0, skipReason: 'no runAnswersRound dep' };
        logger.info({ ipoId: candidate.id, ...r }, 'closed-IPO job: answers-only round pick (OD-163(b))');
      } catch (error) {
        logger.warn(
          { ipoId: candidate.id, error: error instanceof Error ? error.message : String(error) },
          'closed-IPO job: answers-only round pick FAILED (non-fatal); no value changed, picked again next night'
        );
      }
      continue;
    }
    let outcome: ClosedIpoOutcome;
    let causeClass: ClosedIpoCauseClass | undefined;
    let causeDetail: string | undefined;
    let fieldsWritten = 0;
    let fieldsLeftEmpty = 0;
    let walkThrew = false;

    try {
      const r = await deps.resourceIpo(candidate.id);
      outcome = r.outcome;
      causeClass = r.causeClass;
      causeDetail = r.causeDetail;
      fieldsWritten = r.fieldsWritten;
      fieldsLeftEmpty = r.fieldsLeftEmpty;
    } catch (error) {
      // A throw is this minute's fact about the source, not a verdict on the
      // IPO. It is recorded as FAILED with its cause so the next run at a new
      // version re-selects it (signal-ownership R6: failures carry their cause).
      outcome = 'FAILED';
      causeClass = 'SOURCE_UNREACHABLE';
      causeDetail = error instanceof Error ? error.message : String(error);
      walkThrew = true;
    }

    summary.attempted += 1;
    summary.outcomes[outcome] += 1;
    if (candidate.readerLane) {
      laneAttempted += 1;
      const countUnreachable = (error: unknown) => {
        logger.warn(
          { ipoId: candidate.id, error: error instanceof Error ? error.message : String(error) },
          'closed-IPO job: reader-change lane could not read the reopened rows; walk counted as unreachable'
        );
        return true;
      };
      if (causeClass === 'SOURCE_UNREACHABLE' && (walkThrew || (await readerFieldsUnreachable(deps.db, candidate.id).catch(countUnreachable)))) {
        laneUnreachable += 1;
      }
    }

    await deps.db
      .insert(schema.closedIpoResourcing)
      .values({
        ipoId: candidate.id,
        firstAttemptAt: now,
        lastAttemptAt: now,
        attempts: 1,
        outcome,
        causeClass: causeClass ?? null,
        causeDetail: causeDetail ?? null,
        fieldsWritten,
        fieldsLeftEmpty,
        resourcedAtVersion: deps.resourcedAtVersion,
        statusAtAttempt: candidate.status,
      })
      .onConflictDoUpdate({
        target: schema.closedIpoResourcing.ipoId,
        set: {
          lastAttemptAt: now,
          attempts: sql`${schema.closedIpoResourcing.attempts} + 1`,
          outcome,
          causeClass: causeClass ?? null,
          causeDetail: causeDetail ?? null,
          fieldsWritten,
          fieldsLeftEmpty,
          resourcedAtVersion: deps.resourcedAtVersion,
          // #932: the status as SELECTED, before the walk. If the walk's own writes
          // flip it, the next night sees a difference and picks it once more: an
          // extra pick is the cheap mistake, a lost stage change the expensive one.
          statusAtAttempt: candidate.status,
          updatedAt: now,
        },
      });

    logger.info(
      { ipoId: candidate.id, outcome, causeClass, fieldsWritten, fieldsLeftEmpty },
      'closed-IPO job: IPO resourced'
    );
  }

  await closeHeld();
  await checkCloses();

  logger.info(
    {
      candidatesConsidered: summary.candidatesConsidered,
      attempted: summary.attempted,
      done: summary.outcomes.DONE,
      partial: summary.outcomes.PARTIAL,
      failed: summary.outcomes.FAILED,
    },
    'closed-IPO job: run complete'
  );
  return summary;
}

/**
 * The walk counters `resourceClosedIpo` reads -- the slice of
 * `FieldPlanWalkResult` (services/field-plan-walk.ts) it needs, restated so
 * this module does not import the walk.
 */
export interface ClosedIpoWalkCounters {
  fieldsAttempted: number;
  fieldsSupplied: number;
  fieldsExhausted: number;
  fieldsCheckFailed: number;
  fieldsSourceUnreached: number;
  fieldsWriteSkipped: number;
  fieldsNotAvailableYet: number;
  /** Of `fieldsExhausted`, those closed only because their table has no row yet. */
  fieldsClosedNoRow?: number;
  outcomesFailed: number;
  stoppedReason: 'NO_DUE_FIELDS' | 'BUDGET_EXHAUSTED' | 'CLAIM_SUPERSEDED';
  droppedWrites: Array<{ tableName: string; fieldName: string; source: string; skipReason: string }>;
  exhaustedFields: Array<{ tableName: string; fieldName: string }>;
}

export interface ResourceClosedIpoDeps {
  /** How many `ipo_field_plan` rows this IPO already has. */
  countPlanRows: (ipoId: string) => Promise<number>;
  /** The EXISTING plan generator + upsert (`plantFieldPlanForIpo`), exactly as for a live IPO. */
  plantPlan: (ipoId: string) => Promise<{ rowsGenerated: number; inserted: number; updated: number }>;
  /** The EXISTING §2.4 walk (`walkFieldPlanForIPO`) over this IPO's plan. */
  walk: (ipoId: string) => Promise<ClosedIpoWalkCounters>;
  /**
   * What the DB now HOLDS for this IPO's plan, read AFTER the walk: the stored row
   * count and the rows not settled (state NOT IN the terminal list), per state.
   * Production and the integration test both pass `readPlanSettlement`
   * (closed-ipo-plan-settlement.ts) -- one query, one terminal list (round 4 M-2).
   */
  readPlanSettlement: (ipoId: string) => Promise<{
    stored: number;
    unsettled: number;
    unsettledByState: Record<string, number>;
  }>;
}

export interface ClosedIpoResourceResult {
  outcome: ClosedIpoOutcome;
  causeClass?: ClosedIpoCauseClass;
  causeDetail?: string;
  fieldsWritten: number;
  fieldsLeftEmpty: number;
}

/**
 * OD-76 "plan, then walk" -- the real work behind one closed-IPO row.
 *
 * WHY: on 2026-09-23 the job's first staging run picked 10 LISTED IPOs, every
 * one with 0 `ipo_field_plan` rows (238 of 274 LISTED IPOs on staging have no
 * plan: plans exist only for IPOs live after the generator was switched on).
 * The walk found nothing due and each was recorded DONE -- and DONE is never
 * re-picked (§6.2), so all ten left the backlog having had nothing done.
 *
 * WHAT (spec §6.1 as rewritten by OD-76): if the IPO has no plan, run the
 * EXISTING generator for it first; then the SAME §2.4 walk a live IPO gets.
 * One code path -- no separate document-reading path (#912 was closed for
 * adding one).
 *
 * NEVER DONE WITHOUT A WALK. Each line below is a way to reach the end with
 * nothing walked, and each maps to PARTIAL/FAILED with a cause:
 *   - generation threw                  -> FAILED / WRITE_SKIPPED (the DB was the problem)
 *   - generation produced 0 rows        -> FAILED / EXTRACTOR_MISSING (the manifest ranks
 *                                          no field for this IPO's type: nothing CAN be asked)
 *   - the walk stopped before finishing -> PARTIAL / FIELDS_PENDING (budget or superseded
 *                                          claim: the unwalked rest must not be sealed DONE)
 *   - settle calls threw   -> FAILED / WRITE_SKIPPED
 *   - writes dropped       -> PARTIAL / WRITE_SKIPPED
 *   - a source did not answer in THIS walk -> PARTIAL / SOURCE_UNREACHABLE (other failed checks: FIELDS_PENDING)
 *   - all exhausted, none supplied -> PARTIAL / DOCUMENT_UNOBTAINABLE
 * And last, OD-79: DONE only when EVERY plan row of the IPO is settled (OD-73), whatever
 * the walk asked. The unsettled count is read after the walk on every path that could
 * otherwise end DONE; any open row -> PARTIAL / FIELDS_PENDING (OD-80), per-state counts
 * in cause_detail. (Review round 3: an IPO walked 5 fields, 3 answered, was sealed DONE
 * with 37 rows still open -- and DONE is never re-picked.)
 * Round 4 (M-1): DONE also needs STORED plan rows > 0, read from the DB after the walk
 * -- 0 stored -> FAILED / WRITE_SKIPPED, whatever the generator reported.
 */
export async function resourceClosedIpo(ipoId: string, deps: ResourceClosedIpoDeps): Promise<ClosedIpoResourceResult> {
  const existing = await deps.countPlanRows(ipoId);
  let planted: { rowsGenerated: number; inserted: number } | null = null;
  // Reconcile EVERY time (E-j-sector-populated): `plantPlan` inserts only missing keys and re-ranks
  // only on a real order change, so an already-planned IPO gains the fields a later manifest added
  // (ipos.sector on 376 LISTED IPOs) and nothing else changes. Planting only when `existing === 0`
  // left those IPOs without the row forever.
  try {
    planted = await deps.plantPlan(ipoId);
  } catch (error) {
    return {
      outcome: 'FAILED',
      causeClass: 'WRITE_SKIPPED',
      causeDetail: `plan generation threw: ${error instanceof Error ? error.message : String(error)}`,
      fieldsWritten: 0,
      fieldsLeftEmpty: 0,
    };
  }
  if (existing === 0 && planted.rowsGenerated === 0) {
    return {
      outcome: 'FAILED',
      causeClass: 'EXTRACTOR_MISSING',
      causeDetail: 'plan generation produced 0 rows for this IPO: the manifest ranks no field for its type, so the walk has nothing to ask',
      fieldsWritten: 0,
      fieldsLeftEmpty: 0,
    };
  }

  const walk = await deps.walk(ipoId);
  const fieldsWritten = walk.fieldsSupplied;
  const fieldsLeftEmpty =
    walk.fieldsExhausted + walk.fieldsCheckFailed + walk.fieldsWriteSkipped + walk.fieldsNotAvailableYet;

  if (walk.outcomesFailed > 0) {
    return {
      outcome: 'FAILED',
      causeClass: 'WRITE_SKIPPED',
      causeDetail: `${walk.outcomesFailed} settle call(s) threw (DB unreachable); claims released`,
      fieldsWritten,
      fieldsLeftEmpty,
    };
  }
  // A dropped write outranks a budget stop (review round 4 MINOR): a walk that
  // lost a write AND ran out of time has a defect to report, not just unasked fields.
  if (walk.fieldsWriteSkipped > 0) {
    return {
      outcome: 'PARTIAL',
      causeClass: 'WRITE_SKIPPED',
      causeDetail: walk.droppedWrites
        .slice(0, 5)
        .map((d) => `${d.tableName}.${d.fieldName} (${d.source}: ${d.skipReason})`)
        .join('; '),
      fieldsWritten,
      fieldsLeftEmpty,
    };
  }
  if (walk.stoppedReason !== 'NO_DUE_FIELDS') {
    // Budget or superseded claim: fields remain unasked. Nothing failed to
    // respond, so SOURCE_UNREACHABLE would report "site down" falsely (OD-80).
    return {
      outcome: 'PARTIAL',
      causeClass: 'FIELDS_PENDING',
      causeDetail: `the walk stopped ${walk.stoppedReason} after ${walk.fieldsAttempted} field(s); the rest were not asked`,
      fieldsWritten,
      fieldsLeftEmpty,
    };
  }
  // Only a source that did not answer. Other failed checks fall through and are counted by state below.
  if (walk.fieldsSourceUnreached > 0) {
    return {
      outcome: 'PARTIAL',
      causeClass: 'SOURCE_UNREACHABLE',
      causeDetail: `${walk.fieldsSourceUnreached} field(s) failed because a source did not answer; re-asked after backoff`,
      fieldsWritten,
      fieldsLeftEmpty,
    };
  }
  if (walk.fieldsCheckFailed === 0 && walk.fieldsExhausted - (walk.fieldsClosedNoRow ?? 0) > 0 && walk.fieldsSupplied === 0) {
    return {
      outcome: 'PARTIAL',
      causeClass: 'DOCUMENT_UNOBTAINABLE',
      causeDetail: walk.exhaustedFields
        .slice(0, 5)
        .map((e) => `${e.tableName}.${e.fieldName}`)
        .join('; '),
      fieldsWritten,
      fieldsLeftEmpty,
    };
  }

  // OD-79: the only road to DONE. Both facts are read from the DB AFTER the walk,
  // so rows it just settled count as settled -- and nothing the generator or the
  // walk merely REPORTED is trusted (round 4 M-1: a repository that reported 12
  // rows and stored none was sealed DONE with an empty plan).
  const settlement = await deps.readPlanSettlement(ipoId);
  if (settlement.stored === 0) {
    return {
      outcome: 'FAILED',
      causeClass: 'WRITE_SKIPPED',
      causeDetail:
        `0 plan rows stored for this IPO after the walk (plan rows before this run: ${existing}` +
        `${planted ? `; the generator reported ${planted.rowsGenerated}, inserted ${planted.inserted}` : ''}): ` +
        `nothing was walked, so it cannot be DONE`,
      fieldsWritten,
      fieldsLeftEmpty,
    };
  }
  if (settlement.unsettled === 0) {
    return { outcome: 'DONE', fieldsWritten, fieldsLeftEmpty };
  }
  const byState = settlement.unsettledByState;
  const known = ['PENDING', 'NOT_AVAILABLE_YET', 'CHECK_FAILED'];
  const perState = [
    ...known.map((st) => `${st} ${byState[st] ?? 0}`),
    ...Object.keys(byState)
      .filter((st) => !known.includes(st))
      .sort()
      .map((st) => `${st} ${byState[st]}`),
  ].join(', ');
  const asked = walk.fieldsAttempted === 0 ? 'the walk asked nothing' : `the walk asked ${walk.fieldsAttempted} field(s)`;
  return {
    outcome: 'PARTIAL',
    causeClass: 'FIELDS_PENDING',
    causeDetail:
      `${asked}, but ${settlement.unsettled} plan row(s) are not settled ` +
      `(${perState}); plan rows stored ${settlement.stored}, before this run ${existing}`,
    fieldsWritten,
    fieldsLeftEmpty: settlement.unsettled,
  };
}

/**
 * `closed_ipo_resourcing.resourced_at_version` (§6.2, OD-78): the version that
 * re-opens a PARTIAL/FAILED IPO.
 *
 * Built from the two things that can change such an IPO's cause:
 *   - the source-RANKINGS fingerprint: `fieldManifestFingerprint`
 *     (@ipodhan/shared/utils/field-manifest-fingerprint), the ONE definition
 *     the field-plan gap key also uses (#914 class: never two). It covers the
 *     rank lists, the capable flags and -- OD-82 -- each DOC field's
 *     `documentType`, because which document a DOC rank reads is part of the
 *     ranking. Nothing else: OD-78 "not any manifest edit"; review round 2
 *     NEW-1 (a reworded `reason` must not re-open every PARTIAL row). The
 *     manifest's schema `version` is deliberately NOT an input either.
 *   - the filing extractor's version (§6.2 "the extractor/manifest version"):
 *     a new extractor can read a field the old one could not.
 * NOT a hand-edited job constant: that was review round 1 MAJOR-1.
 *
 * Kept <= 39 characters so the repair tool's `repair-717:` prefix still fits
 * varchar(50); an input that would overflow collapses to a hash of itself.
 */
export const CLOSED_IPO_VERSION_MAX_LENGTH = 39;

export function closedIpoResourcingVersion(input: { ranksHash: string; extractorVersion: string }): string {
  const extractor = input.extractorVersion.replace(/^extract_filing\.py@/, 'x');
  const readable = `r${input.ranksHash.slice(0, 12)}+${extractor}`;
  if (readable.length <= CLOSED_IPO_VERSION_MAX_LENGTH) return readable;
  return `h-${createHash('sha256').update(readable).digest('hex').slice(0, 32)}`;
}

/** IST is a fixed UTC+5:30 offset (no DST) — same convention as `due-step-cycle.ts`. */
const IST_OFFSET_MINUTES = 5 * 60 + 30;

/**
 * Minutes since IST midnight of the job's single daily boundary: 22:00 IST.
 *
 * Deliberately NOT appended to `DISCOVERY_SLOTS_IST_MINUTES` in
 * `due-step-cycle.ts`. That array is the DATA job's slot list, and adding a
 * fifth entry would make the data job's own due-check treat 22:00 as one of
 * its slots too — the exact overlap OD-19 forbids ("never start while the data
 * job's cycle lock is held" only means something if the two schedules are
 * separate checks, not a shared one).
 */
export const CLOSED_IPO_JOB_SLOT_IST_MINUTES = 22 * 60;

/**
 * The job is due when the most recent 22:00-IST boundary at-or-before `now` is
 * strictly after `lastRunAt`.
 *
 * Catch-up-safe, for the same reason `isDiscoveryDue` is: a wake that misses
 * the boundary (process down, a data cycle that ran long) still fires on the
 * next wake that observes it, rather than losing the night and waiting until
 * tomorrow. A backlog that only drains on perfectly-timed wakes is a backlog
 * that does not drain.
 */
export function isClosedIpoJobDue(now: Date, lastRunAt: Date | null): boolean {
  const istMs = now.getTime() + IST_OFFSET_MINUTES * 60_000;
  const dayIndex = Math.floor(istMs / 86_400_000);
  const minutesOfDay = new Date(istMs).getUTCHours() * 60 + new Date(istMs).getUTCMinutes();

  // Before today's 22:00 the most recent boundary was yesterday's.
  const boundaryEpochMinute =
    minutesOfDay >= CLOSED_IPO_JOB_SLOT_IST_MINUTES
      ? dayIndex * 1440 + CLOSED_IPO_JOB_SLOT_IST_MINUTES
      : (dayIndex - 1) * 1440 + CLOSED_IPO_JOB_SLOT_IST_MINUTES;

  if (lastRunAt === null) return true;
  const lastRunIstMinute = Math.floor((lastRunAt.getTime() + IST_OFFSET_MINUTES * 60_000) / 60_000);
  return boundaryEpochMinute > lastRunIstMinute;
}
